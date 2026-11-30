#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
source scripts/cloud/env.sh

base="$(git rev-parse --verify --end-of-options "${1:-origin/main}^{commit}")"
mkdir -p work/security
git diff --check "$base" HEAD
shellcheck -x scripts/cloud/*.sh
actionlint
gitleaks git --no-banner --redact=100 --report-format=json \
  --report-path=work/security/gitleaks-branch.json --log-opts="$base..HEAD" --exit-code 8 .
python3 -B tests/s5-update-promotion.test.py
node scripts/cloud/check-migrations.cjs --base "$base"
node --test tests/cloud-migration-gate.test.cjs
node tests/current-docs-consistency.test.cjs
node tests/desktop-startup-contract.test.cjs
node desktop/tests/S5QaIsolationContractTests.cjs
node tests/test-only-phase-diagnostics-contract.test.cjs
node tests/ws-workbench-security.test.cjs
node scripts/stage1/sqlite-fencing-coordinator-failure.test.cjs
node tests/snapshot-before-write-regression.test.cjs
node tests/customer-governance-api.test.cjs
node tests/customer-purge-completeness.test.cjs
node scripts/stage51/native-readiness.test.cjs
dotnet run --project scripts/stage51/NativeReadinessProbe/NativeReadinessProbe.csproj -c Release -- resources/app
dotnet run --project desktop/tests/S5QaUpdaterRuntime/S5QaUpdaterRuntime.csproj -c Release
dotnet run --project desktop/tests/S5GitHubChannelRuntime/S5GitHubChannelRuntime.csproj -c Release
node scripts/run-tests.cjs stage3
node scripts/run-tests.cjs stage4
node scripts/stage51/ai-review-service-ui.test.cjs
node scripts/stage5/ws-workspace-pages.test.cjs
node scripts/run-tests.cjs stage55b
node scripts/run-tests.cjs ws
node --test tests/cloud-browser-workflows.test.cjs tests/customer-lifecycle-browser.test.cjs tests/chat-retention-browser.test.cjs tests/customer-merge-browser.test.cjs desktop/tests/WsGroupDirectoryBrowserTests.cjs desktop/tests/S5GitHubChannelSourceBrowserTests.cjs desktop/tests/WsVisibleIncrementalCaptureBrowserTests.cjs
node scripts/development/evaluate-ai.cjs
