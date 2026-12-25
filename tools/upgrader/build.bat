@echo off
rem 重新编译升级器：需要 MinGW-w64（gcc / windres 在 PATH 中）
cd /d "%~dp0"
windres upgrader.rc -o upgrader_res.o || exit /b 1
gcc -O2 -municode -mwindows -o StardewChicken-Upgrader.exe upgrader.c upgrader_res.o -lwinhttp -lbcrypt -lshlwapi -lversion -lcomctl32 -lshell32 -static || exit /b 1
echo Built StardewChicken-Upgrader.exe
