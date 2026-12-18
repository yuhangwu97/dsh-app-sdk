#!/bin/sh
# From the repository root, after installing the SDK build dependencies.
set -eu
out="${SITE_OUT:-site/dist}/downloads"
mkdir -p "$out"
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
npm run build
archive="$(npm pack --ignore-scripts --silent --pack-destination "$stage")"
npm run pack:client -- --pack-destination "$stage"
(cd "$stage" && shasum -a 256 *.tgz > SHA256SUMS)
python3 scripts/check-release.py --npm-only "$stage"

# Keep the existing Pages URLs and per-directory checksum manifests.
mkdir -p "$out/client"
cp "$stage/$archive" "$out/"
cp "$stage"/yuhangwu97-dsh-app-client-*.tgz "$out/client/dsh-app-client.tgz"
(cd "$out" && shasum -a 256 "$archive" > SHA256SUMS)
(cd "$out/client" && shasum -a 256 dsh-app-client.tgz > SHA256SUMS)
git rev-parse HEAD > "$out/SOURCE_COMMIT"

# Match the executable bit npm applies to its installed bin, so the ZIP and
# an installed CLI produce the same runtime digest for the same SDK revision.
chmod 755 dist/cli.js
node dist/cli.js init enterprise "$stage/dsh-workspace"
python3 - "$out" "$stage" <<'PY'
from pathlib import Path
from shutil import make_archive
import sys

make_archive(str(Path(sys.argv[1]).resolve() / 'dsh-workspace'), 'zip', sys.argv[2], 'dsh-workspace')
PY
(cd "$out" && shasum -a 256 dsh-workspace.zip > dsh-workspace.zip.sha256)
