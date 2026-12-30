@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "CPY=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if exist "%CPY%" (
  "%CPY%" -B -u app\build.py --open
) else (
  where py.exe >nul 2>nul
  if errorlevel 1 (
    python.exe -B -u app\build.py --open
  ) else (
    py.exe -3 -B -u app\build.py --open
  )
)
if errorlevel 1 (
  echo 更新失败。请检查网络连接，原有网页仍可使用。
  pause
  exit /b 1
)
endlocal
