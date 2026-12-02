#!/bin/bash
# The full local gate before a merge to develop: GitHub CI runs only typecheck and
# unit tests, so this is where the Playwright e2e suite runs.
# Usage: scripts/gate.sh [--no-e2e]   (from the repository root of a branch checkout)
# Merges origin/develop first and stops on a conflict, a leftover conflict marker or any failure.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
logs=$(mktemp -d)
pnpm() { npx -y pnpm@11.9.0 "$@"; }
git fetch -q origin
git merge --no-edit origin/develop >/dev/null || { echo "GATE FAIL: merge conflict"; git diff --name-only --diff-filter=U; exit 1; }
if git grep -nE '^(<<<<<<<|>>>>>>>) ' ; then echo "GATE FAIL: conflict markers"; exit 1; fi
pnpm install --frozen-lockfile >/dev/null 2>&1
pnpm -r typecheck >"$logs/typecheck.log" 2>&1 || { echo "GATE FAIL: typecheck"; grep -E "error" "$logs/typecheck.log" | head -20; exit 1; }
echo "typecheck ok"
# One Vitest worker per package keeps memory low on a small machine.
for p in app-spec server web; do
  (cd "packages/$p" && npx vitest run --maxWorkers=1 >"$logs/$p.log" 2>&1) || { echo "GATE FAIL: $p tests"; grep -E "FAIL|×" "$logs/$p.log" | head -20; exit 1; }
  echo "$p: $(grep -E 'Tests ' "$logs/$p.log")"
done
if [ "${1:-}" != "--no-e2e" ]; then
  (cd packages/web && pnpm build >"$logs/build.log" 2>&1 && LOG_LEVEL=silent NODE_OPTIONS=--no-warnings=ExperimentalWarning npx playwright test --workers=1 >"$logs/e2e.log" 2>&1) || { echo "GATE FAIL: e2e (log: $logs/e2e.log)"; grep -E "✘|failed" "$logs/e2e.log" | head; exit 1; }
  echo "e2e: $(grep -E 'passed' "$logs/e2e.log" | tail -1)"
fi
echo GATE OK
