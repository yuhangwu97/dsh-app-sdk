"""Read-only Linux preflight and Patroni 4.1 pre_promote hook for dshha.

Never open /dev/watchdog*, including for reads. Opening it may arm the device.
Only live-on/live-off issue a single management GET. They never change power
or grant promotion rights.
"""
import argparse
import hashlib
import http.client
import ipaddress
import json
import os
import pwd
from pathlib import Path
import re
import ssl
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone
from uuid import UUID

INVENTORY = Path("/etc/dsh-ha/physical.json")
NODES = ("ha_a", "ha_b", "ha_c")
# The deployment profile uses ttl=40 and safety_margin=-1.
ARMED_TIMEOUT = 20
WDIOF_SETTIMEOUT = 0x0080
WDIOF_MAGICCLOSE = 0x0100
WDIOF_ALARMONLY = 0x0400


class Refused(Exception):
    pass


def require(condition, problem):
    if not condition:
        raise Refused(problem)


def unique_keys(pairs):
    record = dict(pairs)
    require(len(record) == len(pairs), "duplicate JSON key")
    return record


def decode(data):
    require(0 < len(data) <= 1024 * 1024, "empty or oversized input")
    record = json.loads(data.decode("utf-8"), object_pairs_hook=unique_keys)
    require(isinstance(record, dict), "JSON object required")
    return record


def system_uuid(value):
    identifier = UUID(value)
    require(0 < identifier.int < (1 << 128) - 1, "missing system UUID")
    return identifier


def inventory():
    for path in (INVENTORY.parent, INVENTORY):
        info = path.lstat()
        require(info.st_uid == 0 and not (info.st_mode & 0o022), "inventory ownership or permissions")
        expected = stat.S_ISDIR if path == INVENTORY.parent else stat.S_ISREG
        require(expected(info.st_mode), "unsafe inventory path")
    require(0 < info.st_size <= 65536, "invalid inventory size")
    records = decode(INVENTORY.read_bytes())
    require(set(records) == set(NODES), "expected ha_a, ha_b and ha_c")
    fields = {"address", "bmc", "machineSha256", "power", "uplink", "uuid", "systemPath",
              "watchdog", "identity", "driver"}
    for item in records.values():
        require(isinstance(item, dict) and set(item) == fields and all(
            isinstance(value, str) and value and value.strip() == value and "__" not in value
            for value in item.values()
        ), "invalid or unrendered node")
        for field in ("address", "bmc"):
            ip = ipaddress.IPv4Address(item[field])
            require(not (ip.is_unspecified or ip.is_loopback or ip.is_multicast or ip.is_reserved),
                    "invalid host or BMC IP")
        for field in ("power", "uplink"):
            require(re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,62}", item[field]), "invalid fault domain")
        require(re.fullmatch(r"[a-f0-9]{64}", item["machineSha256"]), "invalid machine fingerprint")
        require(re.fullmatch(r"watchdog[0-9]+", item["watchdog"]), "numbered watchdog required")
        require(re.fullmatch(r"/redfish/v1/Systems/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", item["systemPath"]),
                "invalid Redfish ComputerSystem URI")
    for field in ("machineSha256", "power", "uplink"):
        require(len({item[field] for item in records.values()}) == 3, "duplicate " + field)
    require(len({system_uuid(item["uuid"]) for item in records.values()}) == 3, "shared chassis UUID")
    addresses = {item[key] for item in records.values() for key in ("address", "bmc")}
    require(len(addresses) == 6, "shared host or BMC address")
    return records


def local_host(item):
    result = subprocess.run(["/usr/bin/systemd-detect-virt"], capture_output=True, timeout=2, check=False)
    require(result.returncode == 1 and result.stdout.strip() == b"none", "virtual or undetermined host")
    machine = Path("/etc/machine-id").read_bytes().strip()
    require(re.fullmatch(b"[0-9a-f]{32}", machine) and int(machine, 16) != 0 and
            hashlib.sha256(machine).hexdigest() == item["machineSha256"], "wrong local machine")
    if os.geteuid() == 0:
        chassis = Path("/sys/class/dmi/id/product_uuid").read_text().strip()
        require(system_uuid(chassis) == system_uuid(item["uuid"]), "wrong chassis UUID")


def parent_holds(device):
    # Patroni invokes pre_promote directly. Inspect metadata, never open the FD.
    parent = os.getppid()
    require(parent > 1, "no Patroni parent")
    for fd in Path(f"/proc/{parent}/fd").iterdir():
        try:
            info = fd.stat()
        except FileNotFoundError:  # unrelated descriptors may close concurrently
            continue
        if stat.S_ISCHR(info.st_mode) and info.st_rdev == device:
            return True
    return False


