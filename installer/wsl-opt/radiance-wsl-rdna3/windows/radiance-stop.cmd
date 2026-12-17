@echo off
chcp 65001 >nul
title Radiance / WSL2 - stop
powershell -NoProfile -ExecutionPolicy Bypass -File "%USERPROFILE%\Radiance\radiance-stop.ps1"
