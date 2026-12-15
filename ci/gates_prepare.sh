#!/usr/bin/env bash
# Prepare LastDB source helpers and app dependencies for Situations product gates.
# Expects LASTDB_REVISION and RUNNER_TEMP from app-lastdb-gates.
set -euo pipefail

test -n "${LASTDB_REVISION:-}"
[[ "$LASTDB_REVISION" =~ ^[0-9a-f]{40}$ ]]

source="$RUNNER_TEMP/lastdb-source"
if [ ! -d "$source/.git" ]; then
  env -u GH_TOKEN -u GITHUB_TOKEN git clone --no-checkout --filter=blob:none \
    https://github.com/EdgeVector/lastdb.git "$source"
fi
git -C "$source" checkout --detach "$LASTDB_REVISION"
test "$(git -C "$source" rev-parse HEAD)" = "$LASTDB_REVISION"
test -f "$source/scripts/harness.py"

for attempt in 1 2 3; do
  perl -e 'alarm 120; exec @ARGV' bun install --frozen-lockfile && break
  test "$attempt" -lt 3 || exit 1
done