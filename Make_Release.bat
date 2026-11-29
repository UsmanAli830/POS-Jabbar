@echo off
title POS Jabbar - Make Client Release
cd /d "%~dp0"
echo ====================================================================
echo   Building a FRESH client release (empty database, Super Admin only)
echo ====================================================================
node "%~dp0backend\scripts\make-release.js" %*
if errorlevel 1 (
    echo.
    echo  [FAILED] Release was not created. See the messages above.
    pause
    exit /b 1
)
echo.
pause
