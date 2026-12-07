#!/usr/bin/env bash
# Architecture boundary check for learn-mcp-step-17.
#
# Limitations (what static grep checks CANNOT catch):
# - Dynamic imports (e.g. await import("p" + "g")) or indirect re-exports.
# - Runtime SQL logic inside forTenant() that forgets defense-in-depth WHERE clauses.
# - Missing runtime D1 membership re-checks in new async handlers.
# - Semantic drift in tool descriptions (caught by evals, not grep).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

# Fail if required directories or core files are missing
for required_dir in "src" "widgets" "test"; do
  if [[ ! -d "$required_dir" ]]; then
    echo "ARCHITECTURE CHECK FAILED: Missing required directory '$required_dir'" >&2
    exit 1
  fi
done

for required_file in "src/db.ts" "src/tenant.ts" "src/index.ts" "ARCHITECTURE.md"; do
  if [[ ! -f "$required_file" ]]; then
    echo "ARCHITECTURE CHECK FAILED: Missing required file '$required_file'" >&2
    exit 1
  fi
done

FAILURES=0

report_violation() {
  local rule="$1"
  local msg="$2"
  local matches="$3"
  echo "VIOLATION [$rule]: $msg" >&2
  echo "$matches" >&2
  echo "" >&2
  FAILURES=$((FAILURES + 1))
}

# Run grep safely: return matches on 0, empty on 1 (no matches), exit on >1 (error)
run_grep() {
  local out
  local status=0
  out=$(grep -rnE "$@" 2>&1) || status=$?
  if [[ $status -gt 1 ]]; then
    echo "ARCHITECTURE CHECK FAILED: grep error ($status): $out" >&2
    exit 1
  fi
  printf "%s" "$out"
}

# RULE-DB-01a: Only src/db.ts may import pg at runtime (type-only imports excluded)
PG_IMPORTS=$(run_grep 'from ["'\'']pg["'\'']|require\(["'\'']pg["'\'']\)' src | grep -v '^src/db\.ts:' | grep -v 'import type ' || true)
if [[ -n "$PG_IMPORTS" ]]; then
  report_violation "RULE-DB-01" "Direct 'pg' import found outside src/db.ts" "$PG_IMPORTS"
fi

# RULE-DB-01b: Only src/db.ts may call set_config or BEGIN ISOLATION LEVEL
TX_CALLS=$(run_grep 'set_config\(|BEGIN ISOLATION LEVEL' src | grep -v '^src/db\.ts:' || true)
if [[ -n "$TX_CALLS" ]]; then
  report_violation "RULE-DB-01" "Transaction or set_config() found outside src/db.ts" "$TX_CALLS"
fi

# RULE-TENANT-02: Raw org: prefix strings only allowed in src/tenant.ts and src/user-state.ts
RAW_ORG_KEYS=$(run_grep '`org:\$\{|["'\'']org:' src | grep -vE '^src/(tenant|user-state)\.ts:' || true)
if [[ -n "$RAW_ORG_KEYS" ]]; then
  report_violation "RULE-TENANT-02" "Raw 'org:' key/DO prefix built outside src/tenant.ts" "$RAW_ORG_KEYS"
fi

# RULE-SCHEMA-03: Tool inputSchemas must never accept org_id, orgId, user_id, or userId
# Inspect lines in src/index.ts defining zod fields in inputSchema
BAD_SCHEMA_FIELDS=$(run_grep '^\s*(org_id|orgId|user_id|userId)\s*:\s*z\.' src/index.ts || true)
if [[ -n "$BAD_SCHEMA_FIELDS" ]]; then
  report_violation "RULE-SCHEMA-03" "Tool inputSchema contains forbidden tenant/user identity field" "$BAD_SCHEMA_FIELDS"
fi

# RULE-WIDGET-04: Widgets must never import pg or server src/ modules
WIDGET_BAD_IMPORTS=$(run_grep 'from ["'\''](pg|\.\./src/)' widgets || true)
if [[ -n "$WIDGET_BAD_IMPORTS" ]]; then
  report_violation "RULE-WIDGET-04" "Widget imports server module or database driver" "$WIDGET_BAD_IMPORTS"
fi

if [[ $FAILURES -gt 0 ]]; then
  echo "Architecture check FAILED with $FAILURES rule violation(s)." >&2
  exit 1
fi

echo "Architecture check PASSED: all boundaries intact (RULE-DB-01, RULE-TENANT-02, RULE-SCHEMA-03, RULE-WIDGET-04)."
