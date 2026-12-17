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
