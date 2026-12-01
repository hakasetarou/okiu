const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { accounts, mountMockParkingApi } = require('../tests/helpers/mock-parking-api.cjs');

const port = 5180;
const publicDir = path.resolve(__dirname, '../public');
const panzoomFile = path.resolve(__dirname, '../tests/vendor/panzoom-4.5.1/panzoom.min.js');
const panzoomCdn = 'https://unpkg.com/@panzoom/panzoom@4.5.1/dist/panzoom.min.js';

function findLanInterface(requestedIp, interfaces) {
    const candidates = Object.entries(interfaces).flatMap(([name, addresses]) => addresses
        .filter(item => item.family === 'IPv4' && !item.internal && item.cidr &&
            /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(item.address))
        .map(item => ({ ...item, name })));
    if (requestedIp) {
        const selected = candidates.find(item => item.address === requestedIp);
        if (selected) return selected;
    } else if (candidates.length === 1) {
        return candidates[0];
    }
    const options = candidates.map(item => `${item.name}: ${item.address}`).join('、') || 'なし';
    throw new Error(`LAN用IPv4を選べません。候補: ${options}。Wi-Fi側のIPを npm.cmd run preview:lan -- <IPv4> で指定してください。`);
}

function start(args) {
    if (args.length && (args[0] !== '--lan' || args.length > 2)) {
        throw new Error('使い方: npm.cmd run preview または npm.cmd run preview:lan -- <IPv4>');
    }
    const lan = args[0] === '--lan' ? findLanInterface(args[1], os.networkInterfaces()) : null;
    const host = lan?.address || '127.0.0.1';
    const allowedHosts = new Set([`${host}:${port}`]);
    const subnet = new net.BlockList();
    if (lan) subnet.addSubnet(host, Number(lan.cidr.split('/')[1]), 'ipv4');
    else allowedHosts.add(`localhost:${port}`);

    // 起動時に不足が分かるようにし、端末から外部CDNを取りにいかない。
    fs.accessSync(panzoomFile, fs.constants.R_OK);
    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        const requestHost = req.get('Host');
        if (!allowedHosts.has(requestHost) || (lan && !subnet.check(req.socket.remoteAddress, 'ipv4'))) {
            return res.status(403).send('起動時に表示したURLで、同じネットワークから開いてください。');
        }
        if (req.method === 'POST') {
            const origin = req.get('Origin');
            if ((origin && origin !== `http://${requestHost}`) || !req.is('application/json')) {
                return res.status(403).json({ message: '確認画面から操作してください。' });
            }
        }
        next();
    });

    mountMockParkingApi(app);
    app.get('/panzoom.js', (req, res) => res.type('js').sendFile(panzoomFile, { cacheControl: false }));
    app.get(['/', '/index.html'], async (req, res) => {
        const html = await fs.promises.readFile(path.join(publicDir, 'index.html'), 'utf8');
        res.type('html').send(html.replace(panzoomCdn, '/panzoom.js')
            .replace('<title>', '<title>【確認用】')
            .replace('ログインまたは新規登録をしてください', 'スマホ確認用（DB未接続）・テスト用アカウントでログイン'));
    });
    app.use(express.static(publicDir, { cacheControl: false, etag: false, lastModified: false, index: false }));

    const server = app.listen(port, host, () => {
        console.log(`スマホ確認用（DB未接続）: http://${host}:${port}/`);
        if (lan) console.log(`接続先: ${lan.name}。スマホを同じ家庭内Wi-Fiに接続してください。`);
        console.log(`学籍番号: ${accounts.studentId} / 確認用パスワード: ${accounts.password}`);
        console.log('停止: Ctrl+C。模擬の駐車状態はサーバー停止時に消えます。');
    });
    server.on('error', error => {
        console.error(error.code === 'EADDRINUSE'
            ? `ポート${port}は使用中です。起動済みの確認サーバーを停止してください。` : error.message);
        process.exitCode = 1;
    });
}

try {
    start(process.argv.slice(2));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
