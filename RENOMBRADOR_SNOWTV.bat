@echo off
title SnowTV - Limpiador Masivo de Nombres (Google Drive y PC)
cd /d "%~dp0"
echo ====================================================================
echo   SnowTV - Abriendo Limpiador Masivo de Nombres (Google Drive y PC)
echo   Borra [BD][Trigo], [1080p] y etiquetas molestas en segundos!
echo ====================================================================
echo.
node scripts/renamer-gui.mjs
