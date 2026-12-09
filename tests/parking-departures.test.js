const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { departureForStatus, summarizeDepartures } = require('../parking-departures');
const { createParkingRouter } = require('../parking');

const japanTime = value => Date.parse(`2026-12-${value}:00+09:00`);
const occupied = (endTime, startTime = '09T14:00') => ({
    status: 'occupied', end_time: endTime, start_time: new Date(japanTime(startTime))
});

test('departure summaries select the earliest future time and count the inclusive 30-minute window', () => {
    const now = japanTime('09T15:00');
    const rows = [
        occupied('15:30'), occupied('15:31'), occupied('15:00'),
        occupied('14:59'), occupied('未定'), occupied('25:15'),
        { ...occupied('15:05'), status: 'available' },
        { ...occupied('15:10'), start_time: null }
    ];
    assert.deepEqual(summarizeDepartures(rows.map(row => departureForStatus(row, now)), now),
        { next: '15:00', withinWindow: 2, windowMinutes: 30 });
    assert.deepEqual(summarizeDepartures([departureForStatus(occupied('15:31'), now)], now),
        { next: '15:31', withinWindow: 0, windowMinutes: 30 });
    assert.deepEqual(summarizeDepartures(rows.slice(3).map(row => departureForStatus(row, now)), now),
        { next: null, withinWindow: 0, windowMinutes: 30 });
});

test('departure day is fixed at check-in in Japan time and expired schedules cannot roll forward', () => {
    const overnight = occupied('01:00', '09T23:00');
    const beforeMidnight = japanTime('09T23:45');
    const nearDeparture = japanTime('10T00:30');
    assert.deepEqual(departureForStatus(overnight, beforeMidnight),
        { label: '翌日 01:00', at: japanTime('10T01:00') });
    assert.deepEqual(summarizeDepartures([departureForStatus(overnight, nearDeparture)], nearDeparture),
        { next: '01:00', withinWindow: 1, windowMinutes: 30 });
    const afterDeparture = japanTime('10T01:00') + 1;
    assert.equal(departureForStatus(overnight, afterDeparture).label, '01:00（予定時刻超過）');
    assert.deepEqual(summarizeDepartures([departureForStatus(overnight, afterDeparture)], afterDeparture),
        { next: null, withinWindow: 0, windowMinutes: 30 });
    assert.equal(departureForStatus(overnight, japanTime('11T00:40')).label, '01:00（予定時刻超過）');
    assert.equal(departureForStatus(occupied('14:00'), japanTime('09T14:01')).label, '14:00（予定時刻超過）');
    assert.equal(departureForStatus(occupied('未定'), nearDeparture).label, '未定');
    assert.equal(departureForStatus(occupied('24:00'), nearDeparture).label, '確認できません');
    assert.equal(departureForStatus(occupied('15:20', '10T02:00'), nearDeparture).label, '確認できません');
});

test('parking read APIs summarize unique occupied bays and keep internal timestamps and identities private', async () => {
    const observed = japanTime('09T15:00');
    const lot = { id: 'lot-1', name: '第一駐車場', capacity: 5, image_url: '/images/img1.jpg' };
    const rows = [
        { ...occupied('15:20'), spot_number: 1 },
        { ...occupied('15:20'), spot_number: 1 },
        { ...occupied('14:59'), spot_number: 2 },
        { ...occupied('未定'), spot_number: 3 },
        { ...occupied('15:10'), status: 'available', spot_number: 4 }
    ].map(row => ({ ...row, lot_id: lot.id, user_id: 'internal-only', observed_at: new Date(observed) }));
    const pool = { query: async sql => ({ rows: sql.includes('FROM parking_lots') ? [lot] : rows }) };
    const app = express();
    app.use('/api', createParkingRouter(pool));
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise(resolve => server.once('listening', resolve));
        const base = `http://127.0.0.1:${server.address().port}/api`;
        const listingResponse = await fetch(`${base}/parking-data`);
        assert.equal(listingResponse.status, 200);
        const [listing] = await listingResponse.json();
        assert.deepEqual(listing.departureSummary, { next: '15:20', withinWindow: 1, windowMinutes: 30 });
        assert.equal(listing.available, 2);
        assert.deepEqual(listing.spaces[0], { id: 1, isParked: true, endTime: '15:20' });
        const mapResponse = await fetch(`${base}/parking/status`);
        assert.equal(mapResponse.status, 200);
        const map = await mapResponse.json();
        assert.deepEqual(map[0], { lot_id: '1', spot_number: 1, status: 'occupied', end_time: '15:20', departure: '15:20' });
        assert.equal(map.find(row => row.spot_number === 2).departure, '14:59（予定時刻超過）');
        assert.equal(map.find(row => row.spot_number === 3).departure, '未定');
        assert.equal(map.find(row => row.spot_number === 4).departure, null);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
