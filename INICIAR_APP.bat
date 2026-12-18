@echo off
title SnowTV - Servidor para PC, Celular y Smart TV
cd /d "%~dp0"
echo ========================================================
echo   Compilando cambios visuales e iniciando SnowTV...
echo ========================================================
call npm run build
start "" http://localhost:3001
node server/index.js
pause
