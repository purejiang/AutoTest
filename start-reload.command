#!/usr/bin/env bash
# macOS 双击启动（开发模式：后端 .py 改动自动重启 + 前端 5173 热更新；跑批/真机验收请用 start.command）
cd "$(dirname "$0")"
# 等 Vite 起来后自动打开开发地址（5173）；后端仍在 8787，/api 由 Vite 代理
( sleep 3; open "http://127.0.0.1:5173" ) >/dev/null 2>&1 &
exec sh scripts/dev.sh
