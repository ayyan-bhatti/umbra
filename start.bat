@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
start "" /min cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:4101"
call npm start
pause
