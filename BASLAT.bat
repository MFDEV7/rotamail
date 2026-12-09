@echo off
title RotaMail - B2B E-posta Otomasyonu
cd /d "%~dp0"
echo RotaMail baslatiliyor... (http://localhost:3847)
start "" "http://localhost:3847"
node server/index.mjs
pause
