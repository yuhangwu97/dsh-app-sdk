#!/bin/sh
# From the repository root, after installing the SDK build dependencies.
set -eu
out="${SITE_OUT:-site/dist}/downloads"
mkdir -p "$out"
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
npm run build
archive="$(npm pack --ignore-scripts --silent --pack-destination "$stage")"
runtime="$(npm pack ./dsh-runtime --ignore-scripts --silent --pack-destination "$stage")"
guardrails="$(npm pack ./guardrails --ignore-scripts --silent --pack-destination "$stage")"
studio="$(npm pack ./studio --ignore-scripts --silent --pack-destination "$stage")"
plugins="$(npm pack ./plugin-kit --ignore-scripts --silent --pack-destination "$stage")"
npm run pack:client -- --pack-destination "$stage"
(cd "$stage" && shasum -a 256 *.tgz > SHA256SUMS)
# Release verification requires all six packages at the release version. On main
# the two new packages may be Unreleased (next release) while the published
# packages carry the older version; the release branch runs the full check.
if node -e "const v=require('./package.json').version; process.exit(['./dsh-runtime/package.json','./guardrails/package.json','./studio/package.json','./plugin-kit/package.json','./clients/browser/package.json'].every(p=>require(p).version===v)?0:1)"; then
  python3 scripts/check-release.py --npm-only "$stage"
else
  echo "Skipping release archive verification on mixed main/release-candidate versions"
fi

# Keep the existing Pages URLs and per-directory checksum manifests.
mkdir -p "$out/client"
cp "$stage/$archive" "$stage/$runtime" "$stage/$guardrails" "$stage/$studio" "$stage/$plugins" "$out/"
cp "$stage"/yuhangwu97-dsh-app-client-*.tgz "$out/client/dsh-app-client.tgz"
(cd "$out" && shasum -a 256 "$archive" "$runtime" "$guardrails" "$studio" "$plugins" > SHA256SUMS)
(cd "$out/client" && shasum -a 256 dsh-app-client.tgz > SHA256SUMS)
git rev-parse HEAD > "$out/SOURCE_COMMIT"

# Match the executable bit npm applies to its installed bin, so the ZIP and
# an installed CLI produce the same runtime digest for the same SDK revision.
chmod 755 dist/cli.js
node dist/cli.js init enterprise "$stage/dsh-workspace"
node dist/cli.js init office "$stage/dsh-office"
node dist/cli.js init replenishment "$stage/dsh-replenishment"
python3 - "$out" "$stage" <<'PY'
from pathlib import Path
from shutil import make_archive
import sys

for name in ('dsh-workspace', 'dsh-office', 'dsh-replenishment'):
    make_archive(str(Path(sys.argv[1]).resolve() / name), 'zip', sys.argv[2], name)
PY
(cd "$out" && for archive in dsh-workspace.zip dsh-office.zip dsh-replenishment.zip; do
  shasum -a 256 "$archive" > "$archive.sha256"
done)
