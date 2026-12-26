#!/usr/bin/env bash
# SyncWatch 前端完全重做 · 应用脚本
# 用法: bash apply.sh /path/to/syncwatch/public [ /path/to/syncwatch/server ]
set -euo pipefail
TARGET="${1:?请传入目标 public 目录，例如 bash apply.sh /opt/syncwatch/public}"
SERVER="${2:-}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="$ROOT/public"
[ -f "$TARGET/index.html" ] || { echo "目标不是 public 目录: $TARGET"; exit 1; }
for f in index.html css/main.css js/main.js; do
  mkdir -p "$(dirname "$TARGET/$f")"
  [ -f "$TARGET/$f" ] && cp -f "$TARGET/$f" "$TARGET/$f.bak" || true
  cp -f "$SRC/$f" "$TARGET/$f"
  echo "已写入 $TARGET/$f"
done
if [ -n "$SERVER" ]; then
  [ -f "$SERVER/index.js" ] || { echo "目标不是 server 目录: $SERVER"; exit 1; }
  for f in index.js network-video.js; do
    [ -f "$SERVER/$f" ] && cp -f "$SERVER/$f" "$SERVER/$f.bak" || true
    cp -f "$ROOT/server/$f" "$SERVER/$f"
    echo "已写入 $SERVER/$f"
  done
else
  echo "提示：v12 网络视频代理还需要服务端文件 server/index.js 与 server/network-video.js。"
  echo "      bash apply.sh \"$TARGET\" /path/to/syncwatch/server 可一并写入。"
fi
echo "完成。重启服务（或 docker compose restart）后生效。"
echo "自检：bash \"$ROOT/check-server.sh\" http://127.0.0.1:20311"
echo "旧前端文件（js/app.js、js/ui.js、css/app.css 及其余 js/css）不再被加载，可保留作回退或删除。"
echo "Android APK 开服重打包：把这 3 个文件放进仓库 public/ 后重跑 mobile/build-apk.ps1；"
echo "旧 js/*.js（除 socket.io 客户端由服务端提供外）与 css/*.css 不再打进 assets/syncwatch/public/。"
