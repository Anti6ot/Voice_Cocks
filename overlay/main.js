const { app, BrowserWindow, screen, ipcMain, Tray, Menu, dialog, nativeImage } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');

let settingsWindow;
let mainWindow;
let tray = null;
let backendProcess = null;
let isQuitting = false;
let backendRestarts = 0;
let backendStartedAt = 0;

const BACKEND_LOG = () => path.join(app.getPath('appData'), 'VoiceSpell', 'backend.log');
const MAX_BACKEND_RESTARTS = 3;
const BACKEND_RESTART_DELAY_MS = 2000;
// Если бэкенд прожил дольше — его выход считаем намеренным (закрыли консоль).
const BACKEND_STABLE_MS = 15000;

function writeLog(line) {
    try { fs.appendFileSync(BACKEND_LOG(), line + '\n'); } catch (e) {}
}

// В собранном приложении бэкенд (Python) встроен рядом с приложением.
// Запускаем его с видимой консолью: там печатается лог EN/RU, и по ней
// приложение видно в панели задач. Лог дублируется в %APPDATA%\VoiceSpell\backend.log.
function startBackend() {
    if (!app.isPackaged) return; // в dev-режиме бэкенд запускается отдельно (start_electron.bat)
    if (isQuitting) return;

    const backendPath = path.join(process.resourcesPath, 'backend', 'voicespell-backend.exe');
    const logDir = path.join(app.getPath('appData'), 'VoiceSpell');

    try { fs.mkdirSync(logDir, { recursive: true }); } catch (e) {}

    writeLog('[main] Starting backend: ' + backendPath);

    if (!fs.existsSync(backendPath)) {
        writeLog('[main] ERROR: backend.exe не найден по пути ' + backendPath);
        dialog.showErrorBox('Voice Spell', 'Не найден бэкенд:\n' + backendPath);
        return;
    }

    try {
        backendProcess = spawn(backendPath, [], {
            cwd: path.dirname(backendPath),
            windowsHide: false, // видимое окно консоли «Субтитры и перевод»
            stdio: 'ignore',    // лог бэкенд пишет сам (консоль + backend.log)
        });
        backendStartedAt = Date.now();
        writeLog('[main] backend запущен, pid=' + backendProcess.pid);

        backendProcess.on('error', (err) => {
            writeLog('[main] spawn error: ' + err.message);
            dialog.showErrorBox('Voice Spell', 'Не удалось запустить бэкенд:\n' + err.message);
        });

        backendProcess.on('exit', (code, signal) => {
            writeLog('[main] backend exited: code=' + code + ' signal=' + signal);
            backendProcess = null;

            if (isQuitting) return;

            const livedMs = Date.now() - backendStartedAt;

            // Консоль закрыли (или бэкенд стабильно отработал) — выходим,
            // а не перезапускаем его каждый раз заново.
            if (livedMs >= BACKEND_STABLE_MS) {
                writeLog('[main] backend остановлен — закрываю приложение');
                app.quit();
                return;
            }

            if (backendRestarts >= MAX_BACKEND_RESTARTS) {
                writeLog('[main] backend падает слишком часто — автоперезапуск остановлен');
                dialog.showErrorBox(
                    'Voice Spell',
                    'Бэкенд не запускается.\n\nЛог: ' + BACKEND_LOG()
                );
                app.quit();
                return;
            }

            backendRestarts++;
            writeLog('[main] перезапуск бэкенда ' + backendRestarts + '/' + MAX_BACKEND_RESTARTS);
            setTimeout(startBackend, BACKEND_RESTART_DELAY_MS);
        });
    } catch (e) {
        writeLog('[main] startBackend error: ' + e.message);
        dialog.showErrorBox('Voice Spell', 'Ошибка запуска бэкенда:\n' + e.message);
    }
}

function stopBackend() {
    if (backendProcess) {
        try { backendProcess.kill(); } catch (e) {}
        backendProcess = null;
    }
}

function createSettingsWindow() {
    settingsWindow = new BrowserWindow({
        width: 500,
        height: 450,
        frame: true,
        resizable: false,
        icon: path.join(__dirname, 'tray.png'),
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

function openSettings() {
    if (!settingsWindow) {
        createSettingsWindow();
    } else {
        settingsWindow.show();
        settingsWindow.focus();
    }
}

function toggleOverlay() {
    if (!mainWindow) {
        createMainWindow();
        return;
    }
    if (mainWindow.isVisible()) {
        mainWindow.hide();
    } else {
        mainWindow.show();
    }
}

// Значок в трее: единственный гарантированный способ управлять приложением,
// когда overlay прозрачный и не показывается в панели задач.
function createTray() {
    const iconPath = path.join(__dirname, 'tray.png');
    let icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) {
        writeLog('[main] WARN: не удалось загрузить ' + iconPath);
    }

    tray = new Tray(icon);
    tray.setToolTip('Voice Spell - субтитры и перевод');
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Настройки', click: openSettings },
        { label: 'Показать / скрыть субтитры', click: toggleOverlay },
        { type: 'separator' },
        { label: 'Выход', click: () => app.quit() },
    ]));
    tray.on('double-click', openSettings);
}

// IPC обработчики
ipcMain.on('open-settings', openSettings);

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
    createTray();
    createSettingsWindow();
});

app.on('before-quit', () => {
    isQuitting = true;
    stopBackend();
    if (tray) {
        try { tray.destroy(); } catch (e) {}
        tray = null;
    }
});

app.on('window-all-closed', () => {
    app.quit();
});