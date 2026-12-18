"""Core identity, errors, and in-process business tools for DSH App SDK."""

from __future__ import annotations

import asyncio
import copy
import inspect
import json
import math
import re
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

ErrorCode = Literal[
    "INVALID_INPUT",
    "INVALID_OUTPUT",
    "DENIED",
    "TOOL_FAILED",
    "PLUGIN_CAPABILITY_MISSING",
    "PLUGIN_CONFLICT",
    "INSTALL_FAILED",
    "UNEXPECTED_TOOL",
    "NOT_CONFIGURED",
    "MODEL_UNAVAILABLE",
    "MODEL_LIMIT",
    "TENANT_BUSY",
    "QUOTA_EXCEEDED",
    "MEMORY_CONFLICT",
    "REVISION_CONFLICT",
    "DELEGATION_LIMIT",
    "RUNTIME_FAILED",
    "MISSING_RECEIPT",
    "INSUFFICIENT_EVIDENCE",
    "ABORTED",
]

VALID_ERROR_CODES: frozenset[str] = frozenset(
    {
        "INVALID_INPUT",
        "INVALID_OUTPUT",
        "DENIED",
        "TOOL_FAILED",
        "PLUGIN_CAPABILITY_MISSING",
        "PLUGIN_CONFLICT",
        "INSTALL_FAILED",
        "UNEXPECTED_TOOL",
        "NOT_CONFIGURED",
        "MODEL_UNAVAILABLE",
        "MODEL_LIMIT",
        "TENANT_BUSY",
        "QUOTA_EXCEEDED",
        "MEMORY_CONFLICT",
        "REVISION_CONFLICT",
        "DELEGATION_LIMIT",
        "RUNTIME_FAILED",
        "MISSING_RECEIPT",
        "INSUFFICIENT_EVIDENCE",
        "ABORTED",
    }
)


class AppError(Exception):
    """Structured SDK error with a closed set of public error codes."""

    def __init__(self, code: ErrorCode, detail: str | None = None):
        if code not in VALID_ERROR_CODES:
            raise ValueError(f"Unknown AppError code: {code!r}")
        self.code: ErrorCode = code
        self.detail: str | None = detail
        super().__init__(f"{code} · {detail}" if detail else code)


@dataclass(frozen=True)
class Principal:
    """Tenant-scoped caller identity. Always validate with identity() before use."""

    tenant: str
    user: str


def identity(value: Principal | Mapping[str, Any] | None) -> Principal:
    """Validate and return an immutable Principal, rejecting blank fields with DENIED."""
    if isinstance(value, Principal):
        tenant: Any = value.tenant
        user: Any = value.user
    elif isinstance(value, Mapping) and set(value.keys()) == {"tenant", "user"}:
        tenant = value.get("tenant")
        user = value.get("user")
    else:
        raise AppError("DENIED")
    if (
        not isinstance(tenant, str)
        or not tenant.strip()
        or not isinstance(user, str)
        or not user.strip()
    ):
        raise AppError("DENIED")
    return Principal(tenant=tenant, user=user)


CheckAccess = Callable[[], Awaitable[None] | None]
CancelCheck = Callable[[], bool]


@dataclass(frozen=True)
class ToolContext:
    """Execution context passed to business tool handlers."""

    principal: Principal
    cancelled: CancelCheck | None = None
    check_access: CheckAccess | None = None

    def is_aborted(self) -> bool:
        return self.cancelled is not None and bool(self.cancelled())

    def throw_if_aborted(self) -> None:
        if self.is_aborted():
            raise AppError("ABORTED")


def _resolve_sync(value: Any) -> Any:
    """Resolve an awaitable synchronously when called from a non-async context."""
    if not inspect.isawaitable(value):
        return value
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(_await_value(value))
    # Close unawaited coroutine cleanly to avoid RuntimeWarning before failing.
    if inspect.iscoroutine(value):
        value.close()
    raise RuntimeError(
        "Cannot run an async handler synchronously inside an active event loop; use the async API"
    )


async def _await_value(value: Any) -> Any:
    return await value


async def _resolve_async(value: Any) -> Any:
    if inspect.isawaitable(value):
        return await value
    return value


