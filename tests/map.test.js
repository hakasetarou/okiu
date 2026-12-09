const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const { buildSpots } = require('../scripts/build-lot1-map');
// 第1駐車場は、公開前でも新しい測定値の地図をテストできるようにする。
const firstLotCoordinates = buildSpots(JSON.parse(fs.readFileSync('docs/lot-1-map-rows.json', 'utf8')));

function screen(fetchResponse, ImageClass = class {}, coordinates) {
    let notifications = [];
    let createdMaps = 0;
    let modal = null;
    let nextTask = 0;
    const timers = new Map();
    const frames = new Map();
    const panzooms = [];
    const observers = [];
    const eventTarget = () => ({
        listeners: new Map(),
        addEventListener(event, handler) {
            if (!this.listeners.has(event)) this.listeners.set(event, new Set());
            this.listeners.get(event).add(handler);
        },
        removeEventListener(event, handler) { this.listeners.get(event)?.delete(handler); },
        dispatch(event, detail = {}) { this.listeners.get(event)?.forEach(handler => handler({ type: event, preventDefault() {}, stopPropagation() {}, ...detail })); }
    });
    const element = () => ({
        classList: { contains: () => false, add() {}, remove() {} },
        readOnly: false,
            style: { setProperty(name, value) { this[name] = value; } }, dataset: {}, clientWidth: 390, clientHeight: 740,
        ...eventTarget(),
        setAttribute(name, value) { this[name] = value; },
        remove() { if (modal === this) modal = null; },
        removeAttribute(name) { delete this[name]; },
        appendChild() {},
        insertBefore() {},
        getBoundingClientRect() {
            if (!this.panzoomInstance) return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
            const pz = this.panzoomInstance, viewport = modal.querySelector('.map-viewport');
            const width = parseFloat(this.style.width) * pz.scale, height = parseFloat(this.style.height) * pz.scale;
            return { left: viewport.clientWidth / 2 - width / 2 + pz.position[0] * pz.scale,
                top: viewport.clientHeight / 2 - height / 2 + pz.position[1] * pz.scale, width, height };
        },
        nodes: new Map(),
        querySelector(selector) {
            if (!this.nodes.has(selector)) this.nodes.set(selector, element());
            return this.nodes.get(selector);
        },
        querySelectorAll() { return []; }
    });
    const elements = new Map();
    const window = {
        ...eventTarget(), innerWidth: 390, innerHeight: 844, scrollX: 0, scrollY: 0,
        screen: { orientation: { ...eventTarget(), type: 'portrait-primary' } },
        getComputedStyle: () => ({ paddingRight: '0px' }),
        scrollTo(x, y) { this.scrollX = x; this.scrollY = y; },
        requestAnimationFrame(callback) { const id = ++nextTask; frames.set(id, callback); return id; },
        cancelAnimationFrame(id) { frames.delete(id); },
        ResizeObserver: class {
            constructor(callback) { this.callback = callback; observers.push(this); }
            observe(target) { this.target = target; }
            disconnect() { this.disconnected = true; }
        }
    };
    const context = vm.createContext({
        document: {
            ...eventTarget(),
            getElementById: id => {
                if (id === 'interactiveMapModal') return modal;
                if (!elements.has(id)) elements.set(id, element());
                return elements.get(id);
            },
            createElement: () => { createdMaps++; return element(); },
            createElementNS: () => element(),
            documentElement: { style: {}, clientWidth: 390 },
            body: { ...element(), appendChild(node) { modal = node; } }
        },
        window, console: { log() {}, error() {} },
        AbortController,
        fetch: async (url, options) => {
            if (url.startsWith('/data/parking-spots/')) {
                return { ok: true, json: async () => coordinates === undefined
                    ? (url === '/data/parking-spots/lot-1.json' ? firstLotCoordinates : JSON.parse(fs.readFileSync(`public${url}`, 'utf8'))) : coordinates };
            }
            return typeof fetchResponse === 'function' ? fetchResponse(url, options) : fetchResponse;
        },
        Image: ImageClass,
        setTimeout(callback) { const id = ++nextTask; timers.set(id, callback); return id; },
        clearTimeout(id) { timers.delete(id); },
        Panzoom(target, options) {
            const instance = {
                target, options, resets: 0, scale: 1, position: [0,0], destroyed: false,
                zoomWithWheel(event) { event.preventDefault(); this.zoom(this.scale * (event.deltaY < 0 ? 1.1 : 1/1.1)); },
                getScale() { return this.scale; },
                getPan() { return { x: this.position[0], y: this.position[1] }; },
                setOptions(next) { Object.assign(this.options, next); },
                zoom(scale) { this.scale = Math.min(this.options.maxScale, Math.max(this.options.minScale, scale)); },
                zoomToPoint(scale) { this.zoom(scale); },
                pan(x, y) { this.position = [x,y]; },
                reset() { this.resets++; this.scale = 1; this.position = [0,0]; },
                destroy() { this.destroyed = true; }
            };
            target.panzoomInstance = instance;
            panzooms.push(instance);
            return instance;
        }
    });
    vm.runInContext(fs.readFileSync('public/parking-map-data.js', 'utf8'), context);
    vm.runInContext(fs.readFileSync('public/map-search.js', 'utf8'), context);
    vm.runInContext(fs.readFileSync('public/script.js', 'utf8'), context);
    vm.runInContext('currentUser = { studentId: "test-a" };', context);
    vm.runInContext('parkingData = [{ id: 1, capacity: 530 }, { id: 2, capacity: 205 }, { id: 5, capacity: 61 }, { id: 3, capacity: 706 }, { id: 4, capacity: 78 }, { id: 7, capacity: 104 }];', context);
    context.showNotification = message => notifications.push(message);
    const flush = tasks => { const callbacks = [...tasks.values()]; tasks.clear(); callbacks.forEach(callback => callback()); };
    return { context, notifications, maps: () => createdMaps, elements, panzooms, observers,
        modal: () => modal, flushTimers: () => flush(timers), flushFrames: () => flush(frames),
        pendingTimers: () => timers.size, pendingFrames: () => frames.size };
}

test('failed status request never opens a green map', async () => {
    const page = screen({ ok: false, status: 500, json: async () => ({ message: 'Unavailable' }) });
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    assert.equal(page.maps(), 0);
    assert.ok(page.notifications.length);
    assert.equal(vm.runInContext('latestMapStatus', page.context), null);
});

test('occupied map spot cannot open registration; available spot can', async () => {
    const page = screen();
    vm.runInContext('latestMapStatus = { lotId: "5", spots: [{ lot_id: "5", spot_number: 1, status: "occupied" }] };', page.context);
    let registrations = 0;
    page.context.openEndTimeModal = () => registrations++;
    await page.context.handleSpotCheckIn(5, 1);
    assert.equal(registrations, 0);
    await page.context.handleSpotCheckIn(5, 2);
    assert.equal(registrations, 1);
});

test('missing coordinates show an explanation instead of an empty map', async () => {
    const page = screen(undefined, class {}, []);
    await page.context.openInteractiveMap(7, 'images/img7.jpg');
    assert.equal(page.maps(), 0);
    assert.ok(page.notifications.length);
});

test('missing image cancels the map and clears status used for registration', async () => {
    class BrokenImage {
        set src(value) { this.onerror(); }
    }
    const page = screen({ ok: true, json: async () => [] }, BrokenImage);
    await page.context.openInteractiveMap(5, 'images/missing.jpg');
    assert.equal(vm.runInContext('latestMapStatus', page.context), null);
    assert.ok(page.notifications.length);
});

test('spot 62 is excluded from registration for a 61-space lot', async () => {
    const page = screen();
    vm.runInContext('latestMapStatus = { lotId: "5", spots: [] };', page.context);
    let registrations = 0;
    page.context.openEndTimeModal = () => registrations++;
    await page.context.handleSpotCheckIn(5, 62);
    assert.equal(registrations, 0);
    await page.context.handleSpotCheckIn(5, 61);
    assert.equal(registrations, 1);
});

test('corrected map contains and renders exactly 61 consecutive spaces', async () => {
    class LoadedImage {
        set src(value) { this.onload(); }
    }
    const page = screen({ ok: true, json: async () => [] }, LoadedImage);
    let map;
    page.context.document.body.appendChild = element => { map = element; };
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    assert.equal((map.innerHTML.match(/class="spot-polygon"/g) || []).length, 61);
    assert.equal((map.innerHTML.match(/class="map-spot-number"/g) || []).length, 61);
    assert.ok(map.innerHTML.includes('id="spot-5-61"'));
    assert.ok(!map.innerHTML.includes('id="spot-5-62"'));
    const coordinates = JSON.parse(fs.readFileSync('public/data/parking-spots/lot-5.json', 'utf8'));
    assert.equal(coordinates.length, 61);
    assert.deepEqual(coordinates.map(spot => spot.id),
        Array.from({ length: 61 }, (_, index) => index + 1));
    const new22 = coordinates.find(spot => spot.id === 22);
    assert.equal(new22.name, '22');
    const last = coordinates[60];
    assert.equal(last.name, '61');
    assert.ok(map.innerHTML.includes('>61</text>'));
});

test('another lot uses its own coordinates and status instead of lot 5', async () => {
    class LoadedImage { set src(value) { this.onload(); } }
    const coordinates = [{ id: 1, polygon: [[10, 10], [20, 10], [20, 20], [10, 20]] }];
    const page = screen({ ok: true, json: async () => [{ lot_id: '3', spot_number: 1, status: 'occupied' }] }, LoadedImage, coordinates);
    let map;
    page.context.document.body.appendChild = element => { map = element; };
    await page.context.openInteractiveMap(3, 'images/img3.jpg');
    assert.ok(map.innerHTML.includes('id="spot-3-1"'));
    assert.ok(map.innerHTML.includes('rgba(231, 76, 60, 0.6)'));
    assert.ok(!map.innerHTML.includes('id="spot-5-'));
    assert.equal(vm.runInContext('latestMapStatus.lotId', page.context), '3');
});

test('only the current user parking space opens map checkout', async () => {
    const page = screen();
    vm.runInContext('myParkingInfo = { lot_id: "3", space_id: 1 }; latestMapStatus = { lotId: "3", spots: [{ lot_id: "3", spot_number: 1, status: "occupied" }] };', page.context);
    let checkouts = 0;
    let registrations = 0;
    page.context.openCheckoutModal = () => checkouts++;
    page.context.openEndTimeModal = () => registrations++;
    await page.context.handleSpotCheckIn(3, 1);
    assert.equal(checkouts, 1);
    await page.context.handleSpotCheckIn(3, 2);
    vm.runInContext('latestMapStatus = { lotId: "5", spots: [] };', page.context);
    await page.context.handleSpotCheckIn(5, 1);
    assert.equal(checkouts, 1);
    assert.equal(registrations, 0);
});

