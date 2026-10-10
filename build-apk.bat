@echo off
title Swachham - build APK
cd /d "%~dp0mobile"
echo Building the Swachham APK (remote profile, Railway server)...
echo.
call npx eas-cli@latest whoami 1>NUL 2>NUL || call npx eas-cli@latest login
call npx eas-cli@latest build -p android --profile remote
echo.
echo When the build finishes, open the link above on your phone to install the APK.
pause
