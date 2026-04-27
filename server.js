const express = require('express');
const http = require('http');
const https = require('https');
const socketIo = require('socket.io');
const webpush = require('web-push');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const reminders = new Map();

const vapidKeys = {
    publicKey: 'BJiRKqcNaCn4vWo91KIX1k_Gxwrwr498DJ56tToDhoNlUXS6x-gC7X5yMkoHbL_2pkTX40ccYsm310LAu02gI2s',
    privateKey: 'pUSdtaCyKQw8lmMbWeNyLjZgpleMuxUdRGzM10dexrE'
};

webpush.setVapidDetails(
    'mailto:vag-06@mail.ru', // укажите свой email
    vapidKeys.publicKey,
    vapidKeys.privateKey
);

const app = express();
app.use(cors());
app.use(bodyParser.json());

app.use(express.static(path.join(__dirname, './'))); // если server.js в корне

// Хранилище подписок
let subscriptions = [];

const certPath = path.join(__dirname, 'localhost+2.pem');
const keyPath = path.join(__dirname, 'localhost+2-key.pem');
const hasHttpsCerts = fs.existsSync(certPath) && fs.existsSync(keyPath);

const server = hasHttpsCerts
    ? https.createServer(
        {
            cert: fs.readFileSync(certPath),
            key: fs.readFileSync(keyPath)
        },
        app
    )
    : http.createServer(app);

const io = socketIo(server, {
    cors: {
        origin: [
            'http://localhost:3000',
            'https://localhost:3000',
            'http://localhost:3001',
            'https://localhost:3001'
        ],
        methods: ['GET', 'POST']
    }
});

function sendPushToAll(payload) {
    subscriptions.forEach(sub => {
        webpush.sendNotification(sub, payload).catch(err => {
            console.error('Push error:', err);
            // Удаляем невалидные подписки, если ключи больше не совпадают (403) или подписка удалена пользователем (410)
            if (err.statusCode === 403 || err.statusCode === 410) {
                subscriptions = subscriptions.filter(s => s.endpoint !== sub.endpoint);
                console.log(`Невалидная подписка удалена. Осталось: ${subscriptions.length}`);
            }
        });
    });
}

function processNewReminder(reminder) {
    const id = String(reminder.id);
    const { text, reminderTime } = reminder;
    const delay = reminderTime - Date.now();
    if (delay <= 0) return false;

    if (reminders.has(id)) {
        clearTimeout(reminders.get(id).timeoutId);
    }

    const timeoutId = setTimeout(() => {
        const payload = JSON.stringify({
            title: '!!! Напоминание',
            body: text,
            reminderId: id
        });
        sendPushToAll(payload);
        // Не удаляем запись сразу, чтобы пользователь мог нажать "Отложить" в уведомлении.
    }, delay);

    reminders.set(id, { timeoutId, text, reminderTime });
    return true;
}

io.on('connection', (socket) => {
    console.log('Клиент подключён:', socket.id);

    socket.on('newReminder', (reminder) => {
        processNewReminder(reminder);
    });

    socket.on('disconnect', () => {
        console.log('Клиент отключён:', socket.id);
    });
});

// Эндпоинты для управления push-подписками
app.post('/subscribe', (req, res) => {
    // Проверяем, нет ли уже такой подписки
    const exists = subscriptions.find(s => s.endpoint === req.body.endpoint);
    if (!exists) {
        subscriptions.push(req.body);
    }
    console.log(`Подписок push: ${subscriptions.length}`);
    res.status(201).json({ message: 'Подписка сохранена' });
});

app.post('/unsubscribe', (req, res) => {
    const { endpoint } = req.body;
    subscriptions = subscriptions.filter(sub => sub.endpoint !== endpoint);
    res.status(200).json({ message: 'Подписка удалена' });
});

app.post('/reminders', (req, res) => {
    const { id, text, reminderTime } = req.body || {};
    if (!id || !text || !reminderTime) {
        return res.status(400).json({ error: 'id, text and reminderTime are required' });
    }
    const ok = processNewReminder({
        id: String(id),
        text,
        reminderTime: Number(reminderTime)
    });
    if (!ok) {
        return res.status(400).json({ error: 'Reminder time must be in the future' });
    }
    return res.status(201).json({ message: 'Reminder scheduled' });
});

app.post('/snooze', (req, res) => {
    const reminderId = String(req.query.reminderId || '').trim();
    const minutesRaw = parseInt(req.query.minutes, 10);
    const minutes = Number.isFinite(minutesRaw) && minutesRaw > 0 ? minutesRaw : 5;
    if (!reminderId || !reminders.has(reminderId)) {
        return res.status(404).json({ error: 'Reminder not found' });
    }

    const reminder = reminders.get(reminderId);
    // Отменяем предыдущий таймер
    clearTimeout(reminder.timeoutId);

    // Устанавливаем новый таймер через выбранное количество минут
    const newDelay = minutes * 60 * 1000;
    const nextReminderTime = Date.now() + newDelay;
    const newTimeoutId = setTimeout(() => {
        const payload = JSON.stringify({
            title: 'Напоминание отложено',
            body: reminder.text,
            reminderId: reminderId
        });

        subscriptions.forEach(sub => {
            webpush.sendNotification(sub, payload).catch(err => console.error('Push error:', err));
        });
        // Не удаляем запись, чтобы можно было отложить повторно из следующего уведомления.
    }, newDelay);

    // Обновляем хранилище
    reminders.set(reminderId, {
        timeoutId: newTimeoutId,
        text: reminder.text,
        reminderTime: nextReminderTime
    });

    io.emit('reminderSnoozed', { reminderId, reminderTime: nextReminderTime });
    res.status(200).json({
        message: `Reminder snoozed for ${minutes} minutes`,
        reminderTime: nextReminderTime
    });
});

const PORT = 3001;
server.listen(PORT, () => {
    const protocol = hasHttpsCerts ? 'https' : 'http';
    console.log(`Сервер запущен на ${protocol}://localhost:${PORT}`);
});