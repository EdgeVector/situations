#!/usr/bin/env bash
# Merge gate for situations.
set -euo pipefail
cd "$(dirname "$0")/.."
shopt -s nullglob 2>/dev/null || true

echo "== shell syntax =="
for f in bin/* scripts/*.sh; do
  [ -e "$f" ] || continue
  case "$f" in
    *.sh|bin/situations|bin/fsituations)
      echo "bash -n $f"
      bash -n "$f"
      ;;
  esac
done

echo "== dependencies =="
bun install --frozen-lockfile

echo "== typecheck / build =="
for f in src/*.ts; do
  [ -e "$f" ] || continue
  echo "bun build $f"
  bun build "$f" --target=bun --outfile=/dev/null
done
bun run typecheck

echo "== artifact build =="
bun run build

echo "== lastdb-app.json: generated from src/schemas.ts =="
bun scripts/manifest.ts --check
want_version=$(jq -r .version package.json)
jq -e --arg version "$want_version" '
  .app_id as $app
  | ([.schemas[] | "\($app)/\(.name)"]) as $names
  | .app_id == "situations" and .version == $version and .dependencies == {}
  and .app_api_version == 5
  and (.schemas | length == 2)
  and (.schemas | all((has("owner_app_id") or has("identity_hash") or has("identity_hash_algo_version")) | not))
  and (.schemas | all(
      (.record_keys | keys == ["primary"])
      and (has("field_keys") | not)
      and (
        (.schema_type == "Hash" and .record_keys.primary == {"kind": "hash"})
        or (.schema_type == "HashRange" and .record_keys.primary == {"kind": "hash_range", "range_type": "String"})
      )
    ))
  and .access == {"read": $names, "write": $names, "extensions": []}
' lastdb-app.json >/dev/null || {
  echo "lastdb-app.json: wrong version, app API version, access, dependencies, or schema members" >&2
  exit 1
}

echo "== cli smoke (no node) =="
bun src/cli.ts --help >/dev/null
test "$(bun src/cli.ts version)" = "$want_version"

echo "ci gate PASSED"
