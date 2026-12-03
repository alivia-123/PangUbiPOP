const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'pangubipop.db');

// Inisialisasi SQLite Database
const db = new DatabaseSync(DB_PATH);
db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS orders (
        invoice TEXT PRIMARY KEY,
        id TEXT NOT NULL,
        source TEXT NOT NULL,
        name TEXT NOT NULL,
        whatsapp TEXT NOT NULL,
        address TEXT NOT NULL,
        notes TEXT NOT NULL,
        payment TEXT NOT NULL,
        cash_received INTEGER DEFAULT 0,
        cash_change INTEGER DEFAULT 0,
        items_json TEXT NOT NULL,
        total INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT,
        time_display TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
`);

const DEFAULT_SETTINGS = {
    storeName: 'PangUbiPop',
    storeTagline: 'Camilan Gurih & Manis',
    storePhone: '088299702438',
    storeAddress: 'Kampus SB, Bogor',
    cashierPin: '1234',
    soundAlert: true
};

// Pastikan pengaturan default tersedia di SQLite
const existingSettingsRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('app_settings');
if (!existingSettingsRow) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('app_settings', JSON.stringify(DEFAULT_SETTINGS));
}

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
};

// Klien SSE untuk notifikasi real-time lintas browser & perangkat
const sseClients = new Set();

function broadcastEvent(type, data) {
    const payload = `data: ${JSON.stringify({ type, data, timestamp: Date.now() })}\n\n`;
    for (const res of sseClients) {
        try {
            res.write(payload);
        } catch (e) {
            sseClients.delete(res);
        }
    }
}

function setCorsHeaders(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res, statusCode, data) {
    setCorsHeaders(res);
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

function parseJsonBody(req) {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', chunk => {
            body += chunk;
            if (body.length > 5 * 1024 * 1024) {
                reject(new Error('Payload terlalu besar'));
            }
        });
        req.on('end', () => {
            if (!body) return resolve({});
            try {
                resolve(JSON.parse(body));
            } catch (e) {
                reject(new Error('Format JSON tidak valid'));
            }
        });
        req.on('error', reject);
    });
}

function rowToOrder(row) {
    let items = [];
    try {
        items = JSON.parse(row.items_json || '[]');
    } catch (e) {
        items = [];
    }
    return {
        id: row.id,
        invoice: row.invoice,
        source: row.source,
        name: row.name,
        whatsapp: row.whatsapp,
        address: row.address,
        notes: row.notes,
        payment: row.payment,
        cashReceived: Number(row.cash_received) || 0,
        cashChange: Number(row.cash_change) || 0,
        items,
        total: Number(row.total) || 0,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at || undefined,
        time: row.time_display
    };
}

function normalizeIncomingOrder(order) {
    const invoice = String(order.invoice || order.id || `POP-${Math.floor(1000 + Math.random() * 9000)}`);
    const id = String(order.id || invoice);
    const createdAt = order.createdAt || new Date().toISOString();
    const time = order.time || new Date(createdAt).toLocaleString('id-ID');
    const status = order.status || 'Baru';
    const address = order.address || 'Take Away / Ambil Langsung';
    const source = order.source || (address.includes('Kamis') ? 'Online (Web)' : 'Kasir (Walk-in)');
    const total = typeof order.total === 'number'
        ? order.total
        : parseInt(String(order.total || 0).replace(/\D/g, ''), 10) || 0;

    return {
        id,
        invoice,
        source,
        name: order.name || 'Pelanggan Walk-in',
        whatsapp: order.whatsapp || '-',
        address,
        notes: order.notes || '-',
        payment: order.payment || 'Tunai (Cash)',
        cashReceived: Number(order.cashReceived) || 0,
        cashChange: Number(order.cashChange) || 0,
        items: Array.isArray(order.items) ? order.items : [],
        total,
        status,
        createdAt,
        updatedAt: order.updatedAt || null,
        time
    };
}

function upsertOrder(order) {
    const o = normalizeIncomingOrder(order);
    db.prepare(`
        INSERT INTO orders (
            invoice, id, source, name, whatsapp, address, notes, payment,
            cash_received, cash_change, items_json, total, status, created_at, updated_at, time_display
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(invoice) DO UPDATE SET
            source = excluded.source,
            name = excluded.name,
            whatsapp = excluded.whatsapp,
            address = excluded.address,
            notes = excluded.notes,
            payment = excluded.payment,
            cash_received = excluded.cash_received,
            cash_change = excluded.cash_change,
            items_json = excluded.items_json,
            total = excluded.total,
            status = excluded.status,
            updated_at = excluded.updated_at,
            time_display = excluded.time_display
    `).run(
        o.invoice,
        o.id,
        o.source,
        o.name,
        o.whatsapp,
        o.address,
        o.notes,
        o.payment,
        o.cashReceived,
        o.cashChange,
        JSON.stringify(o.items),
        o.total,
        o.status,
        o.createdAt,
        o.updatedAt,
        o.time
    );
    return o;
}

function getAllOrders() {
    const rows = db.prepare('SELECT * FROM orders ORDER BY datetime(created_at) DESC, rowid DESC').all();
    return rows.map(rowToOrder);
}

function getSettings() {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('app_settings');
    if (!row) return { ...DEFAULT_SETTINGS };
    try {
        return { ...DEFAULT_SETTINGS, ...JSON.parse(row.value) };
    } catch (e) {
        return { ...DEFAULT_SETTINGS };
    }
}

async function handleApiRequest(req, res, pathname) {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        res.writeHead(204);
        return res.end();
    }

    // SSE real-time stream
    if (pathname === '/api/events' && req.method === 'GET') {
        setCorsHeaders(res);
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive'
        });
        res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: Date.now() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
    }

    if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, database: 'sqlite', ordersCount: getAllOrders().length });
    }

    if (pathname === '/api/orders' && req.method === 'GET') {
        return sendJson(res, 200, { orders: getAllOrders() });
    }

    if (pathname === '/api/orders' && req.method === 'POST') {
        try {
            const body = await parseJsonBody(req);
            const saved = upsertOrder(body);
            broadcastEvent('order_added', saved);
            return sendJson(res, 201, { ok: true, order: saved });
        } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
        }
    }

    if (pathname === '/api/orders/import' && req.method === 'POST') {
        try {
            const body = await parseJsonBody(req);
            const imported = Array.isArray(body.orders) ? body.orders : [];
            const merge = body.merge !== false;

            if (!merge) {
                db.exec('DELETE FROM orders');
            }
            for (const item of imported) {
                upsertOrder(item);
            }
            const all = getAllOrders();
            broadcastEvent('database_imported', { count: all.length });
            return sendJson(res, 200, { ok: true, count: all.length, orders: all });
        } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
        }
    }

    if (pathname === '/api/orders' && req.method === 'DELETE') {
        db.exec('DELETE FROM orders');
        broadcastEvent('database_reset', null);
        return sendJson(res, 200, { ok: true });
    }

    const orderMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
    if (orderMatch) {
        const invoice = decodeURIComponent(orderMatch[1]);

        if (req.method === 'PATCH' || req.method === 'PUT') {
            try {
                const body = await parseJsonBody(req);
                const existing = db.prepare('SELECT * FROM orders WHERE invoice = ? OR id = ?').get(invoice, invoice);
                if (!existing) {
                    return sendJson(res, 404, { ok: false, error: 'Pesanan tidak ditemukan' });
                }
                const updatedAt = new Date().toISOString();
                const newStatus = body.status || existing.status;
                db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE invoice = ?')
                    .run(newStatus, updatedAt, existing.invoice);
                const updated = rowToOrder(db.prepare('SELECT * FROM orders WHERE invoice = ?').get(existing.invoice));
                broadcastEvent('order_updated', updated);
                return sendJson(res, 200, { ok: true, order: updated });
            } catch (err) {
                return sendJson(res, 400, { ok: false, error: err.message });
            }
        }

        if (req.method === 'DELETE') {
            const info = db.prepare('DELETE FROM orders WHERE invoice = ? OR id = ?').run(invoice, invoice);
            if (info.changes > 0) {
                broadcastEvent('order_deleted', { invoice });
                return sendJson(res, 200, { ok: true });
            }
            return sendJson(res, 404, { ok: false, error: 'Pesanan tidak ditemukan' });
        }
    }

    if (pathname === '/api/settings' && req.method === 'GET') {
        return sendJson(res, 200, { settings: getSettings() });
    }

    if (pathname === '/api/settings' && (req.method === 'PUT' || req.method === 'POST')) {
        try {
            const body = await parseJsonBody(req);
            const updated = { ...getSettings(), ...body };
            db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
                .run('app_settings', JSON.stringify(updated));
            broadcastEvent('settings_updated', updated);
            return sendJson(res, 200, { ok: true, settings: updated });
        } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
        }
    }

    return sendJson(res, 404, { ok: false, error: 'Endpoint API tidak ditemukan' });
}

const server = http.createServer((req, res) => {
    const pathname = decodeURI(req.url.split('?')[0]);

    if (pathname.startsWith('/api/')) {
        return handleApiRequest(req, res, pathname);
    }

    let reqPath = pathname;
    if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

    // Lindungi file database SQLite dan server.js dari akses publik langsung
    const normalizedPath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
    const lowerName = path.basename(normalizedPath).toLowerCase();
    if (lowerName.endsWith('.db') || lowerName.endsWith('.db-wal') || lowerName.endsWith('.db-shm') || lowerName === 'server.js') {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('403 Forbidden');
    }

    const filePath = path.join(__dirname, normalizedPath);

    fs.stat(filePath, (err, stats) => {
        if (err || !stats.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('404 Not Found');
        }
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        fs.createReadStream(filePath).pipe(res);
    });
});

function getLocalNetworkIPs() {
    const nets = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(nets)) {
        for (const net of nets[name]) {
            if (net.family === 'IPv4' && !net.internal) {
                ips.push(net.address);
            }
        }
    }
    return ips;
}

server.listen(PORT, '0.0.0.0', () => {
    console.log(`PangUbiPOP server is running at http://localhost:${PORT}`);
    console.log(`Database SQLite: ${DB_PATH}`);
    console.log(`Menu Pembeli:    http://localhost:${PORT}/index.html`);
    console.log(`Mode Kasir:      http://localhost:${PORT}/kasir.html`);
    const ips = getLocalNetworkIPs();
    for (const ip of ips) {
        console.log(`Akses Wi-Fi/LAN: http://${ip}:${PORT}/index.html`);
    }
});
