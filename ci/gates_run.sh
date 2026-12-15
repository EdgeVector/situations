#!/usr/bin/env bash
# Run Situations product operations on the current LastDB channel (app-lastdb-gates).
set -euo pipefail

test -n "${LASTDB_BIN:-}"
test -n "${LASTDB_CHANNEL:-}"
test -n "${LASTDB_REVISION:-}"
test -n "${LASTDB_VERSION:-}"
candidate_revision="$(git rev-parse HEAD)"
output="$RUNNER_TEMP/situations-results"
mkdir -m 700 -p "$output"

python3 scripts/product-operations.py \
  --candidate "$GITHUB_WORKSPACE" \
  --candidate-revision "$candidate_revision" \
  --lastdb "$LASTDB_BIN/lastdb" \
  --daemon-channel "$LASTDB_CHANNEL" \
  --daemon-revision "$LASTDB_REVISION" \
  --daemon-version "$LASTDB_VERSION" \
  --lastdb-source "$RUNNER_TEMP/lastdb-source" \
  --output "$output"