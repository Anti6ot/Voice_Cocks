const deviceSelect = document.getElementById('device-select');
const modelSelect = document.getElementById('model-select');
const cancelBtn = document.getElementById('cancel-btn');
const saveBtn = document.getElementById('save-btn');

const BACKEND_HTTP = 'http://localhost:8766';

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Бэкенд (и его HTTP-сервер :8766) поднимается не мгновенно: в собранном
// приложении он стартует параллельно с окном настроек. Поэтому ждём его
// с повторами, а не показываем «Ошибка загрузки устройств» сразу.
async function fetchWithRetry(path, options, attempts = 20, delayMs = 1000) {
    let lastError = null;
    for (let i = 0; i < attempts; i++) {
        try {
            const response = await fetch(BACKEND_HTTP + path, options);
            if (response.ok) return response;
            lastError = new Error('HTTP ' + response.status);
        } catch (e) {
            lastError = e;
        }
        if (i < attempts - 1) await sleep(delayMs);
    }
    throw lastError || new Error('backend unavailable');
}

// Загрузка списка устройств (с ожиданием запуска бэкенда)
async function loadDevices() {
    saveBtn.disabled = true;
    deviceSelect.innerHTML = '<option value="0">Ожидание бэкенда...</option>';

    try {
        const response = await fetchWithRetry('/devices');
        const devices = await response.json();

        deviceSelect.innerHTML = '';
        if (!devices.length) {
            deviceSelect.innerHTML = '<option value="0">Устройства не найдены</option>';
            return;
        }

        devices.forEach((device, index) => {
            const option = document.createElement('option');
            option.value = index;
            option.textContent = `[${index}] ${device.name}`;
            deviceSelect.appendChild(option);
        });

        await loadSettings();
    } catch (e) {
        deviceSelect.innerHTML = '<option value="0">Бэкенд не запустился</option>';
        console.error('Error loading devices:', e);
        alert(
            'Не удалось подключиться к бэкенду (http://localhost:8766).\n\n' +
            'Проверьте лог: %APPDATA%\\VoiceSpell\\backend.log'
        );
    } finally {
        saveBtn.disabled = false;
    }
}

// Загрузка текущих настроек
async function loadSettings() {
    try {
        const response = await fetchWithRetry('/settings', undefined, 5);
        const settings = await response.json();

        if (settings.device !== undefined) {
            deviceSelect.value = settings.device;
        }
        if (settings.model) {
            modelSelect.value = settings.model;
        }
    } catch (e) {
        console.error('Error loading settings:', e);
    }
}

// Сохранение настроек и запуск
saveBtn.addEventListener('click', async () => {
    const settings = {
        device: parseInt(deviceSelect.value),
        model: modelSelect.value
    };

    saveBtn.disabled = true;
    saveBtn.textContent = 'Применяю...';

    try {
        await fetchWithRetry('/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(settings)
        }, 5);

        // Отправляем сигнал на запуск главного окна
        window.electronAPI.startWithSettings(settings);
    } catch (e) {
        alert('Ошибка сохранения настроек: ' + e.message);
        saveBtn.disabled = false;
        saveBtn.textContent = 'Применить и перезапустить';
    }
});

// Отмена
cancelBtn.addEventListener('click', () => {
    window.electronAPI.closeSettings();
});

// Инициализация
loadDevices();
