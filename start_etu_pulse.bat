@echo off
chcp 65001 >nul
title LETI Pulse Server
cd /d "%~dp0"
python -u server.py
pause
