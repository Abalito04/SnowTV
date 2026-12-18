@echo off
title SnowTV - Preparar peliculas MKV para Google Drive
cd /d "%~dp0"
echo ====================================================================
echo   SnowTV - Conversor rapido MKV a MP4 (AAC + Subtitulos VTT)
echo   Copia el video sin perder calidad y deja todo listo para Drive!
echo ====================================================================
echo.
node scripts/prepare-for-drive.mjs "E:\\" "E:\\SnowTV_ParaDrive"
pause
