const DEPARTURE_WINDOW_MINUTES = 30;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const JAPAN_OFFSET_MS = 9 * 60 * MINUTE_MS;
const END_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function japanDay(time) {
    return Math.floor((time + JAPAN_OFFSET_MS) / DAY_MS);
}

function departureForStatus(row, now) {
    if (row?.status !== 'occupied') return null;
    if (row.end_time == null || row.end_time === '未定') return { label: '未定', at: null };
    const time = typeof row.end_time === 'string' && END_TIME_PATTERN.exec(row.end_time);
    const start = row.start_time instanceof Date ? row.start_time.getTime() : NaN;
    if (!time || !Number.isFinite(start) || !Number.isFinite(now) || start > now) {
        return { label: '確認できません', at: null };
    }

    const day = japanDay(start);
    const midnight = day * DAY_MS - JAPAN_OFFSET_MS;
    const checkinMinute = Math.floor((start - midnight) / MINUTE_MS);
    const departureMinute = Number(time[1]) * 60 + Number(time[2]);
    // 予定日は現在時刻ではなく、入庫日の日本時間の時分から決める。
    const at = midnight + departureMinute * MINUTE_MS + (departureMinute < checkinMinute ? DAY_MS : 0);
    const dayLabel = japanDay(at) > japanDay(now) ? '翌日 ' : '';
    const overdueLabel = at < now ? '（予定時刻超過）' : '';
    return { label: `${dayLabel}${row.end_time}${overdueLabel}`, at };
}

function summarizeDepartures(departures, now) {
    const deadline = now + DEPARTURE_WINDOW_MINUTES * MINUTE_MS;
    let next = null;
    let withinWindow = 0;
    for (const departure of departures) {
        if (departure?.at == null || departure.at < now) continue;
        if (!next || departure.at < next.at) next = departure;
        if (departure.at <= deadline) withinWindow++;
    }
    return { next: next?.label ?? null, withinWindow, windowMinutes: DEPARTURE_WINDOW_MINUTES };
}

module.exports = { departureForStatus, summarizeDepartures };
