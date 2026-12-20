@echo off
title SnowTV - Convertidor Visual Selectivo a MP4
cd /d "%~dp0"
echo ====================================================================
echo   SnowTV - Abriendo Convertidor Visual Selectivo (MKV a MP4 + VTT)
echo   Elegi solo los archivos nuevos que quieras desde la interfaz!
echo ====================================================================
echo.
node scripts/converter-gui.mjs
