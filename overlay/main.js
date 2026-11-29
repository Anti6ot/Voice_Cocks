const { app, BrowserWindow, screen, ipcMain } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');

let settingsWindow;
let mainWindow;
let backendProcess = null;
let backendLogStream = null;
let isQuitting = false;
let backendRestarts = 0;
let backendStartedAt = 0;

const BACKEND_LOG = () => path.join(app.getPath('appData'), 'VoiceSpell', 'backend.log');
const MAX_BACKEND_RESTARTS = 3;
const BACKEND_RESTART_DELAY_MS = 2000;
const BACKEND_STABLE_MS = 60000; // если бэкенд прожил минуту — счётчик сбоев сбрасываем

function writeLog(line) {
    try { fs.appendFileSync(BACKEND_LOG(), line + '\n'); } catch (e) {}
}

// В собранном приложении бэкенд (Python) встроен рядом с приложением.
function startBackend() {
    if (!app.isPackaged) return; // в dev-режиме бэкенд запускается отдельно (start_electron.bat)
    if (isQuitting) return;

    const backendPath = path.join(process.resourcesPath, 'backend', 'voicespell-backend.exe');
    const logDir = path.join(app.getPath('appData'), 'VoiceSpell');

    try { fs.mkdirSync(logDir, { recursive: true }); } catch (e) {}

    writeLog('[main] Starting backend: ' + backendPath);

    if (!fs.existsSync(backendPath)) {
        writeLog('[main] ERROR: backend.exe не найден по пути ' + backendPath);
        return;
    }

    try {
        if (!backendLogStream) {
            backendLogStream = fs.createWriteStream(BACKEND_LOG(), { flags: 'a' });
            backendLogStream.on('error', () => { backendLogStream = null; });
        }
        backendProcess = spawn(backendPath, [], {
            cwd: path.dirname(backendPath),
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        backendStartedAt = Date.now();
        // { end: false } — иначе pipe() закроет лог-файл при первом же
        // завершении бэкенда, и после автоперезапуска писать будет некуда.
        backendProcess.stdout.pipe(backendLogStream, { end: false });
        backendProcess.stderr.pipe(backendLogStream, { end: false });
        backendProcess.on('error', (err) => writeLog('[main] spawn error: ' + err.message));
        backendProcess.on('exit', (code, signal) => {
            writeLog('[main] backend exited: code=' + code + ' signal=' + signal);
            backendProcess = null;

            if (isQuitting) return;

            // Перезапускаем упавший бэкенд, но не бесконечно — иначе
            // пользователь видит вечное «Переподключение...» без объяснений.
            const livedMs = Date.now() - backendStartedAt;
            if (livedMs >= BACKEND_STABLE_MS) backendRestarts = 0;

            if (backendRestarts >= MAX_BACKEND_RESTARTS) {
                writeLog('[main] backend падает слишком часто — автоперезапуск остановлен');
                return;
            }

            backendRestarts++;
            writeLog('[main] перезапуск бэкенда ' + backendRestarts + '/' + MAX_BACKEND_RESTARTS);
            setTimeout(startBackend, BACKEND_RESTART_DELAY_MS);
        });
    } catch (e) {
        writeLog('[main] startBackend error: ' + e.message);
    }
}

function stopBackend() {
    if (backendProcess) {
        try { backendProcess.kill(); } catch (e) {}
        backendProcess = null;
    }
    if (backendLogStream) {
        try { backendLogStream.end(); } catch (e) {}
        backendLogStream = null;
    }
}

function createSettingsWindow() {
    settingsWindow = new BrowserWindow({
        width: 500,
        height: 450,
        frame: true,
        resizable: false,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, 'preload.js')
        },
    });

    settingsWindow.loadFile('settings.html');

    settingsWindow.on('closed', () => {
        settingsWindow = null;
    });
}

function createMainWindow() {
    if (mainWindow) {
        mainWindow.focus();
        return;
    }

    const primaryDisplay = screen.getPrimaryDisplay();
    const { width, height } = primaryDisplay.workAreaSize;

    const winWidth = 900;
    const winHeight = 250;

    mainWindow = new BrowserWindow({
        width: winWidth,
        height: winHeight,
        x: Math.floor((width - winWidth) / 2),
        y: height - winHeight - 60,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: true,          // Разрешаем изменение размера
        hasShadow: false,
        minimizable: false,
        maximizable: false,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, 'preload.js')
        },
    });

    mainWindow.loadFile('index.html');
    
    // Окно не блокирует клики в игре, но принимает события при наведении
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
    mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

// IPC обработчики
ipcMain.on('open-settings', () => {
    if (!settingsWindow) {
        createSettingsWindow();
    } else {
        settingsWindow.focus();
    }
});

ipcMain.on('start-with-settings', (event, settings) => {
    console.log('[main] Запуск с настройками:', settings);
    
    if (settingsWindow) {
        settingsWindow.close();
        settingsWindow = null;
    }

    createMainWindow();
});

ipcMain.on('close-settings', () => {
    if (settingsWindow) {
        settingsWindow.close();
    }
});

// Полное закрытие приложения (используется при отключении бэкенда)
ipcMain.on('quit-app', () => {
    app.quit();
});

// Переключение режима кликов
ipcMain.on('set-ignore-mouse-events', (event, ignore, options) => {
    if (mainWindow) {
        mainWindow.setIgnoreMouseEvents(ignore, options);
    }
});

// Изменение размера окна из renderer
ipcMain.on('resize-window', (event, { width, height }) => {
    if (mainWindow) {
        mainWindow.setSize(Math.round(width), Math.round(height));
    }
});

// Получение позиции окна
ipcMain.handle('get-window-position', () => {
    if (mainWindow) {
        const pos = mainWindow.getPosition();
        return { x: pos[0], y: pos[1] };
    }
    return { x: 0, y: 0 };
});

// Установка позиции окна
ipcMain.on('set-window-position', (event, x, y) => {
    if (mainWindow) {
        mainWindow.setPosition(Math.round(x), Math.round(y));
    }
});

// Получение размера окна
ipcMain.handle('get-window-size', () => {
    if (mainWindow) {
        const size = mainWindow.getSize();
        return { width: size[0], height: size[1] };
    }
    return { width: 900, height: 220 };
});

// Установка размера окна
ipcMain.on('set-window-size', (event, width, height) => {
    if (mainWindow) {
        mainWindow.setSize(Math.round(width), Math.round(height));
    }
});

app.whenReady().then(() => {
    startBackend();
    createSettingsWindow();
});

app.on('before-quit', () => {
    isQuitting = true;
    stopBackend();
});

app.on('window-all-closed', () => {
    app.quit();
});