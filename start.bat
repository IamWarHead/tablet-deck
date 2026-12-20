@echo off
title Tablet Deck X
cd /d "%~dp0"
node server.js %*
pause
