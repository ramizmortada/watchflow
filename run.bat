@echo off
cd /d "%~dp0"

if not exist "node_modules" (
    echo Installing npm dependencies...
    call npm install
    if errorlevel 1 (
        echo Failed to install dependencies.
        pause
        exit /b 1
    )
)

echo Starting FrameVault...
call npm run tauri dev
if errorlevel 1 (
    echo.
    echo FrameVault exited with an error.
    pause
)
