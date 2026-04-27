const contentDiv = document.getElementById('app-content');
const homeBtn = document.getElementById('home-btn');
const aboutBtn = document.getElementById('about-btn');
const API_BASE = `${window.location.protocol}//${window.location.hostname}:3001`;
const VAPID_PUBLIC_KEY = 'BJiRKqcNaCn4vWo91KIX1k_Gxwrwr498DJ56tToDhoNlUXS6x-gC7X5yMkoHbL_2pkTX40ccYsm310LAu02gI2s';
const isSocketAvailable = typeof io === 'function';
const socket = isSocketAvailable
    ? io(API_BASE, { transports: ['polling', 'websocket'] })
    : {
        connected: false,
        on: () => {},
        emit: () => {}
    };
const LOCAL_SNOOZE_MINUTES = 5;
const firedReminderIds = new Set();

socket.on('connect_error', (err) => {
    console.warn('Socket connect error, fallback to HTTP is enabled:', err.message);
});

if (!isSocketAvailable) {
    console.warn('Socket.IO client is unavailable, app continues in offline mode.');
}

function getNotesFromStorage() {
    return JSON.parse(localStorage.getItem('notes') || '[]');
}

function saveNotesToStorage(notes) {
    localStorage.setItem('notes', JSON.stringify(notes));
}

function isSameId(leftId, rightId) {
    return String(leftId) === String(rightId);
}

function decodeId(rawId) {
    try {
        return decodeURIComponent(String(rawId));
    } catch {
        return String(rawId);
    }
}

function updateReminderInStorage(reminderId, newReminderTime) {
    const notes = getNotesFromStorage();
    const updatedNotes = notes.map((note) => {
        if (!isSameId(note.id, reminderId)) return note;
        return {
            ...note,
            reminder: newReminderTime
        };
    });
    saveNotesToStorage(updatedNotes);
}

function removeReminderFromStorage(reminderId) {
    const notes = getNotesFromStorage();
    const updatedNotes = notes.map((note) => {
        if (!isSameId(note.id, reminderId)) return note;
        return {
            ...note,
            reminder: null
        };
    });
    saveNotesToStorage(updatedNotes);
}

function formatCountdownText(reminderTime) {
    const diff = reminderTime - Date.now();
    if (diff <= 0) return 'Время вышло!';

    const totalSeconds = Math.floor(diff / 1000);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return `Осталось: ${h}ч ${m}м ${s}с`;
}

async function showLocalReminderNotification(reminderId, text) {
    if (Notification.permission !== 'granted') return;

    const title = '!!! Напоминание';
    const options = {
        body: text,
        icon: '/icons/android-chrome-192x192.png',
        badge: '/icons/android-chrome-192x192.png',
        requireInteraction: true,
        data: { reminderId },
        tag: `reminder-${String(reminderId)}`,
        renotify: false,
        actions: [{ action: 'snooze', title: `Отложить на ${LOCAL_SNOOZE_MINUTES} минут` }]
    };

    try {
        if ('serviceWorker' in navigator) {
            const registration = await navigator.serviceWorker.ready;
            await registration.showNotification(title, options);
        } else {
            new Notification(title, options);
        }
    } catch (err) {
        console.error('Не удалось показать локальное уведомление:', err);
    }
}

function setActiveButton(activeId) {
    [homeBtn, aboutBtn].forEach(btn => btn.classList.remove('active'));
    document.getElementById(activeId).classList.add('active');
}

function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

async function syncSubscriptionWithServer(subscription) {
    const response = await fetch(`${API_BASE}/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription)
    });

    if (!response.ok) {
        throw new Error(`Subscribe API failed: ${response.status}`);
    }
}

async function subscribeToPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
    try {
        const registration = await navigator.serviceWorker.ready;
        let subscription = await registration.pushManager.getSubscription();

        if (!subscription) {
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
            });
        }

        await syncSubscriptionWithServer(subscription);
        console.log('Подписка на push отправлена');
        return true;
    } catch (err) {
        console.error('Ошибка подписки на push:', err);
        return false;
    }
}

async function unsubscribeFromPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
        await fetch(`${API_BASE}/unsubscribe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: subscription.endpoint })
        });
        await subscription.unsubscribe();
        console.log('Отписка выполнена');
    }
}

