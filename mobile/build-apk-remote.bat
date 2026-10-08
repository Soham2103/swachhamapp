@echo off
REM Builds an installable APK on EAS (profile "remote" = live Railway server).
cd /d "%~dp0"
echo Starting EAS Android build (profile: remote)...
call npx --yes eas-cli@latest build --platform android --profile remote --non-interactive --no-wait > "%~dp0build-apk-remote.log" 2>&1
type "%~dp0build-apk-remote.log"
echo.
echo Done. The build link is above (also saved in build-apk-remote.log).
pause
