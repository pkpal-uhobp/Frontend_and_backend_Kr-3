const CACHE_NAME = 'notes-cache-v13';
const DYNAMIC_CACHE_NAME = 'dynamic-content-v5';
const API_BASE = `${self.location.protocol}//${self.location.hostname}:3001`;
const VAPID_PUBLIC_KEY = 'BJiRKqcNaCn4vWo91KIX1k_Gxwrwr498DJ56tToDhoNlUXS6x-gC7X5yMkoHbL_2pkTX40ccYsm310LAu02gI2s';
const ASSETS = [
    '/',
    '/index.html',
    '/app.js',
    '/manifest.json',
    '/content/home.html',
    '/content/about.html',
    '/icons/favicon.ico',
    '/icons/android-chrome-192x192.png',
    '/icons/android-chrome-512x512.png',
    '/icons/apple-touch-icon.png',
    '/icons/favicon-16x16.png',
    '/icons/favicon-32x32.png',
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys => {
            return Promise.all(
                keys.filter(key => key !== CACHE_NAME && key !== DYNAMIC_CACHE_NAME)
                    .map(key => caches.delete(key))
            );
        }).then(() => self.clients.claim())
    );
});

// Для статики – Cache First, для контента – Network First
self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);

    // Пропускаем запросы к другим источникам (например, к CDN chota)
    if (url.origin !== location.origin) return;

    // Не перехватываем API/Socket и не-GET, иначе ломаются subscribe/unsubscribe и long-polling.
    if (event.request.method !== 'GET') return;
    if (url.pathname.startsWith('/socket.io/')) return;
    if (url.pathname.startsWith('/subscribe') ||
        url.pathname.startsWith('/unsubscribe') ||
        url.pathname.startsWith('/tasks') ||
        url.pathname.startsWith('/reminders') ||
        url.pathname.startsWith('/snooze')) return;

    // Динамические страницы (content/*) – сначала сеть, затем кэш
    if (url.pathname.startsWith('/content/')) {
        event.respondWith(
            fetch(event.request)
                .then(networkRes => {
                    // Кэшируем свежий ответ
                    const resClone = networkRes.clone();
                    caches.open(DYNAMIC_CACHE_NAME).then(cache => {
                        cache.put(event.request, resClone);
                    });
                    return networkRes;
                })

                .catch(() => {
                    // Если сеть недоступна, берём из кэша (или home как fallback)
                    return caches.match(event.request)
                        .then(cached => cached || caches.match('/content/home.html'));
                })
        );
    } else {
        event.respondWith(
            caches.match(event.request)
                .then(cached => {
                    return cached || fetch(event.request);
                })
        );
    }
});

self.addEventListener('push', (event) => {
    let data = { title: 'Новое уведомление', body: '', reminderId: null };
    if (event.data) {
        try {
            data = event.data.json();
        } catch (e) {
            data.body = event.data.text();
            console.error('Ошибка парсинга push-данных:', e);
        }
    }
    const options = {
        body: data.body,
        icon: '/icons/android-chrome-192x192.png',
        badge: '/icons/android-chrome-192x192.png',
        requireInteraction: true, // Уведомление не исчезнет само по себе
        data: { reminderId: data.reminderId }, // для идентификации в click
        tag: data.reminderId ? `reminder-${String(data.reminderId)}` : undefined,
        renotify: false
    };
    // Добавляем кнопку только если это напоминание
    if (data.reminderId) {
        options.actions = [
            { action: 'snooze', title: 'Отложить на 5 минут' }
        ];
    }
    event.waitUntil(
        self.registration.showNotification(data.title, options)
    );
});

self.addEventListener('notificationclick', (event) => {
    const notification = event.notification;
    const action = event.action;

    if (action === 'snooze') {
        // Получаем id напоминания из данных уведомления
        const reminderId = notification.data.reminderId;
        const snoozeMinutes = 5;
        const reminderTime = Date.now() + (snoozeMinutes * 60 * 1000);
        const notifyClientsAboutSnooze = async (nextTime) => {
            const allClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
            allClients.forEach((client) => {
                client.postMessage({
                    type: 'LOCAL_SNOOZE',
                    reminderId,
                    reminderTime: nextTime
                });
            });
        };
        // Отправляем запрос на сервер для откладывания
        event.waitUntil(
            fetch(`${API_BASE}/snooze?reminderId=${encodeURIComponent(String(reminderId))}&minutes=${snoozeMinutes}`, { method: 'POST' })
                .then(async (response) => {
                    if (!response.ok) {
                        throw new Error(`Snooze failed with status ${response.status}`);
                    }
                    const data = await response.json().catch(() => ({}));
                    await notifyClientsAboutSnooze(data.reminderTime || reminderTime);
                    notification.close();
                })
                .catch(async (err) => {
                    console.error('Snooze failed, applying local fallback:', err);
                    await notifyClientsAboutSnooze(reminderTime);
                    notification.close();
                })
        );
    } else {
        // При клике на само уведомление просто закрываем его
        notification.close();
    }
});

function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

self.addEventListener('pushsubscriptionchange', (event) => {
    event.waitUntil((async () => {
        try {
            const oldSubscription = event.oldSubscription;
            if (oldSubscription && oldSubscription.endpoint) {
                await fetch(`${API_BASE}/unsubscribe`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ endpoint: oldSubscription.endpoint })
                }).catch(() => {});
            }

            const subscription = await self.registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
            });

            await fetch(`${API_BASE}/subscribe`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(subscription)
            });
        } catch (err) {
            console.error('Не удалось обновить push-подписку:', err);
        }
    })());
});