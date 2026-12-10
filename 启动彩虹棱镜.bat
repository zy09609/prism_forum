@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 彩虹棱镜 Prism
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >nul 2>nul
if not errorlevel 1 (
  py -3 -X utf8 server.py %*
  goto end
)
python -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >nul 2>nul
if not errorlevel 1 (
  python -X utf8 server.py %*
  goto end
)
echo.
echo 没有找到 Python 3.8 或更新的版本。
echo 请先安装 Python：https://www.python.org/downloads/windows/
echo 安装时记得勾选 "Add python.exe to PATH"，装好后再双击本文件。
echo.
:end
pause
