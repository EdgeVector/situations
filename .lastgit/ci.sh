#!/usr/bin/env bash
# LastGit merge gate for situations (public OSS dual-home).
set -euo pipefail
cd "$(dirname "$0")/.."
shopt -s nullglob 2>/dev/null || true

echo "== shell syntax =="
for f in .lastgit/*.sh bin/* scripts/*.sh; do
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

echo "== lastdb-app.json: version, access, no named alternate key, no marked field =="
want_version=$(jq -r .version package.json)
jq -e --arg version "$want_version" '
  ([.schemas[] | "\(.owner_app_id)/\(.name)"]) as $names
  | .app_id == "situations" and .version == $version and .dependencies == []
  and (.schemas | length == 7)
  and (.schemas | all(.record_keys.alternates == {} and (has("field_keys") | not)))
  and .access == {"read": $names, "write": $names, "extensions": []}
' lastdb-app.json >/dev/null || {
  echo "lastdb-app.json: wrong version, access, dependencies, a named alternate key, or a marked field" >&2
  exit 1
}

echo "lastgit ci gate PASSED"
