#!/bin/bash
# 彩虹棱镜 Prism · macOS 启动脚本：双击运行（第一次如被拦截，右键 → 打开）
cd "$(dirname "$0")" || exit 1
for PY in python3 /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3; do
  if command -v "$PY" >/dev/null 2>&1 && "$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' >/dev/null 2>&1; then
    exec "$PY" server.py "$@"
  fi
done
echo ""
echo "没有找到 Python 3.8 或更新的版本。"
echo "请先安装 Python：https://www.python.org/downloads/macos/"
echo "（或在终端运行 xcode-select --install 安装苹果自带的命令行工具）"
echo ""
read -n 1 -s -r -p "按任意键关闭…"