async function loadContent(page) {
    try {
        const response = await fetch(`./content/${page}.html`);
        const html = await response.text();
        contentDiv.innerHTML = html;

        // Если загружена главная страница, инициализируем функционал заметок
        if (page === 'home') {
            initNotes();
        }
    } catch (err) {
        contentDiv.innerHTML = `<p class="is-center text-error">Ошибка загрузки страницы.</p>`;
        console.error(err);
    }
}

homeBtn.addEventListener('click', () => {
    setActiveButton('home-btn');
    loadContent('home');
});

aboutBtn.addEventListener('click', () => {
    setActiveButton('about-btn');
    loadContent('about');
});

// Загружаем главную страницу при старте
loadContent('home');

// Функционал заметок (localStorage)
function initNotes() {
    const reminderForm = document.getElementById('reminder-form');
    const reminderText = document.getElementById('reminder-text');
    const reminderTime = document.getElementById('reminder-time');
    const list = document.getElementById('notes-list');

    function loadNotes() {
        const notes = getNotesFromStorage();
        list.innerHTML = notes.map(note => {
            const encodedId = encodeURIComponent(String(note.id));
            let reminderInfo = '';
            if (note.reminder) {
                const date = new Date(note.reminder);
                const encodedText = encodeURIComponent(note.text);
                reminderInfo = `<span class="note-reminder">Напоминание: ${date.toLocaleString()}</span>
                                <span class="timer-display" data-id="${encodedId}" data-text="${encodedText}" data-time="${note.reminder}" style="font-weight: bold; color: var(--secondary); display: block; margin-top: 0.2rem;"></span>
                                <button class="btn btn-danger" style="padding: 0.35rem 0.5rem; font-size: 0.75rem; margin-top: 0.4rem; margin-left: 0.35rem;" onclick="deleteReminder('${encodedId}')">Удалить напоминание</button>`;
            }
            return `<li class="note-item" style="display: flex; justify-content: space-between; align-items: center;">
                        <div style="flex-grow: 1;">
                            ${note.text}${reminderInfo}
                        </div>
                        <button class="btn btn-danger" style="padding: 0.4rem 0.6rem; font-size: 0.8rem; margin-left: 10px;" onclick="deleteNote('${encodedId}')">Удалить</button>
                     </li>`;
        }).join('');
        updateTimers();
    }
    window.refreshNotes = loadNotes;

    function updateTimers() {
        const timers = document.querySelectorAll('.timer-display');
        timers.forEach(timer => {
            const reminderTime = parseInt(timer.getAttribute('data-time'), 10);
            const reminderId = decodeId(timer.getAttribute('data-id') || '');
            const text = decodeURIComponent(timer.getAttribute('data-text') || '');
            const now = Date.now();
            const diff = reminderTime - now;

            if (diff <= 0) {
                timer.textContent = 'Время вышло!';
                timer.style.color = 'var(--danger)';
                if (!firedReminderIds.has(reminderId)) {
                    firedReminderIds.add(reminderId);
                    // Онлайн-сценарий обслуживает push от сервера.
                    // Локальное уведомление показываем только офлайн, чтобы не было дублей.
                    if (!navigator.onLine) {
                        showLocalReminderNotification(reminderId, text);
                    }
                }
            } else {
                timer.textContent = formatCountdownText(reminderTime);
                timer.style.color = 'var(--secondary)';
            }
        });
    }

    // Запускаем периодическое обновление таймеров
    if (window.timersInterval) clearInterval(window.timersInterval);
    window.timersInterval = setInterval(updateTimers, 1000);

    window.deleteNote = function(id) {
        const decodedId = decodeId(id);
        const notes = getNotesFromStorage();
        const updatedNotes = notes.filter(note => !isSameId(note.id, decodedId));
        saveNotesToStorage(updatedNotes);
        firedReminderIds.delete(decodedId);
        loadNotes();
    };

    window.deleteReminder = function(id) {
        const decodedId = decodeId(id);
        removeReminderFromStorage(decodedId);
        firedReminderIds.delete(decodedId);
        loadNotes();
    };

    async function notifyReminderServer(newNote) {
        if (socket.connected) {
            socket.emit('newReminder', {
                id: newNote.id,
                text: newNote.text,
                reminderTime: newNote.reminder
            });
            return;
        }

        try {
            await fetch(`${API_BASE}/reminders`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: newNote.id,
                    text: newNote.text,
                    reminderTime: newNote.reminder
                })
            });
        } catch (err) {
            console.error('HTTP fallback failed:', err);
        }
    }

    function addNote(text, reminderTimestamp = null) {
        const notes = getNotesFromStorage();
        const newNote = { id: Date.now(), text, reminder: reminderTimestamp };
        notes.push(newNote);
        saveNotesToStorage(notes);
        loadNotes();

        // После 410 сервер может очистить endpoint: перед отправкой заметки
        // заново синхронизируем текущую подписку, если разрешение уже выдано.
        if (Notification.permission === 'granted') {
            subscribeToPush().catch(() => {});
        }
        notifyReminderServer(newNote);
    }

    // Обработка заметки с напоминанием
    reminderForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = reminderText.value.trim();
        const datetime = reminderTime.value;
        if (text && datetime) {
            const timestamp = new Date(datetime).getTime();
            if (timestamp > Date.now()) {
                addNote(text, timestamp);
                reminderText.value = '';
                reminderTime.value = '';
            } else {
                alert('Дата напоминания должна быть в будущем');
            }
        }
    });

    loadNotes();
}

