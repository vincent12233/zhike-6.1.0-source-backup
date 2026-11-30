#!/usr/bin/env bash
# Source this file from a fresh developer shell after setup.sh.
zhike_repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH="$zhike_repo/.tools/cloud/bin:$zhike_repo/.tools/dotnet10:$PATH"
export DOTNET_CLI_HOME="${DOTNET_CLI_HOME:-$zhike_repo/.tools/cloud/dotnet-cli}"
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export ZHIKE_TEST_DOTNET="${ZHIKE_TEST_DOTNET:-$zhike_repo/.tools/dotnet10/dotnet.exe}"
if [[ -z "${ZHIKE_TEST_CHROMIUM:-}" ]]; then
  export ZHIKE_TEST_CHROMIUM
  ZHIKE_TEST_CHROMIUM="$(command -v chromium || command -v google-chrome || true)"
fi
unset zhike_repo
