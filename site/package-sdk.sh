#!/bin/sh
# From the repository root, after installing the SDK build dependencies.
set -eu
out="${SITE_OUT:-site/dist}/downloads"
mkdir -p "$out"
npm run build
archive="$(npm pack --ignore-scripts --silent --pack-destination "$out")"
(cd "$out" && shasum -a 256 "$archive" > SHA256SUMS)
python3 scripts/check-release.py --npm-only "$out"
git rev-parse HEAD > "$out/SOURCE_COMMIT"

# Build the standalone browser entry from the same revision, with its own digest.
mkdir -p "$out/client"
npm run pack:client -- --pack-destination "$out/client"
(cd "$out/client" && mv yuhangwu97-dsh-app-client-*.tgz dsh-app-client.tgz && shasum -a 256 dsh-app-client.tgz > SHA256SUMS)

# Publish the exact editable project that the CLI generates, without installing
# dependencies, creating a token, or including anything from the caller's home.
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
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