_TOOL_NAME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9_]{0,63}$")
_MAX_SCHEMA_DEPTH = 4
_MAX_OBJECT_KEYS = 32
_MAX_TOTAL_KEYS = 64
_MAX_OUTPUT_BYTES = 64_000
_SCALAR_TYPES = frozenset({"string", "integer", "number", "boolean"})
_FORBIDDEN_KEYS = frozenset({"__proto__", "constructor", "prototype"})
_UNSUPPORTED_KEYWORDS = (
    "$ref",
    "anyOf",
    "oneOf",
    "allOf",
    "not",
    "prefixItems",
    "patternProperties",
    "propertyNames",
)


def _is_plain_dict(value: Any) -> bool:
    return isinstance(value, dict)


def _is_neg_zero(value: Any) -> bool:
    return isinstance(value, float) and value == 0.0 and math.copysign(1.0, value) < 0.0


def _scalar_matches(schema_type: str, value: Any) -> bool:
    if schema_type == "string":
        return isinstance(value, str)
    if schema_type == "boolean":
        return type(value) is bool
    if schema_type == "integer":
        return type(value) is int
    if schema_type == "number":
        return (
            type(value) in (int, float)
            and math.isfinite(value)
            and not _is_neg_zero(value)
        )
    return False


def _assert_supported_keywords(node: Mapping[str, Any], path: str) -> None:
    for kw in _UNSUPPORTED_KEYWORDS:
        if kw in node:
            raise AppError("INVALID_INPUT", f"Unsupported tool parameter schema: {path}")


class _CompileState:
    __slots__ = ("total_keys", "seen")

    def __init__(self) -> None:
        self.total_keys = 0
        self.seen: set[int] = set()


def _compile_property_map(
    raw_obj: Mapping[str, Any],
    path: str,
    depth: int,
    state: _CompileState,
) -> dict[str, dict[str, Any]]:
    _assert_supported_keywords(raw_obj, path)
    if raw_obj.get("type") != "object" or not _is_plain_dict(raw_obj.get("properties")):
        raise AppError("INVALID_INPUT", f"Unsupported tool parameter schema: {path}")
    if "additionalProperties" in raw_obj and raw_obj["additionalProperties"] is not False:
        raise AppError("INVALID_INPUT", f"Open object tool parameters are not supported: {path}")
    props: dict[str, Any] = raw_obj["properties"]
    if len(props) > _MAX_OBJECT_KEYS:
        raise AppError("INVALID_INPUT", f"Too many tool parameter keys: {path}")
    state.total_keys += len(props)
    if state.total_keys > _MAX_TOTAL_KEYS:
        raise AppError("INVALID_INPUT", f"Too many tool parameter keys: {path}")
    raw_required = raw_obj.get("required")
    required: set[str] = set()
    if raw_required is not None:
        if not isinstance(raw_required, (list, tuple)) or any(
            not isinstance(item, str) for item in raw_required
        ):
            raise AppError("INVALID_INPUT", f"Unsupported tool parameter required list: {path}")
        required = set(raw_required)
    compiled: dict[str, dict[str, Any]] = {}
    for prop_name, prop_schema in props.items():
        if not isinstance(prop_name, str) or not prop_name or prop_name in _FORBIDDEN_KEYS:
            raise AppError("INVALID_INPUT", f"Unsupported tool parameter name: {prop_name}")
        child_path = f"{path}.{prop_name}" if path else prop_name
        node = _compile_value_node(prop_schema, child_path, depth, state)
        if prop_name in required:
            node["required"] = True
        compiled[prop_name] = node
    for req_name in required:
        if req_name not in compiled:
            raise AppError("INVALID_INPUT", f"Unknown required tool parameter: {req_name}")
    return compiled


