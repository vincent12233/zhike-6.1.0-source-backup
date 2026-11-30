#!/usr/bin/env bash
set -euo pipefail

repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo"
source scripts/cloud/env.sh
tool_dir="$repo/.tools/cloud"
cache="$tool_dir/downloads"
bin="$tool_dir/bin"
sdk=10.0.100
playwright=1.62.1
actionlint_version=1.7.12

if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  printf '%s\n' 'This bootstrap supports Linux x86_64. Use the Windows workflow for the native build.' >&2
  exit 1
fi
for tool in git node npm curl sha256sum sha512sum tar dpkg-deb; do
  command -v "$tool" >/dev/null || { printf 'Missing prerequisite %s\n' "$tool" >&2; exit 1; }
done
node -e 'if (process.versions.node.split(".")[0] !== "24") throw new Error("Node.js 24 is required")'
mkdir -p "$cache" "$bin" "$DOTNET_CLI_HOME" .tools/dotnet10

fetch() {
  local name="$1" url="$2" checksum="$3" algorithm="${4:-sha256sum}"
  if [[ -f "$cache/$name" ]] && printf '%s  %s\n' "$checksum" "$cache/$name" | "$algorithm" --check --status; then
    return
  fi
  local temporary
  temporary="$(mktemp "$cache/$name.XXXXXXXX")"
  if curl --fail --silent --show-error --location --retry 2 --max-time 300 "$url" -o "$temporary" &&
    printf '%s  %s\n' "$checksum" "$temporary" | "$algorithm" --check --status; then
    mv -f -- "$temporary" "$cache/$name"
  else
    rm -f -- "$temporary"
    printf 'Download or checksum verification failed for %s\n' "$name" >&2
    return 1
  fi
}

if [[ ! -x .tools/dotnet10/dotnet.exe ]]; then
  dotnet_path="${ZHIKE_TOOLCHAIN_DOTNET:-$(command -v dotnet || true)}"
  if [[ -z "$dotnet_path" || "$("$dotnet_path" --version)" != "$sdk" ]]; then
    fetch "dotnet-$sdk.tar.gz" "https://builds.dotnet.microsoft.com/dotnet/Sdk/$sdk/dotnet-sdk-$sdk-linux-x64.tar.gz" \
      f78dbac30c9af2230d67ff5c224de3a5dbf63f8a78d1c206594dedb80e6909d2cc8a9d865d5105c72c2fd2aa266fc0c6c77dedac60408cbccf272b116bd11b07 sha512sum
    mkdir -p "$tool_dir/dotnet-$sdk"
    tar -xzf "$cache/dotnet-$sdk.tar.gz" -C "$tool_dir/dotnet-$sdk"
    dotnet_path="$tool_dir/dotnet-$sdk/dotnet"
  fi
  ln -sfn -- "$dotnet_path" .tools/dotnet10/dotnet.exe
fi
[[ "$(.tools/dotnet10/dotnet.exe --version)" == "$sdk" ]] || { printf '%s\n' 'Existing .NET test path uses a different SDK.' >&2; exit 1; }
if [[ ! -e "$bin/dotnet" ]]; then
  ln -s -- ../../dotnet10/dotnet.exe "$bin/dotnet"
fi
if [[ ! -e resources/app/node.exe ]]; then
  ln -s -- "$(command -v node)" resources/app/node.exe
fi
resources/app/node.exe -e 'if (process.versions.node.split(".")[0] !== "24") throw new Error("The local test runtime must use Node.js 24")'

if ! command -v rg >/dev/null; then
  ripgrep_archive=ripgrep-14.1.1-x86_64-unknown-linux-musl
  fetch "$ripgrep_archive.tar.gz" "https://github.com/BurntSushi/ripgrep/releases/download/14.1.1/$ripgrep_archive.tar.gz" \
    4cf9f2741e6c465ffdb7c26f38056a59e2a2544b51f7cc128ef28337eeae4d8e
  tar -xzf "$cache/$ripgrep_archive.tar.gz" -C "$bin" --strip-components=1 "$ripgrep_archive/rg"
fi
installed_actionlint=''
if [[ -x "$bin/actionlint" ]]; then
  installed_actionlint="$("$bin/actionlint" -version 2>/dev/null || true)"
fi
if [[ "${installed_actionlint%%$'\n'*}" != "$actionlint_version" ]]; then
  actionlint_archive="actionlint_${actionlint_version}_linux_amd64.tar.gz"
  fetch "$actionlint_archive" "https://github.com/rhysd/actionlint/releases/download/v$actionlint_version/$actionlint_archive" \
    8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
  tar -xzf "$cache/$actionlint_archive" -C "$bin" actionlint
fi
if [[ ! -x "$bin/gitleaks" ]]; then
  fetch gitleaks-8.24.3.tar.gz https://github.com/gitleaks/gitleaks/releases/download/v8.24.3/gitleaks_8.24.3_linux_x64.tar.gz \
    9991e0b2903da4c8f6122b5c3186448b927a5da4deef1fe45271c3793f4ee29c
  tar -xzf "$cache/gitleaks-8.24.3.tar.gz" -C "$bin" gitleaks
fi
if [[ ! -x "$bin/shellcheck" ]]; then
  fetch shellcheck-0.10.0.tar.xz https://github.com/koalaman/shellcheck/releases/download/v0.10.0/shellcheck-v0.10.0.linux.x86_64.tar.xz \
    6c881ab0698e4e6ea235245f22832860544f17ba386442fe7e9d629f8cbedf87
  tar -xJf "$cache/shellcheck-0.10.0.tar.xz" -C "$bin" --strip-components=1 shellcheck-v0.10.0/shellcheck
fi
if ! command -v sqlite3 >/dev/null; then
  sqlite_pkg=3.46.1-7+deb13u2
  sqlite_pool=https://deb.debian.org/debian/pool/main/s/sqlite3
  fetch sqlite3.deb "$sqlite_pool/sqlite3_${sqlite_pkg}_amd64.deb" \
    877b00bd5ab6a3792fdffebd4aeebe0b8178df3c21f0e06f6a3c5186f7a799d9
  fetch libsqlite3.deb "$sqlite_pool/libsqlite3-0_${sqlite_pkg}_amd64.deb" \
    0a459adaffd901109f7811ab65f58e7a957b4907d05539cf3d1184efdcde0468
  dpkg-deb -x "$cache/sqlite3.deb" "$tool_dir/sqlite"
  dpkg-deb -x "$cache/libsqlite3.deb" "$tool_dir/sqlite"
  cat > "$bin/sqlite3" <<'SQLITE'
#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../sqlite/usr" && pwd)"
export LD_LIBRARY_PATH="$root/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
exec "$root/bin/sqlite3" "$@"
SQLITE
  chmod +x "$bin/sqlite3"
fi

if [[ "$(node -p 'try { require("playwright/package.json").version } catch { "" }')" != "$playwright" &&
      "$(node -p 'try { require("./.tools/browser/node_modules/playwright/package.json").version } catch { "" }')" != "$playwright" ]]; then
  mkdir -p "$repo/.tools/browser"
  npm install --prefix "$repo/.tools/browser" --no-save --no-package-lock --ignore-scripts --no-audit --no-fund "playwright@$playwright"
fi
if [[ -z "${ZHIKE_TEST_CHROMIUM:-}" ]] && ! command -v chromium >/dev/null && ! command -v google-chrome >/dev/null; then
  printf '%s\n' 'Chromium is unavailable. Install it in the Cloud environment or set ZHIKE_TEST_CHROMIUM.' >&2
  exit 1
fi

exec bash scripts/cloud/doctor.sh