test('map checkout clears the users parking and closes the map with its stale status', async () => {
    class LoadedImage { set src(value) { this.onload(); } }
    const page = screen({ ok: true, json: async () => [{ lot_id: '5', spot_number: 61, status: 'occupied' }] }, LoadedImage);
    vm.runInContext('myParkingInfo = { lot_id: "5", space_id: 61 };', page.context);
    let map;
    let removed = false;
    page.context.document.body.appendChild = element => { map = element; map.remove = () => { removed = true; }; };
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    assert.ok(map.innerHTML.includes('自分の駐車枠'));
    assert.ok(map.innerHTML.includes('fill: var(--map-own-fill)'));
    const originalGet = page.context.document.getElementById;
    page.context.document.getElementById = id => id === 'interactiveMapModal' ? map : originalGet(id);
    let checkout;
    page.context.apiRequest = async (url, options) => {
        if (url === '/api/parking/checkout') checkout = JSON.parse(options.body);
        return url === '/api/parking-data' ? [{ id: 5, capacity: 61, available: 61 }] : {};
    };
    page.context.refreshUI = () => {};
    page.context.displayMyParkingStatus = () => {};
    await page.context.executeCheckout();
    assert.deepEqual(checkout, { userId: 'test-a' });
    assert.equal(removed, true);
    assert.equal(vm.runInContext('myParkingInfo', page.context), null);
    assert.equal(vm.runInContext('latestMapStatus', page.context), null);
});

test('closing a map invalidates its status and cancels pending coordinate loading', async () => {
    const page = screen();
    let finish;
    page.context.fetch = () => new Promise(resolve => { finish = resolve; });
    const opening = page.context.openInteractiveMap(5, 'images/img5.jpg');
    page.context.closeInteractiveMap();
    finish({ ok: true, json: async () => JSON.parse(fs.readFileSync('public/data/parking-spots/lot-5.json', 'utf8')) });
    await opening;
    assert.equal(page.maps(), 0);
    assert.equal(vm.runInContext('latestMapStatus', page.context), null);
});

test('invalid coordinates never create clickable parking spaces', async () => {
    const page = screen({ ok: true, json: async () => [] }, class {}, [{ id: 62, polygon: [[0, 0], [1, 0], [1, 1]] }]);
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    assert.equal(page.maps(), 0);
    assert.ok(page.notifications.some(message => message.includes('収容台数')));
});

test('first lot renders all 530 numbered spots and supports map checkin and own-spot checkout', async () => {
    class LoadedImage { set src(value) { this.onload(); } }
    const page = screen({ ok: true, json: async () => [] }, LoadedImage);
    let map;
    page.context.document.body.appendChild = element => { map = element; };
    await page.context.openInteractiveMap(1, 'images/img1.jpg');
    assert.equal((map.innerHTML.match(/class="spot-polygon"/g) || []).length, 530);
    assert.equal((map.innerHTML.match(/class="map-spot-number"/g) || []).length, 530);
    assert.ok(map.innerHTML.includes('id="spot-1-530"'));
    assert.ok(!map.innerHTML.includes('id="spot-1-531"'));
    assert.ok(map.innerHTML.includes('第1駐車場：530台'));
    let registration;
    let checkouts = 0;
    page.context.openEndTimeModal = (lot, spot) => { registration = [lot, spot]; };
    page.context.openCheckoutModal = () => checkouts++;
    await page.context.handleSpotCheckIn(1, 530);
    assert.deepEqual(registration, [1, 530]);
    vm.runInContext('myParkingInfo = { lot_id: "1", space_id: 530 };', page.context);
    await page.context.handleSpotCheckIn(1, 530);
    assert.equal(checkouts, 1);
    await page.context.handleSpotCheckIn(1, 529);
    assert.equal(checkouts, 1);
});

test('checkin sends the correct layout version for each renumbered lot', async () => {
    const page = screen();
    const sent = [];
    page.context.apiRequest = async (url, options) => {
        if (url === '/api/parking/checkin') {
            const body = JSON.parse(options.body);
            sent.push(body);
            return { lot_id: String(body.lotId), space_id: body.spaceId };
        }
        return [];
    };
    page.context.refreshUI = () => {};
    page.context.displayMyParkingStatus = () => {};
    page.context.closeDetailModal = () => {};
    page.context.closeEndTimeModal = () => {};
    await page.context.processSpaceCheckin(1, 530, '未定');
    vm.runInContext('myParkingInfo = null;', page.context);
    await page.context.processSpaceCheckin(5, 61, '未定');
    vm.runInContext('myParkingInfo = null;', page.context);
    await page.context.processSpaceCheckin(2, 205, '未定');
    vm.runInContext('myParkingInfo = null;', page.context);
    await page.context.processSpaceCheckin(3, 706, '未定');
    vm.runInContext('myParkingInfo = null;', page.context);
    await page.context.processSpaceCheckin(4, 78, '未定');
    vm.runInContext('myParkingInfo = null;', page.context);
    await page.context.processSpaceCheckin(7, 104, '未定');
    assert.deepEqual(sent.map(body => [body.lotId, body.spaceId, body.layoutVersion]), [[1, 530, 4], [5, 61, 2], [2, 205, 2], [3, 706, 1], [4, 78, 1], [7, 104, 2]]);
});

test('third lot renders 706 numbered spots with occupancy and map entry and exit', async () => {
    class LoadedImage { set src(value) { this.onload(); } }
    const page = screen({ ok: true, json: async () => [{ lot_id: '3', spot_number: 2, status: 'occupied' }] }, LoadedImage);
    let map;
    page.context.document.body.appendChild = element => { map = element; };
    await page.context.openInteractiveMap(3, 'images/img3-system.svg');
    assert.equal((map.innerHTML.match(/class="spot-polygon"/g) || []).length, 706);
    assert.equal((map.innerHTML.match(/class="map-spot-number"/g) || []).length, 706);
    assert.ok(map.innerHTML.includes('aria-label="第3駐車場：706台"'));
    assert.doesNotMatch(map.innerHTML, /暫定/);
    assert.ok(map.innerHTML.includes('images/img3-system.svg'));
    assert.ok(map.innerHTML.includes('rgba(231, 76, 60, 0.6)'));
    assert.ok(map.innerHTML.includes('rgba(46, 204, 113, 0.4)'));
    const registrations = [];
    let checkouts = 0;
    page.context.openEndTimeModal = (lot, spot) => registrations.push([lot, spot]);
    page.context.openCheckoutModal = () => checkouts++;
    await page.context.handleSpotCheckIn(3, 2);
    await page.context.handleSpotCheckIn(3, 707);
    assert.equal(registrations.length, 0);
    await page.context.handleSpotCheckIn(3, 706);
    assert.deepEqual(registrations, [[3, 706]]);
    vm.runInContext('myParkingInfo = { lot_id: "3", space_id: 706 };', page.context);
    await page.context.openInteractiveMap(3, 'images/img3-system.svg');
    assert.ok(map.innerHTML.includes('fill: var(--map-own-fill)'));
    await page.context.handleSpotCheckIn(3, 706);
    await page.context.handleSpotCheckIn(3, 705);
    assert.equal(checkouts, 1);
    assert.equal(registrations.length, 1);
});

for (const [lotId, capacity, imageUrl] of [[4, 78, 'images/img4.jpg'], [7, 104, 'images/img7-system.svg']]) {
    test(`lot ${lotId} renders ${capacity} visible numbers and supports map checkin and checkout with fresh status`, async () => {
        class LoadedImage { set src(value) { this.onload(); } }
        const statuses = [{ lot_id: String(lotId), spot_number: 2, status: 'occupied' }];
        const page = screen({ ok: true, json: async () => statuses }, LoadedImage);
        let map;
        page.context.document.body.appendChild = element => { map = element; };
        await page.context.openInteractiveMap(lotId, imageUrl);
        assert.equal((map.innerHTML.match(/class="spot-polygon"/g) || []).length, capacity);
        assert.equal((map.innerHTML.match(/class="map-spot-number"/g) || []).length, capacity);
        assert.ok(map.innerHTML.includes(`第${lotId}駐車場：${capacity}台`));
        assert.ok(map.innerHTML.includes(`id="spot-${lotId}-${capacity}"`));
        assert.ok(!map.innerHTML.includes(`id="spot-${lotId}-${capacity + 1}"`));
        assert.ok(map.innerHTML.includes('font-size: 0.9px'));
        assert.doesNotMatch(map.innerHTML, /暫定/);
        assert.ok(map.innerHTML.includes('rgba(231, 76, 60, 0.6)'));
        assert.ok(map.innerHTML.includes('rgba(46, 204, 113, 0.4)'));
        const registrations = [];
        let checkouts = 0;
        page.context.openEndTimeModal = (lot, spot) => registrations.push([lot, spot]);
        page.context.openCheckoutModal = () => checkouts++;
        await page.context.handleSpotCheckIn(lotId, 2);
        await page.context.handleSpotCheckIn(lotId, capacity + 1);
        assert.equal(registrations.length, 0);
        await page.context.handleSpotCheckIn(lotId, capacity);
        assert.deepEqual(registrations, [[lotId, capacity]]);
        let checkin;
        const originalApiRequest = page.context.apiRequest;
        page.context.apiRequest = async (url, options) => {
            if (url === '/api/parking/checkin') {
                checkin = JSON.parse(options.body);
                statuses.push({ lot_id: String(lotId), spot_number: capacity, status: 'occupied' });
                return { lot_id: String(lotId), space_id: capacity };
            }
            if (url === '/api/parking-data') return [{ id: lotId, capacity, available: capacity - 2 }];
            return originalApiRequest(url, options);
        };
        page.context.refreshUI = () => {};
        page.context.displayMyParkingStatus = () => {};
        page.context.closeDetailModal = () => {};
        page.context.closeEndTimeModal = () => {};
        await page.context.processSpaceCheckin(lotId, capacity, '未定');
        assert.deepEqual(checkin, { userId: 'test-a', lotId, spaceId: capacity, endTime: '未定', layoutVersion: lotId === 7 ? 2 : 1 });
        assert.equal(vm.runInContext('latestMapStatus', page.context), null);
        await page.context.openInteractiveMap(lotId, imageUrl);
        assert.ok(map.innerHTML.includes('fill: var(--map-own-fill)'));
        await page.context.handleSpotCheckIn(lotId, capacity);
        await page.context.handleSpotCheckIn(lotId, capacity - 1);
        assert.equal(checkouts, 1);
        assert.equal(registrations.length, 1);
    });
}