def watchdog(item, promoting):
    name = item["watchdog"]
    base = Path("/sys/class/watchdog") / name
    device = Path("/dev") / name
    meta = device.lstat()
    require(stat.S_ISCHR(meta.st_mode) and os.access(device, os.W_OK), "watchdog type or permissions")
    require((base / "dev").read_text().strip() == f"{os.major(meta.st_rdev)}:{os.minor(meta.st_rdev)}",
            "watchdog device mismatch")
    require("virtual" not in base.resolve(strict=True).parts, "virtual watchdog")
    driver = (base / "device/driver").resolve(strict=True).name
    identity = (base / "identity").read_text().strip()
    require(not re.search("softdog|software|dummy|virtual|testing", driver + " " + identity, re.I),
            "non-hardware watchdog")
    require(driver == item["driver"] and identity == item["identity"], "unexpected watchdog driver or identity")
    require((base / "nowayout").read_text().strip() == "0", "cannot disarm watchdog on demotion")
    options = int((base / "options").read_text(), 0)
    required = WDIOF_SETTIMEOUT | WDIOF_MAGICCLOSE
    require((options & required) == required and not (options & WDIOF_ALARMONLY),
            "incompatible watchdog capabilities")
    state = (base / "state").read_text().strip()
    timeout = int((base / "timeout").read_text())
    if promoting:
        require(state == "active" and timeout == ARMED_TIMEOUT, "wrong watchdog state or timeout")
        require(parent_holds(meta.st_rdev), "watchdog not held by the invoking process")
    else:
        require(state == "inactive", "watchdog already active before Patroni start")
    return {"device": name, "driver": driver, "state": state, "timeoutSeconds": timeout}


def redfish_get(item, result):
    ca = INVENTORY.with_name("bmc-ca.pem")
    meta = ca.lstat()
    require(stat.S_ISREG(meta.st_mode) and meta.st_uid == 0 and not (meta.st_mode & 0o022),
            "unsafe management CA")
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.hostname_checks_common_name = False
    tls.load_verify_locations(cafile=str(ca))
    require(not sys.stdin.isatty(), "pipe a read-only BMC token into stdin")
    token = sys.stdin.buffer.read(4099)
    require(re.fullmatch(rb"[!-~]{1,4096}(?:\r?\n)?", token), "invalid token input")
    # Inventory permits only a literal IPv4 host and a single ComputerSystem URI.
    # No proxy discovery, authentication negotiation, retries or redirects.
    connection = http.client.HTTPSConnection(item["bmc"], 443, timeout=5, context=tls)
    start = time.monotonic()
    try:
        connection.connect()
        names = connection.sock.getpeercert().get("subjectAltName", ())
        require(("IP Address", item["bmc"]) in names, "management IP SAN mismatch")
        connection.request("GET", item["systemPath"], headers={
            "X-Auth-Token": token.rstrip(b"\r\n"),
            "Accept": "application/json",
            "Cache-Control": "no-cache, no-store",
            "Connection": "close",
        })
        with connection.getresponse() as response:
            result["httpStatus"] = response.status
            require(response.status == 200 and response.getheader("Location") is None, "unexpected HTTP response")
            require(response.getheader("Content-Type", "").partition(";")[0].strip().lower() == "application/json",
                    "expected Redfish JSON")
            data = response.read(1024 * 1024 + 1)
            require(not response.length and 0 < len(data) <= 1024 * 1024, "truncated or oversized response")
            result["observedAt"] = datetime.now(timezone.utc).isoformat()
            return data
    finally:
        connection.close()
        result["elapsedMs"] = round((time.monotonic() - start) * 1000, 3)


def power_observation(args, item, result):
    require(args.address == item["bmc"], "wrong BMC address")
    live = args.action in ("live-on", "live-off")
    result.update(source="direct" if live else "offline", identityMatched=False)
    data = redfish_get(item, result) if live else sys.stdin.buffer.read(1024 * 1024 + 1)
    receipt = decode(data)
    result["responseSha256"] = hashlib.sha256(data).hexdigest()
    require(receipt["@odata.id"] == item["systemPath"] and
            system_uuid(receipt["UUID"]) == system_uuid(item["uuid"]), "wrong Redfish ComputerSystem")
    result["identityMatched"] = True
    state = receipt["PowerState"]
    result["observedPower"] = state if state in ("On", "Off", "PoweringOn", "PoweringOff") else "unknown"
    require(state == ("On" if args.action.endswith("-on") else "Off"), "unexpected power state")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("chassis", "startup", "pre-promote", "expect-on", "expect-off",
                                           "live-on", "live-off"))
    parser.add_argument("node", choices=NODES)
    parser.add_argument("--address", required=True, help="node IPv4, or the BMC IPv4 for a Redfish observation")
    parser.add_argument("--device", help="rendered Patroni watchdog path")
    args = parser.parse_args()
    result = {"action": args.action, "node": args.node, "ok": False}
    try:
        item = inventory()[args.node]
        if args.action in ("expect-on", "expect-off", "live-on", "live-off"):
            power_observation(args, item, result)
        else:
            require(args.address == item["address"], "wrong host address")
            expected_user = "root" if args.action == "chassis" else "postgres"
            require(pwd.getpwuid(os.geteuid()).pw_name == expected_user, "wrong service identity")
            local_host(item)
            if args.action != "chassis":
                require(args.device == "/dev/" + item["watchdog"], "wrong configured device")
                result.update(watchdog(item, args.action == "pre-promote"))
        result["ok"] = True
    except Refused as exc:
        result["reason"] = str(exc)
    except (OSError, KeyError, TypeError, ValueError, AttributeError, RecursionError, subprocess.SubprocessError,
            http.client.HTTPException):
        result["reason"] = "unavailable or invalid inventory, host metadata or Redfish response"
    result["checkedAt"] = datetime.now(timezone.utc).isoformat()
    print(json.dumps(result, sort_keys=True))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
