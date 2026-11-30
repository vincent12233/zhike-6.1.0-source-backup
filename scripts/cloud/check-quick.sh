#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
source scripts/cloud/env.sh

git diff --cached --check
while IFS= read -r -d '' path; do
  case "$path" in
    *.mjs) git show ":$path" | node --input-type=module --check ;;
    *.js|*.cjs) git show ":$path" | node --input-type=commonjs --check ;;
    *.sh) git show ":$path" | bash -n ;;
  esac
done < <(git diff --cached --name-only --diff-filter=ACMR -z)
git diff --cached --no-ext-diff | gitleaks stdin --no-banner --redact=100 --exit-code 8
