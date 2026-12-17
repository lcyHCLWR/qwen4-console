@echo off
chcp 65001 >nul
title Radiance / WSL2
powershell -NoProfile -ExecutionPolicy Bypass -File "%USERPROFILE%\Radiance\radiance-start.ps1"