socket.on('reminderSnoozed', ({ reminderId, reminderTime }) => {
    if (!reminderId || !reminderTime) return;
    updateReminderInStorage(reminderId, reminderTime);
    firedReminderIds.delete(reminderId);
    if (typeof window.refreshNotes === 'function') {
        window.refreshNotes();
    }
});

// Регистрация Service Worker
if ('serviceWorker' in navigator) {
    window.addEventListener('load', async () => {
        try {
            const reg = await navigator.serviceWorker.register('/sw.js?v=13');
            console.log('SW registered');
            navigator.serviceWorker.addEventListener('message', (event) => {
                if (!event.data || event.data.type !== 'LOCAL_SNOOZE') return;
                const { reminderId, reminderTime } = event.data;
                if (!reminderId || !reminderTime) return;
                updateReminderInStorage(reminderId, reminderTime);
                firedReminderIds.delete(reminderId);
                if (typeof window.refreshNotes === 'function') {
                    window.refreshNotes();
                }
            });

            const enableBtn = document.getElementById('enable-push');
            const disableBtn = document.getElementById('disable-push');

            const setPushButtons = (isSubscribed) => {
                enableBtn.style.display = isSubscribed ? 'none' : 'inline-block';
                disableBtn.style.display = isSubscribed ? 'inline-block' : 'none';
            };

            if (enableBtn && disableBtn) {
                let subscription = await reg.pushManager.getSubscription();

                if (subscription) {
                    try {
                        const currentKeyArray = new Uint8Array(subscription.options.applicationServerKey);
                        const newKeyArray = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);

                        let keysMatch = currentKeyArray.length === newKeyArray.length;
                        if (keysMatch) {
                            for (let i = 0; i < currentKeyArray.length; i++) {
                                if (currentKeyArray[i] !== newKeyArray[i]) {
                                    keysMatch = false;
                                    break;
                                }
                            }
                        }
                        
                        // Если ключи не совпадают, пересоздаем подписку
                        if (!keysMatch) {
                            const oldEndpoint = subscription.endpoint;
                            await fetch(`${API_BASE}/unsubscribe`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ endpoint: oldEndpoint })
                            }).catch(() => {});

                            await subscription.unsubscribe();
                            subscription = await reg.pushManager.subscribe({
                                userVisibleOnly: true,
                                applicationServerKey: newKeyArray
                            });
                        }
                    } catch (e) {
                        console.error('Ошибка обновления подписки:', e);
                    }

                    await syncSubscriptionWithServer(subscription).catch(console.error);
                } else if (Notification.permission === 'granted') {
                    // Разрешение уже есть, но подписки нет: восстанавливаем автоматически.
                    const ok = await subscribeToPush();
                    if (ok) {
                        subscription = await reg.pushManager.getSubscription();
                    }
                }

                setPushButtons(Boolean(subscription));

                enableBtn.addEventListener('click', async () => {
                    if (Notification.permission === 'denied') {
                        alert('Уведомления запрещены. Разрешите их в настройках браузера.');
                        return;
                    }
                    if (Notification.permission === 'default') {
                        const permission = await Notification.requestPermission();
                        if (permission !== 'granted') {
                            alert('Необходимо разрешить уведомления.');
                            return;
                        }
                    }
                    const ok = await subscribeToPush();
                    setPushButtons(ok);
                });

                disableBtn.addEventListener('click', async () => {
                    await unsubscribeFromPush();
                    setPushButtons(false);
                });
            }
        } catch (err) {
            console.log('SW registration failed:', err);
        }
    });
}