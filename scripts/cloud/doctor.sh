#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
source scripts/cloud/env.sh

required=(git gh node npm python3 curl jq rg sqlite3 shellcheck actionlint gitleaks)
result=0
for tool in "${required[@]}"; do
  if ! command -v "$tool" >/dev/null; then
    printf 'Blocked    %s\n' "$tool"
    result=1
    continue
  fi
  version="$("$tool" --version)"
  printf 'Installed  %-12s %s\n' "$tool" "${version%%$'\n'*}"
done
if [[ -x "$ZHIKE_TEST_DOTNET" ]]; then
  printf 'Installed  .NET         %s\n' "$("$ZHIKE_TEST_DOTNET" --version)"
else
  printf '%s\n' 'Blocked    .NET 10 test runtime'
  result=1
fi

browser="${ZHIKE_TEST_CHROMIUM:-$(command -v chromium || command -v google-chrome || true)}"
if [[ -x "$browser" ]]; then
  printf 'Installed  Chromium     %s\n' "$("$browser" --version)"
else
  printf '%s\n' 'Blocked    Chromium'
  result=1
fi
if playwright="$(node -p 'try { require("playwright/package.json").version } catch { require("./.tools/browser/node_modules/playwright/package.json").version }' 2>/dev/null)"; then
  printf 'Installed  Playwright   %s\n' "$playwright"
else
  printf '%s\n' 'Blocked    Playwright'
  result=1
fi
if [[ "${1:-}" == --github ]]; then
  if gh api --silent repos/vincent12233/zhike-4.2-ws-workbench/actions/workflows; then
    printf '%s\n' 'Connected  GitHub Actions read'
  else
    printf '%s\n' 'Blocked    GitHub Actions read'
    result=1
  fi
fi
exit "$result"