def _compile_value_node(
    raw_node: Any,
    path: str,
    depth: int,
    state: _CompileState,
) -> dict[str, Any]:
    if not _is_plain_dict(raw_node):
        raise AppError("INVALID_INPUT", f"Unsupported tool parameter schema: {path}")
    node_id = id(raw_node)
    if node_id in state.seen:
        raise AppError("INVALID_INPUT", f"Circular tool parameter schema: {path}")
    _assert_supported_keywords(raw_node, path)
    node_type = raw_node.get("type")
    if not isinstance(node_type, str):
        raise AppError("INVALID_INPUT", f"Unsupported tool parameter type: {path}")
    state.seen.add(node_id)
    try:
        desc = raw_node.get("description")
        description = desc if isinstance(desc, str) and len(desc) > 0 else None
        if node_type in _SCALAR_TYPES:
            compiled: dict[str, Any] = {"type": node_type}
            if description is not None:
                compiled["description"] = description
            if "enum" in raw_node:
                enum_vals = raw_node["enum"]
                if (
                    not isinstance(enum_vals, list)
                    or len(enum_vals) == 0
                    or not all(_scalar_matches(node_type, entry) for entry in enum_vals)
                ):
                    raise AppError("INVALID_INPUT", f"Unsupported tool parameter enum: {path}")
                compiled["enum"] = list(enum_vals)
            if "const" in raw_node:
                const_val = raw_node["const"]
                if not _scalar_matches(node_type, const_val):
                    raise AppError("INVALID_INPUT", f"Unsupported tool parameter const: {path}")
                compiled["const"] = const_val
            if node_type == "string":
                for bound in ("minLength", "maxLength"):
                    if bound in raw_node:
                        val = raw_node[bound]
                        if type(val) is not int or val < 0:
                            raise AppError("INVALID_INPUT", f"Unsupported {bound}: {path}")
                        compiled[bound] = val
                if "pattern" in raw_node:
                    pat = raw_node["pattern"]
                    if not isinstance(pat, str):
                        raise AppError("INVALID_INPUT", f"Unsupported pattern: {path}")
                    try:
                        re.compile(pat)
                    except re.error:
                        raise AppError("INVALID_INPUT", f"Invalid pattern: {path}") from None
                    compiled["pattern"] = pat
            if node_type in ("integer", "number"):
                for bound in ("minimum", "maximum"):
                    if bound in raw_node:
                        val = raw_node[bound]
                        if not _scalar_matches("number", val):
                            raise AppError("INVALID_INPUT", f"Unsupported {bound}: {path}")
                        compiled[bound] = val
            return compiled
        if node_type == "object":
            if depth + 1 > _MAX_SCHEMA_DEPTH:
                raise AppError("INVALID_INPUT", f"Tool parameter nesting exceeds depth limit: {path}")
            properties = _compile_property_map(raw_node, path, depth + 1, state)
            compiled = {
                "type": "object",
                "properties": properties,
                "additionalProperties": False,
            }
            if description is not None:
                compiled["description"] = description
            return compiled
        if node_type == "array":
            if depth + 1 > _MAX_SCHEMA_DEPTH:
                raise AppError("INVALID_INPUT", f"Tool parameter nesting exceeds depth limit: {path}")
            raw_items = raw_node.get("items")
            if not _is_plain_dict(raw_items):
                raise AppError("INVALID_INPUT", f"Array tool parameters require typed items: {path}")
            items = _compile_value_node(raw_items, f"{path}[]", depth + 1, state)
            compiled = {"type": "array", "items": items}
            if description is not None:
                compiled["description"] = description
            for bound in ("minItems", "maxItems"):
                if bound in raw_node:
                    val = raw_node[bound]
                    if type(val) is not int or val < 0:
                        raise AppError("INVALID_INPUT", f"Unsupported {bound}: {path}")
                    compiled[bound] = val
            return compiled
        raise AppError("INVALID_INPUT", f"Unsupported tool parameter type: {path}")
    finally:
        state.seen.discard(node_id)


def _validate_against_map(
    value: Any,
    prop_map: Mapping[str, Mapping[str, Any]],
    error_code: ErrorCode,
    tool_name: str,
) -> dict[str, Any]:
    if not _is_plain_dict(value):
        raise AppError(error_code, tool_name)
    for k in value:
        if not isinstance(k, str) or k not in prop_map:
            raise AppError(error_code, tool_name)
    validated: dict[str, Any] = {}
    for prop_name, node in prop_map.items():
        if prop_name not in value:
            if node.get("required") is True:
                raise AppError(error_code, tool_name)
            continue
        validated[prop_name] = _validate_against_node(
            value[prop_name], node, error_code, tool_name
        )
    return validated