test('second lot renders 205 spaces with occupancy and supports checkin and own checkout', async () => {
    class LoadedImage { set src(value) { this.onload(); } }
    const statuses = [{ lot_id: '2', spot_number: 2, status: 'occupied' }];
    const page = screen({ ok: true, json: async () => statuses }, LoadedImage);
    let map;
    page.context.document.body.appendChild = element => { map = element; };
    await page.context.openInteractiveMap(2, 'images/img2-system.svg');
    assert.equal((map.innerHTML.match(/class="spot-polygon"/g) || []).length, 205);
    assert.equal((map.innerHTML.match(/class="map-spot-number"/g) || []).length, 205);
    assert.ok(map.innerHTML.includes('id="spot-2-205"'));
    assert.ok(!map.innerHTML.includes('id="spot-2-206"'));
    assert.ok(map.innerHTML.includes('第2駐車場：205台'));
    assert.ok(map.innerHTML.includes('rgba(231, 76, 60, 0.6)'));
    assert.ok(map.innerHTML.includes('rgba(46, 204, 113, 0.4)'));
    const registrations = [];
    let checkouts = 0;
    page.context.openEndTimeModal = (lot, spot) => registrations.push([lot, spot]);
    page.context.openCheckoutModal = () => checkouts++;
    await page.context.handleSpotCheckIn(2, 2);
    await page.context.handleSpotCheckIn(2, 206);
    assert.equal(registrations.length, 0);
    await page.context.handleSpotCheckIn(2, 205);
    assert.deepEqual(registrations, [[2, 205]]);
    let checkin;
    const originalApiRequest = page.context.apiRequest;
    page.context.apiRequest = async (url, options) => {
        if (url === '/api/parking/checkin') {
            checkin = JSON.parse(options.body);
            statuses.push({ lot_id: '2', spot_number: 205, status: 'occupied' });
            return { lot_id: '2', space_id: 205 };
        }
        if (url === '/api/parking-data') return [{ id: 2, capacity: 205, available: 203 }];
        return originalApiRequest(url, options);
    };
    page.context.refreshUI = () => {};
    page.context.displayMyParkingStatus = () => {};
    page.context.closeDetailModal = () => {};
    page.context.closeEndTimeModal = () => {};
    await page.context.processSpaceCheckin(2, 205, '未定');
    assert.deepEqual(checkin, { userId: 'test-a', lotId: 2, spaceId: 205, endTime: '未定', layoutVersion: 2 });
    assert.equal(vm.runInContext('latestMapStatus', page.context), null);
    await page.context.openInteractiveMap(2, 'images/img2-system.svg');
    assert.ok(map.innerHTML.includes('自分の駐車枠'));
    assert.ok(map.innerHTML.includes('fill: var(--map-own-fill)'));
    await page.context.handleSpotCheckIn(2, 205);
    assert.equal(checkouts, 1);
    await page.context.handleSpotCheckIn(2, 204);
    assert.equal(registrations.length, 1);
});

class LayoutImage {
    constructor() { this.naturalWidth = 911; this.naturalHeight = 824; }
    set src(value) { this.onload(); }
}

test('map layout uses the supplied lot name and capacity with a fixed header and real-state legend', async () => {
    const page = screen({ ok: true, json: async () => [] }, LayoutImage);
    vm.runInContext('parkingData = [{id:5,name:"検証用 & 駐車場",capacity:66}];', page.context);
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    const html = page.modal().innerHTML;
    for (const fragment of ['map-header','map-viewport','map-footer','検証用 &amp; 駐車場','66台','緑：空き','赤：使用中','青：自分']) {
        assert.ok(html.includes(fragment), fragment);
    }
    assert.ok(!html.includes('95vw') && !html.includes('85vh'));
    assert.equal((html.match(/<button /g) || []).length, 10, 'close, four map controls, search, own position, result action and two clear buttons');
    assert.match(html, /class="map-own-position" hidden disabled/);
    page.flushTimers();
    assert.equal(page.panzooms.length, 1);
    assert.equal(page.panzooms[0].options.maxScale, 5);
    const view = vm.runInContext('activeMapView', page.context);
    assert.ok(Math.abs(parseFloat(view.element.style.width) / parseFloat(view.element.style.height) - 911/824) < 0.000001);
    assert.ok(Math.abs(parseFloat(view.element.style.marginTop) - (740 - parseFloat(view.element.style.height)) / 2) < 0.000001);
    assert.equal(view.mode, 'overview');
    assert.equal(page.panzooms[0].options.minScale, 1);
    assert.ok(!html.includes('id="main-area"') && !html.includes('onclick="handleSpotCheckIn'));
});

test('map opening locks background scroll and closing restores the prior styles and scroll position', async () => {
    const page = screen({ ok: true, json: async () => [] }, LayoutImage);
    const body = page.context.document.body;
    Object.assign(body.style, { position: 'relative', top: '3px', left: '5px', width: '80%', overflow: 'auto', paddingRight: '9px' });
    page.context.document.documentElement.style.overflow = 'scroll';
    page.context.document.documentElement.clientWidth = 375;
    Object.assign(page.context.window, { scrollX: 12, scrollY: 456, getComputedStyle: () => ({ paddingRight: '9px' }) });
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    assert.equal(body.style.position, 'fixed');
    assert.equal(body.style.top, '-456px');
    assert.equal(body.style.paddingRight, '24px');
    assert.equal(page.context.document.documentElement.style.overflow, 'hidden');
    page.context.closeInteractiveMap();
    assert.equal(body.style.position, 'relative');
    assert.equal(body.style.top, '3px');
    assert.equal(body.style.left, '5px');
    assert.equal(body.style.width, '80%');
    assert.equal(body.style.overflow, 'auto');
    assert.equal(body.style.paddingRight, '9px');
    assert.equal(page.context.document.documentElement.style.overflow, 'scroll');
    assert.equal(page.context.window.scrollX, 12);
    assert.equal(page.context.window.scrollY, 456);
    assert.equal(page.pendingTimers(), 0);
});

