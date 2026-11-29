#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"

echo "===================================================="
echo "  Tailog 航拍识别归档 - macOS / Linux 独立启动"
echo "===================================================="

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先前往 https://nodejs.org 安装 Node.js 20 LTS 后再运行本脚本。"
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[步骤 1/4] 首次运行，正在自动安装应用依赖包..."
  npm install --legacy-peer-deps
fi

echo "[步骤 2/4] 正在自动检查环境、生成 .env 与全球民航本地机队库..."
node scripts/auto-setup.mjs "$@"

if [ ! -f "dist/index.html" ]; then
  echo "[步骤 3/4] 首次启动，正在构建前端界面..."
  npm run build
fi

echo "[步骤 4/4] 正在独立启动 Tailog 服务 (http://localhost:3000)..."
(
  for _ in $(seq 1 40); do
    if curl -sf "http://127.0.0.1:3000/api/config" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
  if command -v open >/dev/null 2>&1; then
    open "http://localhost:3000" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://localhost:3000" >/dev/null 2>&1 || true
  fi
) &

NODE_ENV=production npx --no-install tsx server.ts
