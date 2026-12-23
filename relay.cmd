@echo off
title Relay
cd /d "%~dp0"
where node >nul 2>nul || (echo Node est introuvable. Installe-le depuis https://nodejs.org & pause & exit /b 1)
node src\main.ts
if errorlevel 1 pause