test('closing a map before delayed initialization cancels Panzoom and does not affect a later map', async () => {
    const page = screen({ ok: true, json: async () => [] }, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    page.context.closeInteractiveMap();
    page.flushTimers();
    assert.equal(page.panzooms.length, 0);
    await page.context.openInteractiveMap(7, 'images/img7-system.svg');
    page.flushTimers();
    assert.equal(page.panzooms.length, 1);
    assert.equal(vm.runInContext('latestMapStatus.lotId', page.context), '7');
});

test('toolbar and keyboard height changes preserve zoom while device rotation resets only the overview', async () => {
    const page = screen({ ok: true, json: async () => [] }, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    page.flushTimers();
    const panzoom = page.panzooms[0];
    const view = vm.runInContext('activeMapView', page.context);
    panzoom.scale = 4;
    panzoom.position = [19,-50];
    page.context.setInteractiveMapMode(view, 'selection');
    page.context.openEndTimeModal(5, 22);
    const timeInput = page.context.document.getElementById('endTimeInput');
    timeInput.value = '15:30';
    vm.runInContext('myParkingInfo = { lot_id:"5",space_id:61 };', page.context);
    page.context.window.innerHeight = 680;
    view.viewport.clientHeight = 576;
    page.context.window.dispatch('resize');
    page.flushFrames();
    assert.equal(panzoom.scale, 4);
    assert.deepEqual(panzoom.position, [19,-50]);
    assert.equal(panzoom.resets, 0);
    assert.equal(view.mode, 'selection');
    Object.assign(page.context.window, { innerWidth: 844, innerHeight: 390 });
    Object.assign(view.viewport, { clientWidth: 844, clientHeight: 306 });
    page.context.window.screen.orientation.type = 'landscape-primary';
    page.context.window.screen.orientation.dispatch('change');
    page.context.window.dispatch('resize');
    page.flushFrames();
    assert.equal(panzoom.resets, 1);
    assert.equal(panzoom.scale, 1);
    assert.deepEqual(panzoom.position, [0,0]);
    assert.equal(view.mode, 'overview');
    assert.ok(Math.abs(parseFloat(view.element.style.height) - 306) < 0.001);
    assert.equal(timeInput.value, '15:30');
    assert.equal(page.context.document.getElementById('endTimeModal').style.display, 'block');
    assert.equal(vm.runInContext('myParkingInfo.space_id', page.context), 61);
    page.observers[0].callback();
    page.flushFrames();
    assert.equal(panzoom.resets, 1);
});

test('repeated map opening and closing disposes wheel, rotation, resize observer, and pending frame handlers', async () => {
    const page = screen({ ok: true, json: async () => [] }, LayoutImage);
    for (let index = 0; index < 3; index++) {
        await page.context.openInteractiveMap(5, 'images/img5.jpg');
        page.flushTimers();
        const view = vm.runInContext('activeMapView', page.context);
        assert.equal(view.viewport.listeners.get('wheel').size, 1);
        page.context.window.dispatch('resize');
        assert.equal(page.pendingFrames(), 1);
        page.context.closeInteractiveMap();
        assert.equal(page.pendingFrames(), 0);
        assert.equal(view.viewport.listeners.get('wheel').size, 0);
        assert.equal(page.panzooms[index].destroyed, true);
        assert.equal(page.observers[index].disconnected, true);
        for (const listeners of page.context.window.listeners.values()) assert.equal(listeners.size, 0);
        for (const listeners of page.context.window.screen.orientation.listeners.values()) assert.equal(listeners.size, 0);
    }
});

test('cancelling departure-time input keeps the current map and selected spot information available', async () => {
    const page = screen({ ok: true, json: async () => [] }, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    page.flushTimers();
    const map = page.modal();
    const view = mapView(page);
    tapMap(page, clientSpot(view, 22)); tapMap(page, clientSpot(view, 22));
    const scale = view.panzoom.scale, position = [...view.panzoom.position];
    assert.equal(page.context.document.getElementById('endTimeModal').style.display, 'block');
    page.context.closeEndTimeModal();
    assert.equal(page.context.document.getElementById('endTimeModal').style.display, 'none');
    assert.equal(page.modal(), map);
    assert.equal(vm.runInContext('latestMapStatus.lotId', page.context), '5');
    assert.equal(page.context.document.getElementById('endTimeSubmitBtn').dataset.spaceId, 22);
    assert.equal(page.panzooms[0].destroyed, false);
    assert.equal(view.mode, 'selection');
    assert.equal(view.panzoom.scale, scale);
    assert.deepEqual(view.panzoom.position, position);
});

function mapView(page) { return vm.runInContext('activeMapView', page.context); }
function clientSpot(view, id = 1) {
    const rect = view.element.getBoundingClientRect();
    const center = view.metrics.spots.find(spot => spot.id === id).center;
    return { clientX: rect.left + center[0] / view.metrics.width * rect.width,
        clientY: rect.top + center[1] / view.metrics.height * rect.height };
}
function tapMap(page, point, cancel = false) {
    const view = mapView(page);
    const event = { pointerId: 1, button: 0, ...point };
    view.viewport.dispatch('pointerdown', event);
    page.context.document.dispatch(cancel ? 'pointercancel' : 'pointerup', event);
    view.viewport.dispatch('click', event);
    page.flushFrames();
}

test('first tap zooms and centers without registration; only the next valid bay tap selects', async () => {
    const page = screen({ok:true,json:async()=>[]}, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg'); page.flushTimers();
    const view = mapView(page);
    let registrations = 0; page.context.openEndTimeModal = () => registrations++;
    tapMap(page, clientSpot(view));
    assert.equal(registrations, 0);
    assert.equal(view.mode, 'selection');
    assert.ok(view.autoScale > 2 && view.autoScale < 3);
    assert.ok(view.modal.querySelector('.map-guide').textContent.includes('空いている'));
    tapMap(page, clientSpot(view));
    assert.equal(registrations, 1);
    const scale = view.panzoom.scale, position = [...view.panzoom.position];
    page.context.openEndTimeModal = () => {};
    page.context.closeEndTimeModal();
    assert.equal(view.panzoom.scale, scale);
    assert.deepEqual(view.panzoom.position, position);
    assert.equal(view.mode, 'selection');
});

test('background tap is ignored, image whitespace zooms, and whitespace never registers', async () => {
    const page = screen({ok:true,json:async()=>[]}, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg'); page.flushTimers();
    const view = mapView(page); let registrations = 0; page.context.openEndTimeModal = () => registrations++;
    tapMap(page, {clientX:0,clientY:0});
    assert.equal(view.mode, 'overview'); assert.equal(view.panzoom.scale, 1);
    const rect = view.element.getBoundingClientRect();
    tapMap(page, {clientX:rect.left + 1,clientY:rect.top + 1});
    assert.equal(view.mode, 'selection');
    const enlarged = view.element.getBoundingClientRect();
    tapMap(page, {clientX:enlarged.left + 1,clientY:enlarged.top + 1});
    assert.equal(registrations, 0);
});

test('drag returning to its start, canceled pointers, and pinch compatibility clicks cannot select', async () => {
    const page = screen({ok:true,json:async()=>[]}, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg'); page.flushTimers();
    const view = mapView(page); let registrations = 0; page.context.openEndTimeModal = () => registrations++;
    tapMap(page, clientSpot(view));
    const point = clientSpot(view), one = {pointerId:1,button:0,...point};
    view.viewport.dispatch('pointerdown', one);
    page.context.document.dispatch('pointermove', {...one,clientX:one.clientX+8});
    page.context.document.dispatch('pointermove', one);
    page.context.document.dispatch('pointerup', one); view.viewport.dispatch('click', one);
    tapMap(page, point, true);
    view.viewport.dispatch('pointerdown', one);
    const two = {...one,pointerId:2,clientX:one.clientX+40};
    view.viewport.dispatch('pointerdown', two);
    page.context.document.dispatch('pointerup', two);
    page.context.document.dispatch('pointerup', one); view.viewport.dispatch('click', one);
    assert.equal(registrations, 0);
    tapMap(page, clientSpot(view)); assert.equal(registrations, 1);
});

test('large initial bays select at scale one and internal layout updates preserve the mode', async () => {
    const page = screen({ok:true,json:async()=>[]}, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg'); page.flushTimers();
    const view = mapView(page);
    Object.assign(view.viewport, {clientWidth:3000,clientHeight:2500}); page.context.fitInteractiveMapImage(view);
    tapMap(page, clientSpot(view));
    assert.equal(view.mode, 'selection'); assert.equal(view.panzoom.scale, 1);
    page.context.window.dispatch('resize'); page.flushFrames();
    assert.equal(view.mode, 'selection');
    page.context.resetInteractiveMapOverview(view);
    assert.equal(view.mode, 'overview');
});

test('max zoom permits very small bays while ambiguous overlapping bays abort safely', async () => {
    const tiny = [{id:1,polygon:[[10,10],[10.01,10],[10.01,20],[10,20]]}];
    const page = screen({ok:true,json:async()=>[]}, LayoutImage, tiny);
    await page.context.openInteractiveMap(5, 'images/img5.jpg'); page.flushTimers();
    const view = mapView(page); tapMap(page, clientSpot(view));
    assert.equal(view.panzoom.scale, 16); assert.equal(view.mode, 'selection');
    assert.ok(view.metrics.median * view.fitScale * 16 < 32);
    const overlap = screen({ok:true,json:async()=>[]}, LayoutImage, [tiny[0],{...tiny[0],id:2}]);
    await overlap.context.openInteractiveMap(5, 'images/img5.jpg'); overlap.flushTimers();
    tapMap(overlap, clientSpot(mapView(overlap))); tapMap(overlap, clientSpot(mapView(overlap)));
    assert.equal(overlap.modal(), null);
    assert.ok(overlap.notifications.some(message => message.includes('正しく操作')));
});

test('zoom buttons use factor 1.3, retain selection on partial zoom-out, and reset centrally', async () => {
    const page = screen({ok:true,json:async()=>[]}, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg'); page.flushTimers();
    const view = mapView(page);
    const press = action => view.modal.querySelector(`[data-map-action="${action}"]`).dispatch('click');
    press('in'); assert.equal(view.panzoom.scale, 1.3); assert.equal(view.mode, 'overview');
    for (let i = 0; i < 3; i++) press('in');
    assert.ok(Math.abs(view.panzoom.scale - 1.3**4) < 1e-8); assert.equal(view.mode, 'selection');
    press('out'); assert.equal(view.mode, 'selection');
    press('overview'); assert.equal(view.mode, 'overview'); assert.equal(view.panzoom.scale, 1);
    assert.deepEqual(view.panzoom.position, [0,0]);
    tapMap(page, clientSpot(view));
    for (let i = 0; i < 20; i++) press('out');
    assert.equal(view.mode, 'overview'); assert.equal(view.panzoom.scale, 1);
});

test('wheel and pinch zoom share mode switching, including explicit shrink at scale one', async () => {
    const page = screen({ok:true,json:async()=>[]}, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg'); page.flushTimers();
    const view = mapView(page);
    for (let i = 0; i < 12; i++) view.viewport.dispatch('wheel', {...clientSpot(view),deltaY:-100,preventDefault(){}});
    assert.equal(view.mode, 'selection');
    page.context.resetInteractiveMapOverview(view);
    const one = {pointerId:1,button:0,...clientSpot(view)};
    const two = {...one,pointerId:2,clientX:one.clientX+40};
    view.viewport.dispatch('pointerdown', one); view.viewport.dispatch('pointerdown', two);
    page.context.document.dispatch('pointermove', {...two,clientX:one.clientX+120});
    assert.equal(view.panzoom.scale, 3);
    assert.equal(view.mode, 'selection');
    page.context.document.dispatch('pointermove', {...two,clientX:one.clientX+20});
    assert.equal(view.panzoom.scale, 1);
    assert.equal(view.mode, 'overview');
    page.context.document.dispatch('pointerup', two); page.context.document.dispatch('pointerup', one);
    Object.assign(view.viewport, {clientWidth:3000,clientHeight:2500}); page.context.fitInteractiveMapImage(view);
    tapMap(page, clientSpot(view)); assert.equal(view.mode, 'selection'); assert.equal(view.panzoom.scale, 1);
    view.modal.querySelector('[data-map-action="out"]').dispatch('click'); assert.equal(view.mode, 'overview');
});

test('pinch scales by distance ratio, reverses at the limits, and hands off to drag without a jump', async () => {
    const page = screen({ok:true,json:async()=>[]}, LayoutImage);
    await page.context.openInteractiveMap(3, 'images/img3-system.svg'); page.flushTimers();
    const view = mapView(page);
    const one = {pointerId:1,button:0,clientX:145,clientY:370};
    const two = {...one,pointerId:2,clientX:245};
    const move = x => page.context.document.dispatch('pointermove', {...two,clientX:x});
    assert.equal(view.panzoom.options.noBind, true);
    view.panzoom.zoom(8);
    view.viewport.dispatch('pointerdown', one); view.viewport.dispatch('pointerdown', two);
    move(195); assert.equal(view.panzoom.scale, 4);
    const held = view.panzoom.getPan();
    move(195); assert.deepEqual(view.panzoom.getPan(), held);
    move(295); assert.equal(view.panzoom.scale, Math.min(12, view.maxScale));
    move(400); assert.equal(view.panzoom.scale, view.maxScale);
    move(395); assert.ok(view.panzoom.scale < view.maxScale);
    const before = view.panzoom.getPan();
    page.context.document.dispatch('pointerup', {...two,clientX:395});
    page.context.document.dispatch('pointermove', one);
    assert.deepEqual(view.panzoom.getPan(), before);
    page.context.document.dispatch('pointermove', {...one,clientX:one.clientX+18});
    assert.ok(view.panzoom.getPan().x > before.x);
});

test('pinch keeps the midpoint anchored and respects the limits at five starting zoom levels', async () => {
    const page=screen({ok:true,json:async()=>[]},LayoutImage);
    await page.context.openInteractiveMap(3,'images/img3-system.svg'); page.flushTimers();
    const view=mapView(page), doc=page.context.document;
    const first={pointerId:1,button:0,clientX:145,clientY:370};
    const second={...first,pointerId:2,clientX:245};
    for(const start of [1,2,5,8,12]) {
        for(const ratio of [0.5,1.5]) {
            view.panzoom.zoom(start); view.panzoom.pan(0,0);
            const actualStart=view.panzoom.getScale();
            view.viewport.dispatch('pointerdown',first); view.viewport.dispatch('pointerdown',second);
            const next={...second,clientX:first.clientX+100*ratio};
            doc.dispatch('pointermove',next);
            const scale=view.panzoom.getScale();
            assert.equal(scale,Math.max(1,Math.min(view.maxScale,actualStart*ratio)));
            if(scale>1 && scale<view.maxScale) {
                const midpoint=(first.clientX+next.clientX)/2;
                assert.ok(Math.abs(midpoint-view.viewport.clientWidth/2-view.panzoom.getPan().x*scale)<1e-8);
            }
            doc.dispatch('pointerup',next); doc.dispatch('pointerup',first);
        }
    }
});

test('manual max scale permits small bays and closing cancels pending selection and all gesture listeners', async () => {
    const tiny = [{id:1,polygon:[[10,10],[10.01,10],[10.01,20],[10,20]]}];
    const page = screen({ok:true,json:async()=>[]}, LayoutImage, tiny);
    await page.context.openInteractiveMap(5, 'images/img5.jpg'); page.flushTimers();
    const view = mapView(page);
    for (let i = 0; i < 20; i++) view.modal.querySelector('[data-map-action="in"]').dispatch('click');
    assert.equal(view.panzoom.scale, 16); assert.equal(view.mode, 'selection');
    page.context.resetInteractiveMapOverview(view);
    const event = {pointerId:1,button:0,...clientSpot(view)};
    view.viewport.dispatch('pointerdown', event); page.context.document.dispatch('pointerup', event); view.viewport.dispatch('click', event);
    assert.ok(page.pendingFrames() > 0);
    page.context.closeInteractiveMap(); page.flushFrames();
    assert.equal(page.pendingFrames(), 0); assert.equal(page.modal(), null);
    for (const [type,listeners] of page.context.document.listeners) if (type.startsWith('pointer')) assert.equal(listeners.size, 0);
    for (const listeners of view.viewport.listeners.values()) assert.equal(listeners.size, 0);
    for (const listeners of view.element.listeners.values()) assert.equal(listeners.size, 0);
});

function registeredLot(page, id, capacity) {
    vm.runInContext(`parkingData = [{id:${id},name:'第${id}駐車場',capacity:${capacity},spaces:Array.from({length:${capacity}},(_,i)=>({id:i+1}))}];`,page.context);
}
async function submitSearch(page, view, number) {
    view.searchNodes.input.value=String(number);
    await page.context.searchInteractiveMap(view);
    page.flushFrames();page.flushFrames();page.flushFrames();
}

for(const [id,capacity] of [[1,530],[2,205],[3,706],[4,78],[5,61],[7,104]]) {
    test(`integrated lot ${id}: search only locates, an already zoomed search pans, and the action uses shared registration`,async()=>{
        const page=screen({ok:true,json:async()=>[]},LayoutImage);
        registeredLot(page,id,capacity);
        await page.context.openInteractiveMap(id,`images/img${id}.jpg`);page.flushTimers();
        const view=mapView(page);let registrations=0;
        page.context.openEndTimeModal=()=>registrations++;
        await submitSearch(page,view,1);
        assert.equal(registrations,0);assert.equal(view.mode,'selection');
        assert.equal(view.searchHighlight['data-search-number'],'1');
        const scale=view.panzoom.scale,position=[...view.panzoom.position];
        await submitSearch(page,view,capacity);
        assert.ok(view.panzoom.scale>=scale);
        assert.notDeepEqual(view.panzoom.position,position);
        assert.equal(view.selectedNumber,capacity);
        assert.match(view.searchNodes.title.textContent,new RegExp(`${capacity}番`));
        assert.equal(view.searchNodes.result['data-space-state'],'available');
        assert.equal(view.searchNodes.action.hidden,false);
        view.searchNodes.action.dispatch('click');assert.equal(registrations,1);
        page.context.resetInteractiveMapOverview(view);
        page.context.constrainInteractiveMapPan(view);
        assert.equal(view.searchHighlight['data-search-number'],String(capacity));
        assert.equal(view.searchNodes.result.hidden,false);
        assert.equal(view.searchNodes.marker.hidden,false);
        assert.equal(view.mode,'overview');assert.equal(view.panzoom.scale,1);
        page.context.closeInteractiveMap();assert.equal(page.pendingFrames(),0);
    });
}

test('search results distinguish occupied and own spaces; only an explicit own action opens checkout',async()=>{
    const rows=[{lot_id:'2',spot_number:100,status:'occupied',end_time:'15:30'}];
    const page=screen({ok:true,json:async()=>rows},LayoutImage);registeredLot(page,2,205);
    await page.context.openInteractiveMap(2,'images/img2.jpg');page.flushTimers();const view=mapView(page);
    let checkouts=0,registrations=0;page.context.openCheckoutModal=()=>checkouts++;page.context.openEndTimeModal=()=>registrations++;
    await submitSearch(page,view,100);
    assert.equal(view.searchNodes.action.hidden,true);assert.match(view.searchNodes.state.textContent,/使用中.*15:30/);
    vm.runInContext('myParkingInfo={lot_id:2,space_id:100,estimated_end_time:"16:00"};',page.context);
    await submitSearch(page,view,100);
    assert.match(view.searchNodes.state.textContent,/自分の駐車枠.*16:00/);
    assert.equal(view.searchNodes.action.textContent,'出庫手続き');assert.equal(checkouts,0);
    view.searchNodes.action.dispatch('click');assert.equal(checkouts,1);assert.equal(registrations,0);
    const original=view.modal.querySelector('#spot-2-100');assert.equal(original.style.fill,'var(--map-own-fill)');
});

test('invalid input, unregistered numbers and missing coordinates have distinct inline failures without network or selection',async()=>{
    let requests=0;
    const page=screen(async()=>{requests++;return{ok:true,json:async()=>[]};},LayoutImage,[{id:1,polygon:[[10,10],[20,10],[20,20],[10,20]]}]);
    registeredLot(page,2,205);await page.context.openInteractiveMap(2,'images/img2.jpg');page.flushTimers();const view=mapView(page);
    for(const value of ['',0,-1,'1.5','128a',206,100]){
        await submitSearch(page,view,value);
        assert.equal(view.searchNodes.error.hidden,false);assert.equal(view.selectedNumber,null);
    }
    assert.match(view.searchNodes.error.textContent,/100番は存在しますが/);assert.equal(requests,1);
    view.searchNodes.input.value='206';view.searchNodes.form.dispatch('submit');
    assert.match(view.searchNodes.error.textContent,/第2駐車場に206番はありません/);
});

test('search fetch failure preserves safe old map, reports inline, and restores controls',async()=>{
    let fail=false;
    const page=screen(async()=>fail?{ok:false,json:async()=>({message:'Unavailable'})}:{ok:true,json:async()=>[]},LayoutImage);
    registeredLot(page,5,61);await page.context.openInteractiveMap(5,'images/img5.jpg');page.flushTimers();const view=mapView(page);
    fail=true;await submitSearch(page,view,1);
    assert.match(view.searchNodes.error.textContent,/空き情報を取得できません/);
    assert.equal(view.searchNodes.submit.disabled,false);assert.equal(view.searchNodes.input.readOnly,false);
    assert.equal(view.searchNodes.result.hidden,true);assert.equal(view.searchHighlight,null);
});

test('pending search rejects double submit and cannot leak into a later lot',async()=>{
    let pending=false,resolveRequest,calls=0;
    const page=screen(async()=>{calls++;if(pending)return new Promise(resolve=>resolveRequest=resolve);return{ok:true,json:async()=>[]};},LayoutImage);
    registeredLot(page,5,61);await page.context.openInteractiveMap(5,'images/img5.jpg');page.flushTimers();const old=mapView(page);
    pending=true;old.searchNodes.input.value='1';const searching=page.context.searchInteractiveMap(old);
    await Promise.resolve();assert.equal(old.searchPending,true);
    await page.context.searchInteractiveMap(old);assert.equal(calls,2);
    page.context.closeInteractiveMap();pending=false;
    registeredLot(page,4,78);await page.context.openInteractiveMap(4,'images/img4.jpg');page.flushTimers();
    resolveRequest({ok:true,json:async()=>[]});await searching;page.flushFrames();page.flushFrames();
    const current=mapView(page);assert.equal(current.lotId,'4');assert.equal(current.selectedNumber,null);
    await submitSearch(page,current,1);
    page.context.resetInteractiveMapOverview(current);page.flushFrames();
    assert.equal(current.selectedNumber,1);assert.equal(current.searchHighlight['data-search-number'],'1');
});

test('search highlight and result survive rotation, while composition Enter and field clicks cannot select bays',async()=>{
    const page=screen({ok:true,json:async()=>[]},LayoutImage);registeredLot(page,3,706);
    await page.context.openInteractiveMap(3,'images/img3.jpg');page.flushTimers();const view=mapView(page);
    await submitSearch(page,view,128);
    view.viewport.clientWidth=852;view.viewport.clientHeight=280;page.context.window.screen.orientation.type='landscape-primary';
    page.context.window.screen.orientation.dispatch('change');page.flushFrames();page.flushFrames();
    assert.equal(view.selectedNumber,128);assert.equal(view.searchHighlight['data-search-number'],'128');
    assert.equal(view.mode,'selection');
    let prevented=false;view.searchNodes.input.dispatch('keydown',{key:'Enter',isComposing:true,preventDefault(){prevented=true;}});
    assert.equal(prevented,true);
    let registrations=0;page.context.openEndTimeModal=()=>registrations++;
    view.searchNodes.input.dispatch('click');assert.equal(registrations,0);
    page.context.closeInteractiveMap();assert.equal(page.pendingFrames(),0);
});

test('keyboard viewport resize preserves searched position and its listener is removed on close',async()=>{
    const page=screen({ok:true,json:async()=>[]},LayoutImage);registeredLot(page,3,706);
    const vv={height:600,listeners:new Map(),addEventListener(name,fn){this.listeners.set(name,fn);},removeEventListener(name){this.listeners.delete(name);}};
    page.context.window.visualViewport=vv;
    await page.context.openInteractiveMap(3,'images/img3.jpg');page.flushTimers();page.flushFrames();const view=mapView(page);
    await submitSearch(page,view,128);const scale=view.panzoom.scale;
    view.searchNodes.input.dispatch('focus');vv.height=350;vv.listeners.get('resize')();page.flushFrames();
    assert.equal(view.modal.style['--map-visible-height'],'350px');assert.equal(view.selectedNumber,128);
    assert.equal(view.panzoom.scale,scale);
    view.searchNodes.input.dispatch('blur');vv.height=844;vv.listeners.get('resize')();page.flushFrames();
    assert.equal(view.selectedNumber,128);
    page.context.closeInteractiveMap();assert.equal(vv.listeners.size,0);assert.equal(page.pendingFrames(),0);
});

test('search halo compensates CSS zoom and keeps the blue own-space fill visible',async()=>{
    const page=screen({ok:true,json:async()=>[]},LayoutImage);registeredLot(page,5,61);
    vm.runInContext('myParkingInfo={lot_id:5,space_id:1};',page.context);
    await page.context.openInteractiveMap(5,'images/img5.jpg');page.flushTimers();const view=mapView(page);
    await submitSearch(page,view,1);
    const base=.3*Math.max(view.image.naturalWidth,view.image.naturalHeight)*view.fitScale/100;
    assert.ok(Math.abs(parseFloat(view.searchHighlight.style.strokeWidth)*view.panzoom.scale-base*view.panzoom.scale-6)<1e-8);
    view.panzoom.zoom(view.maxScale);view.element.dispatch('panzoomchange');
    assert.ok(Math.abs(parseFloat(view.searchHighlight.style.strokeWidth)*view.panzoom.scale-base*view.panzoom.scale-6)<1e-8);
    assert.equal(view.modal.querySelector('#spot-5-1').style.fill,'var(--map-own-fill)');
    assert.equal(view.modal.querySelector('#spot-5-1').style.stroke,'var(--map-own-fill)');
});

test('own position clears a pending number search and centers the blue spot without search UI', async () => {
    const rows = [
        { lot_id: '1', spot_number: 149, status: 'occupied' },
        { lot_id: '1', spot_number: 150, status: 'occupied' }
    ];
    const response = { ok: true, json: async () => rows };
    let pendingSignal, finishSearch, defer = false;
    const page = screen((url, options) => defer ? new Promise(resolve => {
        pendingSignal = options.signal;
        finishSearch = resolve;
    }) : response, LayoutImage);
    registeredLot(page, 1, 530);
    vm.runInContext('myParkingInfo = { lot_id: "1", space_id: 150 };', page.context);
    let checkouts = 0;
    page.context.openCheckoutModal = () => checkouts++;
    await page.context.openInteractiveMap(1, 'images/img1.jpg');
    page.flushTimers();
    const view = mapView(page), nodes = view.searchNodes;
    assert.equal(nodes.ownPosition.hidden, false);
    assert.equal(nodes.ownMarker.hidden, false);
    await submitSearch(page, view, 149);
    assert.equal(view.modal.querySelector('#spot-1-149').style.fill, 'rgba(231, 76, 60, 0.6)');
    assert.equal(view.modal.querySelector('#spot-1-151').style.fill, 'rgba(46, 204, 113, 0.4)');
    view.panzoom.zoom(view.maxScale);
    defer = true;
    nodes.input.value = '151';
    const pending = page.context.searchInteractiveMap(view);
    nodes.ownPosition.dispatch('click');
    assert.ok(pendingSignal.aborted);
    defer = false;
    finishSearch(response);
    await pending;
    page.flushFrames(); page.flushFrames(); page.flushFrames();
    assert.equal(view.panzoom.scale, view.maxScale);
    const expected = page.context.interactiveMapSpotFocus(view, 150);
    assert.deepEqual(view.panzoom.position, [expected.pan.x, expected.pan.y]);
    assert.equal(view.mode, 'selection');
    assert.equal(view.selectedNumber, null);
    assert.equal(nodes.input.value, '');
    assert.ok(nodes.result.hidden && nodes.action.hidden && nodes.marker.hidden);
    assert.equal(view.searchHighlight, null);
    assert.equal(checkouts, 0);

    await submitSearch(page, view, 150);
    page.context.resetInteractiveMapOverview(view);
    view.element.dispatch('panzoomchange');
    assert.ok(!nodes.ownMarker.hidden && !nodes.marker.hidden);
    assert.notDeepEqual([nodes.ownMarker.style.left, nodes.ownMarker.dataset.vertical],
        [nodes.marker.style.left, nodes.marker.dataset.vertical]);
    nodes.clearResult.dispatch('click');
    assert.ok(!nodes.ownMarker.hidden && nodes.marker.hidden);
    assert.equal(view.modal.querySelector('#spot-1-150').style.fill, 'var(--map-own-fill)');
    assert.equal(vm.runInContext('myParkingInfo.space_id', page.context), 150);
});

test('own position on another lot announces where the user parked and leaves the map and search in place', async () => {
    const rows = [{ lot_id: '2', spot_number: 150, status: 'occupied' }];
    let calls = 0;
    const page = screen(() => {
        calls++;
        return { ok: true, json: async () => rows };
    }, LayoutImage);
    vm.runInContext(`parkingData = [[1, 530], [2, 205]].map(([id, capacity]) => ({
        id, capacity, name: id === 1 ? '第一駐車場' : '第二駐車場', spaces: Array.from({length:capacity}, (_,i) => ({id:i+1}))
    })); myParkingInfo = { lot_id: "1", space_id: 150 };`, page.context);
    await page.context.openInteractiveMap(2, 'images/img2.jpg');
    page.flushTimers();
    const previous = mapView(page);
    await submitSearch(page, previous, 150);
    assert.equal(previous.modal.querySelector('#spot-2-150').style.fill, 'rgba(231, 76, 60, 0.6)');
    assert.ok(previous.searchNodes.ownMarker.hidden && !previous.searchNodes.ownPosition.hidden);
    const scale = previous.panzoom.scale, position = [...previous.panzoom.position];
    previous.searchNodes.ownPosition.dispatch('click');
    assert.equal(mapView(page), previous);
    assert.equal(previous.selectedNumber, 150);
    assert.equal(previous.panzoom.scale, scale);
    assert.deepEqual(previous.panzoom.position, position);
    assert.equal(calls, 2);
    assert.match(page.notifications.at(-1), /第一駐車場に駐車されています/);
    page.context.processLogout();
    assert.equal(page.modal(), null);
    assert.equal(vm.runInContext('myParkingInfo', page.context), null);
});

test('map refresh reloads live colors and the current result without moving the map', async () => {
    let rows = [], responseOK = true, calls = 0;
    const page = screen(() => {
        calls++;
        return { ok: responseOK, json: async () => rows };
    }, LayoutImage);
    registeredLot(page, 5, 61);
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    page.flushTimers();
    const view = mapView(page);
    const button = view.modal.querySelector('[data-map-action="refresh"]');
    const drained = () => new Promise(resolve => setImmediate(resolve));
    rows = [{ lot_id: '5', spot_number: 1, status: 'occupied' }];
    button.dispatch('click');
    button.dispatch('click');
    assert.equal(button.disabled, true);
    await drained();
    assert.equal(calls, 2);
    assert.equal(button.disabled, false);
    assert.equal(view.modal.querySelector('#spot-5-1').style.fill, 'rgba(231, 76, 60, 0.6)');
    assert.equal(view.panzoom.scale, 1);
    assert.equal(view.searchNodes.result.hidden, true);

    await submitSearch(page, view, 1);
    const scale = view.panzoom.scale, position = [...view.panzoom.position];
    rows = [];
    button.dispatch('click');
    await drained();
    assert.equal(view.modal.querySelector('#spot-5-1').style.fill, 'rgba(46, 204, 113, 0.4)');
    assert.equal(view.searchNodes.result['data-space-state'], 'available');
    assert.equal(view.selectedNumber, 1);
    assert.equal(view.panzoom.scale, scale);
    assert.deepEqual(view.panzoom.position, position);
    assert.match(page.notifications.at(-1), /空き状況を更新しました/);

    responseOK = false;
    button.dispatch('click');
    await drained();
    assert.match(page.notifications.at(-1), /空き状況を更新できませんでした/);
    assert.equal(view.searchNodes.result['data-space-state'], 'available');
    assert.equal(button.disabled, false);
});

test('an occupied bay opens departure details after zoom and refreshes without search or registration', async () => {
    let departure = '15:20', ok = true;
    const page = screen(() => ({
        ok, json: async () => [{ lot_id: '5', spot_number: 1, status: 'occupied', departure }]
    }), LayoutImage);
    registeredLot(page, 5, 61);
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    page.flushTimers();
    const view = mapView(page), nodes = view.searchNodes;
    let registers = 0, checkouts = 0;
    page.context.openEndTimeModal = () => registers++;
    page.context.openCheckoutModal = () => checkouts++;
    tapMap(page, clientSpot(view));
    assert.equal(nodes.result.hidden, true);
    const scale = view.panzoom.scale;
    tapMap(page, clientSpot(view), true);
    assert.equal(nodes.result.hidden, true);
    tapMap(page, clientSpot(view));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.result['aria-label'], '駐車枠の情報');
    assert.equal(nodes.title.textContent, '第5駐車場 1番');
    assert.match(nodes.state.textContent, /使用中.*15:20/);
    assert.equal(nodes.clearResult.textContent, '情報を閉じる');
    assert.equal(nodes.clearResult.hidden, false);
    assert.ok(nodes.action.hidden && nodes.marker.hidden);
    assert.equal(view.searchHighlight, null);
    assert.equal(view.selectedNumber, null);
    assert.equal(view.panzoom.scale, scale);
    assert.equal(registers + checkouts, 0);

    departure = '15:20（予定時刻超過）';
    page.flushTimers();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(nodes.state.textContent, /使用中.*予定時刻超過/);
    assert.equal(view.modal.querySelector('#spot-5-1').style.fill, 'rgba(231, 76, 60, 0.6)');

    ok = false;
    await page.context.refreshInteractiveMapStatus(view, true);
    assert.match(nodes.note.textContent, /前回の取得情報/);
    assert.match(nodes.state.textContent, /予定時刻超過/);
    ok = true;
    departure = '未定';
    await page.context.refreshInteractiveMapStatus(view, true);
    assert.match(nodes.state.textContent, /出庫予定：未定/);
    assert.equal(nodes.result['data-stale'], 'false');

    nodes.clearResult.dispatch('click');
    assert.equal(nodes.result.hidden, true);
    assert.equal(view.panzoom.scale, scale);
    tapMap(page, clientSpot(view, 2));
    assert.equal(registers, 1);
    vm.runInContext('myParkingInfo = { lot_id: "5", space_id: 1 };', page.context);
    tapMap(page, clientSpot(view));
    assert.equal(checkouts, 1);
});

test('closing the map aborts a manual refresh and ignores its late response', async () => {
    let signal, finishRefresh, defer = false;
    const page = screen((url, options) => defer ? new Promise(resolve => {
        signal = options.signal;
        finishRefresh = resolve;
    }) : { ok: true, json: async () => [] }, LayoutImage);
    await page.context.openInteractiveMap(5, 'images/img5.jpg');
    page.flushTimers();
    const view = mapView(page);
    defer = true;
    const pending = page.context.refreshInteractiveMapStatus(view, true);
    assert.equal(view.refreshButton.disabled, true);
    page.context.closeInteractiveMap();
    assert.equal(signal.aborted, true);
    finishRefresh({ ok: true, json: async () => [{ lot_id: '5', spot_number: 1, status: 'occupied' }] });
    await pending;
    assert.equal(page.modal(), null);
    assert.equal(vm.runInContext('latestMapStatus', page.context), null);
    assert.equal(page.pendingTimers(), 0);
    assert.equal(page.notifications.length, 0);
});

test('closing a map during opening aborts its status request without resurrecting the map', async () => {
    let resolveStatus, started;
    const requestStarted = new Promise(resolve => { started = resolve; });
    const page = screen((url, options) => new Promise(resolve => {
        resolveStatus = resolve;
        started(options.signal);
    }), LayoutImage);
    const opening = page.context.openInteractiveMap(2, 'images/img2.jpg');
    const signal = await requestStarted;
    page.context.closeInteractiveMap();
    assert.ok(signal.aborted);
    resolveStatus({ ok: false, json: async () => [] });
    await opening;
    assert.equal(page.modal(), null);
    assert.equal(page.notifications.length, 0);
});

test('search lays out its result panel before fitting the map and calculating edge movement',async()=>{
    const page=screen({ok:true,json:async()=>[]},LayoutImage);registeredLot(page,5,61);
    await page.context.openInteractiveMap(5,'images/img5.jpg');page.flushTimers();const view=mapView(page);
    Object.defineProperty(view.viewport,'clientHeight',{get(){return view.searchNodes.result.hidden?740:400;}});
    await submitSearch(page,view,1);
    const imageHeight=parseFloat(view.element.style.height);
    assert.ok(Math.abs(parseFloat(view.element.style.marginTop)-(400-imageHeight)/2)<1e-8);
    assert.equal(view.selectedNumber,1);assert.equal(view.searchNodes.result.hidden,false);
});

test('normal cards hide only the legacy entry while retaining both original click handlers',()=>{
    const page=screen();registeredLot(page,5,61);
    const created=[],factory=page.context.document.createElement;
    page.context.document.createElement=tag=>{const node=factory(tag);created.push({tag,node});return node;};
    const clone=factory('div');
    page.context.document.getElementById('parking-card-template').content={cloneNode:()=>clone};
    vm.runInContext('parkingData[0].available=60;parkingData[0].imageUrl="images/img5.jpg";',page.context);
    let numberLot,mapLot;page.context.showLotDetail=id=>numberLot=id;page.context.openInteractiveMap=id=>mapLot=id;
    page.context.renderParkingLots();
    const number=created.find(item=>item.node.className==='action-btn btn-number').node;
    const map=created.find(item=>item.node.className==='action-btn btn-map').node;
    assert.equal(number.hidden,true);assert.notEqual(map.hidden,true);
    number.onclick({stopPropagation(){}});map.onclick({stopPropagation(){}});
    assert.equal(numberLot,5);assert.equal(mapLot,5);
});

test('list cards use real availability, preserve the low boundary and sort full lots last', () => {
    const { context } = screen();
    const container = context.document.getElementById('parkingLots');
    const cards = [];
    container.appendChild = card => cards.push(card);
    context.document.getElementById('parking-card-template').content = { cloneNode: () => context.document.createElement('div') };
    vm.runInContext(`parkingData = [
        {id:2,capacity:205,available:0},{id:1,capacity:530,available:1},{id:3,capacity:706,available:1},
        {id:4,capacity:78,available:78},{id:5,capacity:200,available:41},{id:7,capacity:200,available:42},
        {id:9,capacity:0,available:0},{id:10,capacity:4,available:-1},{id:11,available:0},{id:12,capacity:4,available:5}
    ];`, context);
    context.renderParkingLots();
    const texts = selector => cards.map(card => card.querySelector(selector).textContent);
    assert.deepEqual(texts('.lot-status'), ['残りわずか','残りわずか','空きあり','残りわずか','空きあり',
        '空き状況不明','空き状況不明','空き状況不明','空き状況不明','満車']);
    assert.deepEqual(texts('.progress-label').slice(0,5), ['99.8% 使用中','99.9% 使用中','0% 使用中','79.5% 使用中','79.0% 使用中']);
    assert.equal(texts('.progress-label').at(-1), '100% 使用中');
    assert.equal(texts('.available-count')[5], '—');
    context.updateStats();
    for (const id of ['availableSpaces','totalSpaces','occupancyRate']) assert.equal(context.document.getElementById(id).textContent, '—');
});

test('lot cards and total show tenths without rounding a partly occupied lot to empty or full', () => {
    const { context } = screen();
    const get = id => context.document.getElementById(id);
    const cards = [];
    get('parkingLots').appendChild = card => cards.push(card);
    get('parking-card-template').content = { cloneNode: () => context.document.createElement('div') };

    for (const [capacity, available, label] of [
        [530, 530, '0%'], [530, 529, '0.2%'], [61, 60, '1.6%'], [530, 1, '99.8%'],
        [530, 0, '100%'], [5000, 4999, '0.1%'], [5000, 1, '99.9%']
    ]) {
        vm.runInContext(`parkingData = [{ id: 1, capacity: ${capacity}, available: ${available} }];`, context);
        context.renderParkingLots();
        context.updateStats();
        const card = cards.at(-1);
        assert.equal(card.querySelector('.progress-label').textContent, `${label} 使用中`);
        assert.equal(card.querySelector('.progress-bar').style.width, `${(capacity - available) / capacity * 100}%`);
        assert.equal(get('occupancyRate').textContent, label);
    }

    vm.runInContext('parkingData = [{ id: 1, capacity: 530, available: 529 }, { id: 5, capacity: 61, available: 60 }];', context);
    context.updateStats();
    assert.equal(get('occupancyRate').textContent, '0.3%'); // 全591枠のうち2枠が使用中。
});

test('list refresh updates departure summaries and distinguishes an API failure from zero departures', async () => {
    let responseOK = true;
    let next = '翌日 00:05', withinWindow = 2;
    const { context } = screen(() => ({ ok: responseOK, json: async () => [{
        id: 1, capacity: 530, available: 520, departureSummary: { next, withinWindow, windowMinutes: 30 }
    }] }));
    const get = id => context.document.getElementById(id);
    let card;
    get('parkingLots').appendChild = root => { card = root; };
    get('parkingLots').querySelectorAll = selector => card ? [card.querySelector(selector)] : [];
    get('parking-card-template').content = { cloneNode: () => context.document.createElement('div') };
    const departure = selector => card.querySelector('.lot-departures').querySelector(selector);
    await context.refreshParkingData();
    assert.match(departure('.departure-next').textContent, /翌日 00:05/);
    assert.match(departure('.departure-soon').textContent, /30分以内.*2台/);
    assert.equal(get('availableSpaces').textContent, 520);

    responseOK = false;
    await context.refreshParkingData();
    assert.match(departure('.departure-next').textContent, /取得できません/);
    assert.equal(departure('.departure-soon').hidden, true);
    assert.equal(get('availableSpaces').textContent, 520);

    responseOK = true;
    next = null;
    withinWindow = 0;
    await context.refreshParkingData();
    assert.equal(departure('.departure-next').textContent, '出庫予定情報なし');
    assert.match(departure('.departure-soon').textContent, /30分以内.*0台/);
    assert.equal(departure('.departure-soon').hidden, false);
});

test('parking elapsed time floors partial minutes and shows a dash for invalid or far-future timestamps', () => {
    const { context } = screen();
    const startTime = '2026-12-08T15:00:00.000Z';
    const start = Date.parse(startTime);
    let now = start;
    context.Date = class extends Date {
        static now() { return now; }
    };
    for (const [offset, expected] of [
        [-60_001, '—'], [-60_000, '0分'], [-500, '0分'], [0, '0分'], [30_000, '0分'],
        [59_000, '0分'], [59_999, '0分'], [60_000, '1分'], [330_000, '5分'], [(27 * 60 + 4) * 60_000, '27時間 4分']
    ]) {
        now = start + offset;
        assert.equal(context.getElapsedTime(startTime).trim(), expected, `elapsed difference: ${offset}ms`);
    }
    now = start + 60_000;
    assert.equal(context.getElapsedTime('2026-12-09T00:00:00+09:00').trim(), '1分');
    for (const invalid of [null, 0, '', '不正値', '2026-12-01T15:00:00', '2026-11-31T15:00:00Z', '2026-10-01T24:00:00Z']) {
        assert.equal(context.getElapsedTime(invalid).trim(), '—', String(invalid));
    }
});

test('both parking panel views show the elapsed time immediately after check-in, after refresh and after login', async () => {
    const startTime = '2026-12-08T15:00:00.000Z';
    const start = Date.parse(startTime);
    let now = start - 500;
    const parking = { lot_id: '1', space_id: 150, start_time: startTime, estimated_end_time: '15:30' };
    const user = { studentId: 'test-a', name: 'Test A' };
    const lots = [{ id: 1, name: '第一駐車場', capacity: 530, available: 529 }];
    const response = data => ({ ok: true, json: async () => data });
    let onFirstRefresh;
    const firstRefresh = new Promise(resolve => { onFirstRefresh = resolve; });
    let refreshCount = 0;
    const { context } = screen(url => {
        if (url === '/api/parking/checkin') return response(parking);
        if (url === '/api/login') return response({ user, myParkingInfo: parking });
        assert.equal(url, '/api/parking-data');
        if (++refreshCount === 1) return new Promise(resolve => { onFirstRefresh(resolve); });
        return response(lots);
    });
    context.Date = class extends Date {
        static now() { return now; }
    };
    context.renderParkingLots = () => {};
    context.document.querySelector = () => null;
    context.document.dispatch('DOMContentLoaded');
    const node = id => context.document.getElementById(id);
    const classes = new Set(['hidden']);
    node('myParkingStatus').classList = {
        add: value => classes.add(value),
        remove: value => classes.delete(value),
        toggle: value => classes.delete(value) || classes.add(value)
    };
    vm.runInContext("parkingData[0].name = '第一駐車場';", context);
    const verifyElapsed = expected => {
        assert.equal(node('widgetToggleText').textContent.split('経過').at(-1).trim(), expected);
        assert.equal(node('widgetDetailsContent').innerHTML.match(/経過時間: <strong>([^<]+)<\/strong>/)?.[1].trim(), expected);
    };

    const checkin = context.processSpaceCheckin(1, 150, '15:30');
    const finishRefresh = await Promise.race([firstRefresh, checkin.then(() => assert.fail('a list refresh did not follow check-in'))]);
    verifyElapsed('0分');
    context.toggleParkingStatus();
    assert.equal(classes.has('expanded'), true);
    verifyElapsed('0分');
    context.toggleParkingStatus();
    assert.equal(classes.has('expanded'), false);
    finishRefresh(response(lots));
    await checkin;

    now = start + 60_000;
    node('refreshParkingButton').dispatch('click');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(refreshCount, 2);
    verifyElapsed('1分');

    now = start + 330_000;
    context.processLogout();
    node('loginStudentId').value = user.studentId;
    node('loginPassword').value = 'test-password';
    await context.handleLogin({ preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(refreshCount, 3);
    verifyElapsed('5分');

    parking.start_time = null;
    node('refreshParkingButton').dispatch('click');
    await new Promise(resolve => setImmediate(resolve));
    verifyElapsed('—');
});

test('manual refresh blocks repeated requests and records time only on success', async () => {
    const requests = [];
    const { context } = screen((url, options) => new Promise(resolve => requests.push({ url, options, resolve })));
    context.renderParkingLots = () => {};
    const node = id => context.document.getElementById(id);
    const data = available => ({ ok: true, json: async () => [{ id: 1, capacity: 530, available }] });
    const first = context.refreshParkingData();
    await context.refreshParkingData();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/parking-data');
    assert.equal(requests[0].options.cache, 'no-store');
    assert.equal(node('refreshParkingButton').textContent, '更新中…');
    assert.equal(node('refreshParkingButton').disabled, true);
    requests[0].resolve(data(1)); await first;
    const firstTime = node('lastUpdated').datetime;
    assert.ok(firstTime);
    assert.equal(node('occupancyRate').textContent, '99.8%');
    context.refreshUI();
    assert.equal(node('lastUpdated').datetime, firstTime);
    const failed = context.refreshParkingData();
    requests[1].resolve({ ok: false }); await failed;
    assert.equal(node('availableSpaces').textContent, 1);
    assert.equal(node('lastUpdated').datetime, firstTime);
    assert.match(node('parkingRefreshMessage').textContent, /前回の取得情報/);
    assert.equal(node('refreshParkingButton').disabled, false);
    const retry = context.refreshParkingData();
    await new Promise(resolve => setTimeout(resolve, 5));
    requests[2].resolve(data(3)); await retry;
    assert.equal(node('availableSpaces').textContent, 3);
    assert.ok(node('lastUpdated').datetime > firstTime);
    assert.equal(node('parkingRefreshMessage').hidden, true);
});

test('older list responses cannot replace a newer fetch or update a logged-out screen', async () => {
    const requests = [];
    const { context } = screen(() => new Promise(resolve => requests.push(resolve)));
    context.renderParkingLots = () => {};
    const data = available => ({ ok: true, json: async () => [{ id: 1, capacity: 530, available }] });
    const old = context.refreshParkingData();
    const newer = context.refreshParkingData(true);
    requests[1](data(4)); await newer;
    requests[0](data(1)); await old;
    const node = id => context.document.getElementById(id);
    assert.equal(node('availableSpaces').textContent, 4);
    const lastTime = node('lastUpdated').datetime;
    const pending = context.refreshParkingData();
    vm.runInContext('currentUser = null;', context);
    requests[2](data(5)); await pending;
    assert.equal(node('availableSpaces').textContent, 4);
    assert.equal(node('lastUpdated').datetime, lastTime);
});

test('overview during a delayed search preserves the result when it arrives without recentering',async()=>{
    let deferred=false,resolveResponse;
    const page=screen(async()=>deferred?new Promise(resolve=>resolveResponse=resolve):{ok:true,json:async()=>[]},LayoutImage);
    registeredLot(page,2,205);await page.context.openInteractiveMap(2,'images/img2.jpg');page.flushTimers();const view=mapView(page);
    deferred=true;view.searchNodes.input.value='100';const pending=page.context.searchInteractiveMap(view);await Promise.resolve();
    page.context.resetInteractiveMapOverview(view);resolveResponse({ok:true,json:async()=>[]});await pending;
    page.flushFrames();page.flushFrames();assert.equal(view.selectedNumber,100);assert.ok(view.searchHighlight);
    assert.equal(view.mode,'overview');assert.equal(view.panzoom.scale,1);
    deferred=false;await submitSearch(page,view,128);assert.equal(view.selectedNumber,128);
});

test('invalid input keeps the last result and its status is refreshed without another search',async()=>{
    let rows=[];
    const page=screen(async()=>({ok:true,json:async()=>rows}),LayoutImage);
    registeredLot(page,1,530);await page.context.openInteractiveMap(1,'images/img1.jpg');page.flushTimers();
    const view=mapView(page);
    await submitSearch(page,view,150);
    page.context.resetInteractiveMapOverview(view);
    await submitSearch(page,view,999);
    assert.equal(view.selectedNumber,150);
    assert.match(view.searchNodes.title.textContent,/150番/);
    assert.match(view.searchNodes.error.textContent,/999番はありません/);
    rows=[{lot_id:'1',spot_number:150,status:'occupied',end_time:'15:30'}];
    page.flushTimers();
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(view.searchNodes.state.textContent,/使用中.*15:30/);
    assert.equal(view.searchNodes.action.hidden,true);
    assert.equal(view.panzoom.scale,1);
    page.context.closeInteractiveMap();assert.equal(page.pendingTimers(),0);
});

test('clear cancels a pending search without changing the zoom, mode or map center after card resize', async () => {
    let deferred=false, resolveResponse;
    const page=screen(async()=>deferred?new Promise(resolve=>resolveResponse=resolve):{ok:true,json:async()=>[]},LayoutImage);
    registeredLot(page,1,530);await page.context.openInteractiveMap(1,'images/img1.jpg');page.flushTimers();
    const view=mapView(page);
    Object.defineProperty(view.viewport,'clientHeight',{get:()=>view.searchNodes.result.hidden?320:250});
    await submitSearch(page,view,150);
    view.panzoom.pan(15, 8);
    const {x,y}=view.panzoom.getPan(), fit=view.fitScale, scale=view.panzoom.getScale();
    deferred=true; view.searchNodes.input.value='151'; const pending=page.context.searchInteractiveMap(view);
    view.modal.querySelector('.map-search-clear-result').dispatch('click');
    resolveResponse({ok:true,json:async()=>[]}); await pending; page.flushFrames(); page.flushFrames();
    assert.equal(view.searchNodes.input.value,'');
    assert.equal(view.searchNodes.result.hidden,true);
    assert.equal(view.searchNodes.marker.hidden,true);
    assert.equal(view.searchNodes.error.hidden,true);
    assert.equal(view.selectedNumber,null);
    assert.equal(view.searchHighlight,null);
    assert.equal(view.mode,'selection');
    assert.equal(view.panzoom.getScale(),scale);
    const pan=view.panzoom.getPan();
    assert.ok(Math.abs(pan.x/view.fitScale-x/fit)<1e-8 && Math.abs(pan.y/view.fitScale-y/fit)<1e-8);
    deferred=false; await submitSearch(page,view,151); assert.equal(view.selectedNumber,151);
});

test('clear buttons depend on digits, including before search and when a number does not exist', async () => {
    const page = screen({ ok: true, json: async () => [] }, LayoutImage);
    registeredLot(page, 1, 530);
    await page.context.openInteractiveMap(1, 'images/img1.jpg'); page.flushTimers();
    const view = mapView(page), { input, error, clearInput, clearResult } = view.searchNodes;
    assert.ok(clearInput.hidden && clearResult.hidden);
    await submitSearch(page, view, '');
    assert.equal(error.textContent, '駐車枠番号を入力してください。');
    assert.ok(clearInput.hidden && clearResult.hidden);
    for (const [value, hidden] of [['　 ', true], ['abc', true], ['１２８', false], ['999', false]]) {
        input.value = value; input.dispatch('input');
        assert.equal(clearInput.hidden, hidden);
        assert.equal(clearResult.hidden, true);
    }
    await submitSearch(page, view, 999);
    assert.match(error.textContent, /999番はありません/);
    assert.equal(clearInput.hidden, false);
    await submitSearch(page, view, 150);
    page.context.resetInteractiveMapOverview(view);
    assert.equal(input.value, '150');
    assert.ok(clearInput.hidden && !clearResult.hidden);
});

test('manually removing the digits clears results and preserves the map', async () => {
    const page = screen({ ok: true, json: async () => [] }, LayoutImage);
    registeredLot(page, 1, 530);
    await page.context.openInteractiveMap(1, 'images/img1.jpg'); page.flushTimers();
    const view = mapView(page), nodes = view.searchNodes;
    await submitSearch(page, view, 150);
    const { mode } = view, scale = view.panzoom.getScale(), pan = view.panzoom.getPan();
    nodes.input.value = ''; nodes.input.dispatch('input');
    assert.equal(view.selectedNumber, null);
    assert.equal(view.searchHighlight, null);
    assert.ok(nodes.marker.hidden && nodes.result.hidden && nodes.clearInput.hidden && nodes.clearResult.hidden);
    assert.equal(view.mode, mode);
    assert.equal(view.panzoom.getScale(), scale);
    assert.deepEqual(view.panzoom.getPan(), pan);
});

test('deleting the input during an editable pending search aborts it and ignores the late response', async () => {
    let resolvePending, signal, defer = false;
    const page = screen(async (url, options) => {
        if (defer && resolvePending === undefined && options?.signal) {
            signal = options.signal;
            return new Promise(resolve => { resolvePending = resolve; });
        }
        return { ok: true, json: async () => [] };
    }, LayoutImage);
    registeredLot(page, 1, 530);
    await page.context.openInteractiveMap(1, 'images/img1.jpg'); page.flushTimers();
    defer = true;
    const view = mapView(page), nodes = view.searchNodes;
    nodes.input.value = '150';
    const pending = page.context.searchInteractiveMap(view);
    assert.ok(view.searchPending && !nodes.input.readOnly && !nodes.clearInput.hidden);
    nodes.input.value = ''; nodes.input.dispatch('input');
    assert.ok(signal.aborted && !view.searchPending && !nodes.submit.disabled);
    resolvePending({ ok: true, json: async () => [] });
    await pending; page.flushFrames(); page.flushFrames();
    assert.equal(view.selectedNumber, null);
    assert.equal(view.searchHighlight, null);
    assert.ok(nodes.result.hidden && nodes.clearInput.hidden && nodes.clearResult.hidden);
});
