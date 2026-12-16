#!/usr/bin/env bash
# Run from a built checkout against two disposable local Linux containers.
set -euo pipefail
image="${DSH_TEST_PG_IMAGE:-pgvector/pgvector@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30}"
containers=()
cleanup() {
  local id
  if (( ${#containers[@]} == 0 )); then return; fi
  for id in "${containers[@]}"; do
    docker stop "$id" >/dev/null || echo "Check disposal of $id" >&2
  done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start_cluster() {
  local id binding i
  POSTGRES_PASSWORD=$(node -p "require('node:crypto').randomBytes(32).toString('hex')")
  export POSTGRES_PASSWORD
  id=$(docker run --rm --detach --publish 127.0.0.1::5432 --env POSTGRES_PASSWORD \
    --tmpfs /var/lib/postgresql/data:rw,size=768m "$image")
  containers+=("$id")
  echo "Disposable test cluster $id"
  binding=$(docker port "$id" 5432/tcp)
  [[ "$binding" =~ ^127\.0\.0\.1:[0-9]+$ ]]
  for i in {1..60}; do
    if docker exec "$id" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then
      export "${1}_CONTAINER=$id" "${1}_PASSWORD=$POSTGRES_PASSWORD" "${1}_PORT=${binding##*:}"
      unset POSTGRES_PASSWORD
      return
    fi
    sleep 1
  done
  echo 'Test cluster did not start' >&2
  exit 1
}

start_cluster DSH_TEST_POSTGRES
if [[ "${DSH_TEST_LOCAL_OAUTH:-0}" == 1 ]]; then
  node test/integration/oauth/verify.mjs --postgres
fi
node --test --test-concurrency=2 test/integration/*postgres.test.mjs
node scripts/verify-restore.mjs
start_cluster DSH_TEST_RESTORE
node scripts/verify-restore.mjs --independent
