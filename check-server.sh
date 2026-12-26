#!/usr/bin/env bash
# 检查服务端是否已启用 v12 网络视频主机代理
# 用法: bash check-server.sh [http://127.0.0.1:20311]
set -euo pipefail
URL="${1:-http://127.0.0.1:20311}"
URL="${URL%/}"
JSON="$(curl -sS -m 6 "$URL/api/public-config" || true)"
if [ -z "$JSON" ]; then
  echo "✗ 无法访问 $URL/api/public-config（服务未启动或地址不对）"
  exit 1
fi
node -e '
const raw = process.argv[1];
let cfg; try { cfg = JSON.parse(raw); } catch (_) { console.log("✗ 返回的不是有效 JSON"); process.exit(1); }
if (cfg.networkVideoProxy === true) {
  console.log("✓ 服务端已启用网络视频主机代理（" + (cfg.version||"") + "）");
  console.log("  白名单、审批与 /net-media 代理可用。");
  process.exit(0);
}
console.log("✗ 服务端未启用网络视频主机代理（" + (cfg.version||"") + "）");
console.log("  这就是「请求超时 / 管理员看不到申请 / 无法添加白名单」的原因。");
console.log("  需要覆盖 server/index.js 与 server/network-video.js 并重启服务：");
console.log("    bash apply.sh <public目录> <server目录>");
console.log("  手机 APK 开房：把两个 server 文件放进仓库 server/ 后重跑 mobile/build-apk.ps1 并重装 APK。");
console.log("  Windows 完整 EXE：服务端资源已打包，请改用源码 / 独立服务器部署。");
console.log("  重启后再跑一次本脚本确认。");
process.exit(2);
' "$JSON"