def _validate_against_node(
    value: Any,
    node: Mapping[str, Any],
    error_code: ErrorCode,
    tool_name: str,
) -> Any:
    node_type = node["type"]
    if node_type in _SCALAR_TYPES:
        if not _scalar_matches(node_type, value):
            raise AppError(error_code, tool_name)
        if "enum" in node:
            if not any(
                type(value) is type(entry) and value == entry for entry in node["enum"]
            ):
                raise AppError(error_code, tool_name)
        if "const" in node:
            const_val = node["const"]
            if type(value) is not type(const_val) or value != const_val:
                raise AppError(error_code, tool_name)
        if node_type == "string":
            if "minLength" in node and len(value) < node["minLength"]:
                raise AppError(error_code, tool_name)
            if "maxLength" in node and len(value) > node["maxLength"]:
                raise AppError(error_code, tool_name)
            if "pattern" in node and re.search(node["pattern"], value) is None:
                raise AppError(error_code, tool_name)
        elif node_type in ("integer", "number"):
            if "minimum" in node and value < node["minimum"]:
                raise AppError(error_code, tool_name)
            if "maximum" in node and value > node["maximum"]:
                raise AppError(error_code, tool_name)
        return value
    if node_type == "object":
        return _validate_against_map(value, node["properties"], error_code, tool_name)
    if node_type == "array":
        if not isinstance(value, list):
            raise AppError(error_code, tool_name)
        if "minItems" in node and len(value) < node["minItems"]:
            raise AppError(error_code, tool_name)
        if "maxItems" in node and len(value) > node["maxItems"]:
            raise AppError(error_code, tool_name)
        return [
            _validate_against_node(item, node["items"], error_code, tool_name)
            for item in value
        ]
    raise AppError(error_code, tool_name)


def _to_json_schema_object(prop_map: Mapping[str, Mapping[str, Any]]) -> dict[str, Any]:
    """Convert internal compiled parameter map to standard JSON Schema for model APIs."""
    properties: dict[str, Any] = {}
    required: list[str] = []
    for name, node in prop_map.items():
        if node.get("required") is True:
            required.append(name)
        properties[name] = _node_to_json_schema(node)
    schema: dict[str, Any] = {
        "type": "object",
        "properties": properties,
        "additionalProperties": False,
    }
    if required:
        schema["required"] = required
    return schema


def _node_to_json_schema(node: Mapping[str, Any]) -> dict[str, Any]:
    node_type = node["type"]
    out: dict[str, Any] = {"type": node_type}
    if "description" in node:
        out["description"] = node["description"]
    if node_type in _SCALAR_TYPES:
        for k in ("enum", "const", "minLength", "maxLength", "pattern", "minimum", "maximum"):
            if k in node:
                out[k] = copy.deepcopy(node[k])
        return out
    if node_type == "object":
        sub = _to_json_schema_object(node["properties"])
        if "description" in node:
            sub["description"] = node["description"]
        return sub
    if node_type == "array":
        out["items"] = _node_to_json_schema(node["items"])
        for k in ("minItems", "maxItems"):
            if k in node:
                out[k] = node[k]
        return out
    return out


def _serialize_tool_output(value: Any, tool_name: str) -> str:
    """Strictly serialize tool output to JSON and enforce the 64KB cap."""
    try:
        encoded = json.dumps(value, ensure_ascii=False, allow_nan=False)
        raw_bytes = encoded.encode("utf-8")
    except (TypeError, ValueError, OverflowError, UnicodeEncodeError):
        raise AppError("INVALID_OUTPUT", tool_name) from None
    if not raw_bytes or len(raw_bytes) > _MAX_OUTPUT_BYTES:
        raise AppError("INVALID_OUTPUT", tool_name)
    return encoded


