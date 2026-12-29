@echo off
set "DEST=%LOCALAPPDATA%\MailPeek"
robocopy "%~dp0extension" "%DEST%" /E >nul
if errorlevel 8 (echo Copy failed. Extract the ZIP first, then run again. & pause & exit /b 1)
echo|set /p="%DEST%"| clip
start "" chrome
echo.
echo MailPeek was copied to %DEST%
echo That path (%DEST%) is now on your clipboard. In Chrome:
echo   1. Type chrome://extensions in the address bar
echo   2. Turn on Developer mode (top right)
echo   3. Click "Load unpacked", paste the path : %DEST%, press Enter
echo Already installed? Just click the reload arrow on MailPeek.
pause
