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

rem Clean the Rust build cache when it grows past this limit (in MB).
set "CACHE_LIMIT_MB=20000"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$t = 'src-tauri\target'; if (Test-Path $t) { $mb = [math]::Round(((Get-ChildItem $t -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB); if ($mb -ge %CACHE_LIMIT_MB%) { Write-Host ('Build cache is ' + $mb + ' MB (limit %CACHE_LIMIT_MB% MB) - cleaning before launch...'); cargo clean --manifest-path 'src-tauri\Cargo.toml'; if ($LASTEXITCODE -ne 0) { Write-Host 'Warning: cache cleanup failed (files in use?) - continuing.' } } else { Write-Host ('Build cache is ' + $mb + ' MB - keeping it (limit %CACHE_LIMIT_MB% MB).') } }"

echo Starting Watchflow...
call npm run tauri dev
if errorlevel 1 (
    echo.
    echo Watchflow exited with an error.
    pause
)
