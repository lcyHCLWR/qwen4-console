@echo off
chcp 65001 >nul
title Radiance / WSL2 - IQ3R
powershell -NoProfile -ExecutionPolicy Bypass -File "%USERPROFILE%\Radiance\radiance-start.ps1" -Config "/opt/qwen4-uncensored-iq3r-df2.yaml"