class BusinessTool:
    """Authorized, strictly validated in-process business tool."""

    def __init__(
        self,
        *,
        name: str,
        description: str,
        parameters: dict[str, dict[str, Any]],
        output_node: dict[str, Any] | None,
        authorize: Callable[[Principal, dict[str, Any]], Awaitable[bool] | bool],
        execute: Callable[[dict[str, Any], ToolContext], Awaitable[Any] | Any],
    ):
        self.name = name
        self.description = description
        self._parameters = parameters
        self._output_node = output_node
        self._authorize = authorize
        self._execute = execute

    @property
    def parameters(self) -> dict[str, dict[str, Any]]:
        """Deep copy of the compiled parameter map (DSH bridge format)."""
        return copy.deepcopy(self._parameters)

    @property
    def json_schema(self) -> dict[str, Any]:
        """Standard JSON Schema representation for OpenAI / Anthropic tool definitions."""
        return _to_json_schema_object(self._parameters)

    def _validate_and_prepare(
        self,
        args: Any,
        context: ToolContext | Principal,
    ) -> tuple[dict[str, Any], ToolContext]:
        if isinstance(context, ToolContext):
            ctx = context
        else:
            ctx = ToolContext(principal=identity(context))
        ctx.throw_if_aborted()
        validated = _validate_against_map(args, self._parameters, "INVALID_INPUT", self.name)
        principal = identity(ctx.principal)
        return validated, ToolContext(
            principal=principal,
            cancelled=ctx.cancelled,
            check_access=ctx.check_access,
        )

    def _finalize_output(self, raw_result: Any) -> str:
        if self._output_node is not None:
            checked = _validate_against_node(
                raw_result, self._output_node, "INVALID_OUTPUT", self.name
            )
            return _serialize_tool_output(checked, self.name)
        return _serialize_tool_output(raw_result, self.name)

    def invoke(self, args: Any, context: ToolContext | Principal) -> str:
        """Synchronously validate, authorize, check access (TOCTOU), execute, and cap output."""
        validated, ctx = self._validate_and_prepare(args, context)
        try:
            allowed = _resolve_sync(self._authorize(ctx.principal, copy.deepcopy(validated)))
        except AppError:
            raise
        except Exception:
            raise AppError("DENIED", self.name) from None
        if allowed is not True:
            raise AppError("DENIED", self.name)

        if ctx.check_access is not None:
            try:
                _resolve_sync(ctx.check_access())
            except AppError:
                raise
            except Exception:
                raise AppError("DENIED", self.name) from None
        ctx.throw_if_aborted()

        try:
            raw_result = _resolve_sync(self._execute(copy.deepcopy(validated), ctx))
        except AppError:
            raise
        except Exception:
            raise AppError("TOOL_FAILED", self.name) from None

        ctx.throw_if_aborted()
        if ctx.check_access is not None:
            try:
                _resolve_sync(ctx.check_access())
            except AppError:
                raise
            except Exception:
                raise AppError("DENIED", self.name) from None
        ctx.throw_if_aborted()
        return self._finalize_output(raw_result)

    async def ainvoke(self, args: Any, context: ToolContext | Principal) -> str:
        """Asynchronously validate, authorize, check access (TOCTOU), execute, and cap output."""
        validated, ctx = self._validate_and_prepare(args, context)
        try:
            allowed = await _resolve_async(
                self._authorize(ctx.principal, copy.deepcopy(validated))
            )
        except AppError:
            raise
        except Exception:
            raise AppError("DENIED", self.name) from None
        if allowed is not True:
            raise AppError("DENIED", self.name)

        if ctx.check_access is not None:
            try:
                await _resolve_async(ctx.check_access())
            except AppError:
                raise
            except Exception:
                raise AppError("DENIED", self.name) from None
        ctx.throw_if_aborted()

        try:
            raw_result = await _resolve_async(self._execute(copy.deepcopy(validated), ctx))
        except AppError:
            raise
        except Exception:
            raise AppError("TOOL_FAILED", self.name) from None

        ctx.throw_if_aborted()
        if ctx.check_access is not None:
            try:
                await _resolve_async(ctx.check_access())
            except AppError:
                raise
            except Exception:
                raise AppError("DENIED", self.name) from None
        ctx.throw_if_aborted()
        return self._finalize_output(raw_result)


def tool(
    name: str,
    description: str,
    input_schema: Mapping[str, Any],
    authorize: Callable[[Principal, dict[str, Any]], Awaitable[bool] | bool],
    execute: Callable[[dict[str, Any], ToolContext], Awaitable[Any] | Any],
    output_schema: Mapping[str, Any] | None = None,
) -> BusinessTool:
    """Create a strictly validated, authorized in-process BusinessTool."""
    if not isinstance(name, str) or not _TOOL_NAME_RE.fullmatch(name):
        raise AppError("INVALID_INPUT", "tool name")
    if not isinstance(description, str) or not description.strip():
        raise AppError("INVALID_INPUT", "tool description")
    if not callable(authorize) or not callable(execute):
        raise AppError("INVALID_INPUT", "tool callbacks")
    if not isinstance(input_schema, Mapping):
        raise AppError("INVALID_INPUT", "Unsupported tool input schema")
    state = _CompileState()
    state.seen.add(id(input_schema))
    parameters = _compile_property_map(input_schema, "", 0, state)
    output_node: dict[str, Any] | None = None
    if output_schema is not None:
        if not isinstance(output_schema, Mapping):
            raise AppError("INVALID_INPUT", "Unsupported tool output schema")
        output_node = _compile_value_node(output_schema, "output", 0, _CompileState())
    return BusinessTool(
        name=name,
        description=description,
        parameters=parameters,
        output_node=output_node,
        authorize=authorize,
        execute=execute,
    )
