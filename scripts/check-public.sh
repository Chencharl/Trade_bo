#!/usr/bin/env bash
# Scan exactly what Pages will serve, before it is uploaded.
set -euo pipefail
mode=pages
if [[ "${1:-}" == --traces ]]; then mode=traces; shift; fi
target=${1:-dist}
if [[ "$mode" == pages ]]; then test -s "$target/index.html"; else test -d "$target"; fi
private_path=$(find "$target" \( -name '.env*' -o -name '.git' -o -name 'backend' -o -name '*.pem' -o -name '*.key' -o -name '*.p12' -o -name '*.py' -o -name 'TradeBo-SIP-*.json' -o -name 'TradeBo-Tencent-*.json' -o -name 'sip.enabled' \) -print -quit)
if [[ -n "$private_path" ]]; then echo "Private file in public output"; exit 1; fi
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
scanner=${GITLEAKS_BIN:-}
if [[ -z "$scanner" ]]; then
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64) platform=linux_x64; checksum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
    Darwin/arm64) platform=darwin_arm64; checksum=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
    *) echo "Set GITLEAKS_BIN to the path of your installed scanner"; exit 1 ;;
  esac
  curl -fsSL --retry 3 "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_${platform}.tar.gz" -o "$scratch/scanner.tgz"
  echo "$checksum  $scratch/scanner.tgz" | shasum -a 256 -c - >/dev/null
  tar -xzf "$scratch/scanner.tgz" -C "$scratch" gitleaks
  scanner="$scratch/gitleaks"
fi
if [[ "$mode" == pages ]]; then
  "$scanner" git --log-opts="-1 HEAD" --redact=100 --no-banner .
fi
"$scanner" dir --redact=100 --no-banner --max-archive-depth 4 "$target"
