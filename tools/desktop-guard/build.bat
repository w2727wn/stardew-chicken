@echo off
rem 重新编译「显示桌面」守护进程（需 MinGW-w64 gcc 在 PATH 中）
cd /d "%~dp0"
gcc -O2 -municode -mwindows -o ShowDesktopGuard.exe ShowDesktopGuard.c -luser32 -lshell32 -static
if errorlevel 1 exit /b 1
echo built ShowDesktopGuard.exe
