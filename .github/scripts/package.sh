#!/usr/bin/env bash
# 组装可直接部署的 zip：解压后覆盖到上游仓库/部署目录即可。
# 由 ci.yml 的 package job 调用，也可本地执行 `bash .github/scripts/package.sh`。
set -euo pipefail
cd "$(dirname "$0")/../.."

STAMP="$(git rev-parse --short HEAD 2>/dev/null || echo local)"
OUT="$(pwd)/dist/SyncWatch-LAN-${STAMP}.zip"
mkdir -p dist

FILES=(
  README.md LICENSE NOTICE
  public/index.html public/css/main.css public/js/main.js
  server/index.js server/network-video.js
  apply.sh check-server.sh patch-apk.ps1
)

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
for f in "${FILES[@]}"; do
  [ -f "$f" ] || { echo "缺少文件: $f" >&2; exit 1; }
  mkdir -p "$STAGE/$(dirname "$f")"
  cp -f "$f" "$STAGE/$f"
done
chmod +x "$STAGE/apply.sh" "$STAGE/check-server.sh"

rm -f "$OUT"
(cd "$STAGE" && zip -qr "$OUT" .)
echo "已生成: $OUT"
echo "内容:"
(cd "$STAGE" && find . -type f | sort | sed 's|^\./|  |')
echo "SHA256: $(sha256sum "$OUT" | cut -d' ' -f1)"
