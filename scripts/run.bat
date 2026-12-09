@echo off
rem Run the website locally: PHP's server in its own cmd window, the site in
rem Firefox. Close the server window to stop it.
rem   scripts\run.bat         port 3000
rem   scripts\run.bat 8080    another port
cd /d "%~dp0.."
set "PORT=%~1"
if "%PORT%"=="" set "PORT=3000"
set "URL=http://localhost:%PORT%/"
start "WarMind server - %URL%" cmd /k php -S localhost:%PORT% php/dev-router.php
ping -n 2 127.0.0.1 >nul
start "" firefox "%URL%"
