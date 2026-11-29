@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"

rem UTF-8 для Python в этой консоли
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"

echo ============================================================
echo    Voice Spell - запуск (overlay + консоль с переводом)
echo ============================================================
echo.

rem ---------- 1. Python 3.12 ----------
set "PY="

where py >nul 2>nul
if errorlevel 1 goto :try_python
py -3.12 -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY=py -3.12"
if defined PY goto :python_ok

:try_python
where python >nul 2>nul
if errorlevel 1 goto :no_python
python -c "import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 12) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=python"
if defined PY goto :python_ok

:no_python
echo [ОШИБКА] Не найден Python 3.12.
echo   Скачай: https://www.python.org/downloads/release/python-3120/
pause
exit /b 1

:python_ok

rem ---------- 2. venv ----------
if exist "venv\Scripts\python.exe" goto :venv_ok

echo [1/3] Создаю venv...
!PY! -m venv venv
if errorlevel 1 (
    echo [ОШИБКА] Не удалось создать venv.
    pause
    exit /b 1
)
goto :venv_done

:venv_ok
echo [1/3] venv уже есть.
:venv_done

rem ---------- 3. Python-зависимости ----------
venv\Scripts\python.exe -c "import faster_whisper, pyaudiowpatch, webrtcvad, ctranslate2, sentencepiece, huggingface_hub, numpy, websockets, requests, tqdm" >nul 2>nul
if not errorlevel 1 goto :deps_ok

echo [2/3] Устанавливаю зависимости Python...
venv\Scripts\python.exe -m pip install --upgrade pip >nul
venv\Scripts\python.exe -m pip install -r requirements.txt
if errorlevel 1 (
    echo [ОШИБКА] Установка зависимостей не удалась.
    pause
    exit /b 1
)
goto :deps_done

:deps_ok
echo [2/3] Зависимости Python уже установлены.
:deps_done

rem ---------- 4. Node.js + Electron ----------
where node >nul 2>nul
if errorlevel 1 (
    echo [ОШИБКА] Node.js не найден. Скачай: https://nodejs.org/
    pause
    exit /b 1
)

if exist "overlay\node_modules\electron\dist\electron.exe" goto :electron_ok

echo [3/3] Устанавливаю Electron...
pushd overlay
if exist "package-lock.json" ( call npm ci ) else ( call npm install )
set "NPM_ERR=!errorlevel!"
popd
if not "!NPM_ERR!"=="0" (
    echo [ОШИБКА] Установка Electron не удалась.
    pause
    exit /b 1
)
goto :electron_done

:electron_ok
echo [3/3] Electron уже установлен.
:electron_done

echo.
echo Запускаю:
echo   - консоль "Субтитры и перевод" (EN/RU)
echo   - окно настроек, затем overlay субтитров
echo.

rem ---------- 5. Бэкенд в отдельном видимом окне ----------
start "Субтитры и перевод" cmd /k "venv\Scripts\python.exe server.py"

rem Даём бэкенду подняться. Overlay сам ждёт сервер до 2 минут.
timeout /t 3 /nobreak >nul

rem ---------- 6. Overlay (Electron напрямую, без окна npx) ----------
start "Voice Spell Overlay" "overlay\node_modules\electron\dist\electron.exe" "overlay"

echo.
echo Готово.
echo Закрой окно "Субтитры и перевод", чтобы остановить приложение.
echo Лог: "%APPDATA%\VoiceSpell\backend.log"
echo.

endlocal
exit /b 0
