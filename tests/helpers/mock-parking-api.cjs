// 確認用の駐車状態はプロセスのメモリにだけ保存する。
const express = require('express');
const { departureForStatus, summarizeDepartures } = require('../../parking-departures');

const accounts = { studentId: 'preview', password: 'Preview1234' };
const counts = { 1: 530, 2: 205, 3: 706, 4: 78, 5: 61, 7: 104 };
const images = { 1: 'img1.jpg', 2: 'img2-system.svg', 3: 'img3-system.svg', 4: 'img4.jpg', 5: 'img5.jpg', 7: 'img7-system.svg' };

function mountMockParkingApi(app, studentId = accounts.studentId) {
    const now = Date.now();
    const mockStart = new Date(now - 40 * 60_000);
    const mockEnd = new Intl.DateTimeFormat('ja-JP', {
        timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(now + 15 * 60_000);
    const lots = Object.entries(counts).map(([id, capacity]) => ({
        id: Number(id), name: `第${id}駐車場`, capacity, available: capacity - 1,
        imageUrl: `/images/${images[id]}`,
        spaces: Array.from({ length: capacity }, (_, i) => ({
            id: i + 1, isParked: i === 1, endTime: i === 1 ? mockEnd : null
        }))
    }));
    let parking = null;
    const toStatus = (lot, space) => ({
        lot_id: String(lot.id), spot_number: space.id,
        status: space.isParked ? 'occupied' : 'available', end_time: space.endTime,
        start_time: parking?.lot_id === lot.id && parking.space_id === space.id ? new Date(parking.start_time) : mockStart
    });
    const getParkingData = () => {
        const observed = Date.now();
        return lots.map(lot => ({
            ...lot,
            departureSummary: summarizeDepartures(lot.spaces.filter(space => space.isParked)
                .map(space => departureForStatus(toStatus(lot, space), observed)), observed)
        }));
    };
    const router = express.Router();
    router.use(express.json({ limit: '4kb' }));

    router.post('/login', (req, res) => {
        if (req.body?.studentId !== studentId || req.body?.password !== accounts.password) {
            return res.status(401).json({ message: '確認用の学籍番号とパスワードを入力してください。' });
        }
        res.json({ user: { studentId, name: '表示確認用（DB未接続）' }, myParkingInfo: parking });
    });
    router.post('/register', (req, res) => {
        res.status(403).json({ message: '確認用サーバーでは備え付けのテスト用アカウントでログインしてください。' });
    });
    router.get('/parking-data', (req, res) => res.json(getParkingData()));
    router.get('/parking/status', (req, res) => {
        const observed = Date.now();
        res.json(lots.flatMap(lot => lot.spaces.map(space => {
            const row = toStatus(lot, space);
            const { start_time, ...status } = row;
            return { ...status, departure: departureForStatus(row, observed)?.label ?? null };
        })));
    });
    router.post('/parking/checkin', (req, res) => {
        const { userId, lotId, spaceId, endTime } = req.body || {};
        if (userId !== studentId || !(endTime === '未定' || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(endTime))) {
            return res.status(400).json({ message: '確認用アカウントと出庫予定時刻を確認してください。' });
        }
        const lot = lots.find(item => item.id === Number(lotId));
        const space = lot?.spaces.find(item => item.id === Number(spaceId));
        if (parking || !space || space.isParked) {
            return res.status(409).json({ message: '確認用：この枠には登録できません。' });
        }
        parking = { lot_id: lot.id, space_id: space.id, estimated_end_time: endTime, start_time: new Date().toISOString() };
        space.isParked = true;
        space.endTime = endTime;
        lot.available--;
        res.json(parking);
    });
    router.post('/parking/checkout', (req, res) => {
        if (req.body?.userId !== studentId) {
            return res.status(400).json({ message: '確認用アカウントでログインしてください。' });
        }
        if (parking) {
            const lot = lots.find(item => item.id === parking.lot_id);
            const space = lot.spaces.find(item => item.id === parking.space_id);
            space.isParked = false;
            space.endTime = null;
            lot.available++;
        }
        parking = null;
        res.json({ message: '確認用：出庫しました。' });
    });
    router.use((req, res) => res.status(404).json({ message: '表示確認用サーバーです。' }));
    app.use('/api', router);
    return { lots, getParkingData, getParking: () => parking };
}

module.exports = { accounts, counts, mountMockParkingApi };
