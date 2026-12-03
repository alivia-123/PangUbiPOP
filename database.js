/**
 * PangUbiPOP - Database Management Module (Hybrid SQLite Server + LocalStorage)
 * Mengelola penyimpanan pesanan lintas browser/website melalui API Server SQLite
 * dengan cache lokal & fallback offline otomatis.
 */

const PangUbiDB = (function () {
    const STORAGE_KEY_ORDERS = "pangubipop_orders";
    const STORAGE_KEY_SETTINGS = "pangubipop_settings";
    const STORAGE_KEY_SERVER_URL = "pangubipop_server_url";
    const STORAGE_KEY_MIGRATED = "pangubipop_migrated_to_server";

    const DEFAULT_SETTINGS = {
        storeName: "PangUbiPop",
        storeTagline: "Camilan Gurih & Manis",
        storePhone: "088299702438",
        storeAddress: "Kampus SB, Bogor",
        cashierPin: "1234",
        soundAlert: true
    };

    // State sinkronisasi server
    let activeApiBase = null;
    let isConnected = false;
    let eventSource = null;
    let pollTimer = null;
    let initPromise = null;

    // Cache in-memory agar pemanggilan sinkron selalu cepat
    let cachedOrders = readLocalOrders();
    let cachedSettings = readLocalSettings();

    // BroadcastChannel untuk notifikasi real-time antar-tab pada origin yang sama
    let broadcastChannel = null;
    try {
        if (typeof BroadcastChannel !== "undefined") {
            broadcastChannel = new BroadcastChannel("pangubipop_db_channel");
        }
    } catch (e) {
        console.warn("BroadcastChannel tidak didukung di browser ini.", e);
    }

    function notifyChange(type, data) {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
            window.dispatchEvent(new CustomEvent("pangubipop_db_changed", {
                detail: { type, data }
            }));
        }

        if (broadcastChannel) {
            try {
                broadcastChannel.postMessage({ type, data, timestamp: Date.now() });
            } catch (e) {
                console.error("Gagal broadcast:", e);
            }
        }
    }

    function setConnectionState(connected, apiBase) {
        const changed = isConnected !== connected || activeApiBase !== apiBase;
        isConnected = connected;
        activeApiBase = apiBase || null;
        if (changed && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
            window.dispatchEvent(new CustomEvent("pangubipop_connection_changed", {
                detail: { connected: isConnected, serverUrl: activeApiBase }
            }));
        }
    }

        function readLocalOrders() {
            try {
                const raw = localStorage.getItem(STORAGE_KEY_ORDERS);
                if (!raw) return [];
                const list = JSON.parse(raw);
                if (!Array.isArray(list)) return [];
                return list.map(normalizeOrder).filter(Boolean);
            } catch (e) {
                return [];
            }
        }

        function writeLocalOrders(orders) {
            try {
                localStorage.setItem(STORAGE_KEY_ORDERS, JSON.stringify(orders));
            } catch (e) {
                console.error("Gagal menyimpan ke localStorage:", e);
            }
        }

        function readLocalSettings() {
            try {
                const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
                if (!raw) return { ...DEFAULT_SETTINGS };
                return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
            } catch (e) {
                return { ...DEFAULT_SETTINGS };
            }
        }

        function writeLocalSettings(settings) {
            try {
                localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
            } catch (e) {
                console.error("Gagal menyimpan settings ke localStorage:", e);
            }
        }

        function cleanBaseUrl(url) {
            if (!url || typeof url !== "string") return "";
            return url.trim().replace(/\/+$/, "");
        }

        function getCandidateServerUrls() {
            const candidates = [];

            // 1. Cek query string ?api=...
            try {
                if (typeof window !== "undefined" && window.location && window.location.search) {
                    const params = new URLSearchParams(window.location.search);
                    const apiParam = cleanBaseUrl(params.get("api"));
                    if (apiParam) {
                        localStorage.setItem(STORAGE_KEY_SERVER_URL, apiParam);
                        candidates.push(apiParam);
                    }
                }
            } catch (e) { }

            // 2. Cek konfigurasi URL server tersimpan
            try {
                const saved = cleanBaseUrl(localStorage.getItem(STORAGE_KEY_SERVER_URL));
                if (saved && !candidates.includes(saved)) {
                    candidates.push(saved);
                }
            } catch (e) { }

            // 3. Origin halaman saat ini (jika http/https)
            try {
                if (typeof window !== "undefined" && window.location && /^https?:$/.test(window.location.protocol)) {
                    const origin = cleanBaseUrl(window.location.origin);
                    if (origin && !candidates.includes(origin)) {
                        candidates.push(origin);
                    }
                }
            } catch (e) { }

            // 4. Fallback ke server lokal default (untuk akses dari file://, Live Server port lain, atau website lain)
            const fallbacks = ["http://localhost:3000", "http://127.0.0.1:3000"];
            fallbacks.forEach(fb => {
                if (!candidates.includes(fb)) candidates.push(fb);
            });

            return candidates;
        }

        async function fetchWithTimeout(url, options = {}, timeoutMs = 3000) {
            const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
            try {
                const res = await fetch(url, {
                    ...options,
                    signal: controller ? controller.signal : undefined
                });
                return res;
            } finally {
                if (timer) clearTimeout(timer);
            }
        }

        async function discoverServer() {
            if (typeof fetch !== "function") return null;
            const candidates = getCandidateServerUrls();

            for (const base of candidates) {
                try {
                    const res = await fetchWithTimeout(`${base}/api/health`, { method: "GET" }, 2500);
                    if (res.ok) {
                        const data = await res.json();
                        if (data && data.ok) {
                            setConnectionState(true, base);
                            return base;
                        }
                    }
                } catch (e) {
                    // Lanjut ke kandidat berikutnya
                }
            }

            setConnectionState(false, null);
            return null;
        }

        async function ensureApiBase() {
            if (activeApiBase && isConnected) return activeApiBase;
            return await discoverServer();
        }

        /**
         * Inisialisasi koneksi ke server SQLite dan muat data terbaru
         */
        function init() {
            if (initPromise) return initPromise;

            initPromise = (async () => {
                const base = await discoverServer();
                if (base) {
                    await syncFromServer(true);
                    connectEventStream(base);
                }
                startBackgroundPoll();
                return isConnected;
            })();

            return initPromise;
        }

        async function syncFromServer(isInitial = false) {
            try {
                const base = await ensureApiBase();
                if (!base) return false;

                const [ordersRes, settingsRes] = await Promise.all([
                    fetchWithTimeout(`${base}/api/orders`, { method: "GET" }, 4000),
                    fetchWithTimeout(`${base}/api/settings`, { method: "GET" }, 4000)
                ]);

                if (ordersRes.ok) {
                    const data = await ordersRes.json();
                    let serverOrders = Array.isArray(data.orders) ? data.orders.map(normalizeOrder).filter(Boolean) : [];

                    // Migrasi otomatis data lama dari localStorage ke server jika server masih kosong
                    if (isInitial && serverOrders.length === 0 && !localStorage.getItem(STORAGE_KEY_MIGRATED)) {
                        const localExisting = readLocalOrders();
                        if (localExisting.length > 0) {
                            const impRes = await fetchWithTimeout(`${base}/api/orders/import`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ orders: localExisting, merge: true })
                            }, 5000);
                            if (impRes.ok) {
                                const impData = await impRes.json();
                                serverOrders = Array.isArray(impData.orders)
                                    ? impData.orders.map(normalizeOrder).filter(Boolean)
                                    : localExisting;
                            }
                        }
                        localStorage.setItem(STORAGE_KEY_MIGRATED, "true");
                    }

                    const prevJson = JSON.stringify(cachedOrders);
                    const nextJson = JSON.stringify(serverOrders);
                    cachedOrders = serverOrders;
                    writeLocalOrders(cachedOrders);

                    if (isInitial || prevJson !== nextJson) {
                        notifyChange("sync_complete", { count: cachedOrders.length });
                    }
                }

                if (settingsRes.ok) {
                    const sData = await settingsRes.json();
                    if (sData && sData.settings) {
                        cachedSettings = { ...DEFAULT_SETTINGS, ...sData.settings };
                        writeLocalSettings(cachedSettings);
                    }
                }

                setConnectionState(true, base);
                return true;
            } catch (e) {
                console.warn("Gagal sinkronisasi dari server:", e.message);
                setConnectionState(false, activeApiBase);
                return false;
            }
        }

        function connectEventStream(base) {
            if (typeof EventSource === "undefined" || !base) return;
            if (eventSource) {
                try { eventSource.close(); } catch (e) { }
                eventSource = null;
            }

            try {
                eventSource = new EventSource(`${base}/api/events`);
                eventSource.onmessage = function (ev) {
                    try {
                        const msg = JSON.parse(ev.data);
                        if (!msg || msg.type === "connected") return;
                        applyServerEvent(msg.type, msg.data);
                    } catch (e) {
                        console.warn("Gagal memproses event server:", e);
                    }
                };
                eventSource.onerror = function () {
                    // Biarkan EventSource auto-reconnect; polling cadangan tetap berjalan
                };
            } catch (e) {
                console.warn("EventSource gagal dimulai:", e);
            }
        }

        function applyServerEvent(type, data) {
            if (type === "order_added" && data) {
                const normalized = normalizeOrder(data);
                const idx = cachedOrders.findIndex(o => o.invoice === normalized.invoice);
                if (idx === -1) {
                    cachedOrders.unshift(normalized);
                    writeLocalOrders(cachedOrders);
                    notifyChange("order_added", normalized);
                } else {
                    cachedOrders[idx] = normalized;
                    writeLocalOrders(cachedOrders);
                    notifyChange("order_updated", normalized);
                }
            } else if (type === "order_updated" && data) {
                const normalized = normalizeOrder(data);
                const idx = cachedOrders.findIndex(o => o.invoice === normalized.invoice);
                if (idx !== -1) {
                    cachedOrders[idx] = normalized;
                } else {
                    cachedOrders.unshift(normalized);
                }
                writeLocalOrders(cachedOrders);
                notifyChange("order_updated", normalized);
            } else if (type === "order_deleted" && data) {
                cachedOrders = cachedOrders.filter(o => o.invoice !== data.invoice && o.id !== data.invoice);
                writeLocalOrders(cachedOrders);
                notifyChange("order_deleted", data);
            } else if (type === "settings_updated" && data) {
                cachedSettings = { ...DEFAULT_SETTINGS, ...data };
                writeLocalSettings(cachedSettings);
                notifyChange("settings_updated", cachedSettings);
            } else if (type === "database_imported" || type === "database_reset") {
                syncFromServer(false);
            }
        }

        function startBackgroundPoll() {
            if (pollTimer) return;
            pollTimer = setInterval(() => {
                syncFromServer(false);
            }, 5000);
        }

        function getServerUrl() {
            return activeApiBase || cleanBaseUrl(localStorage.getItem(STORAGE_KEY_SERVER_URL)) || "";
        }

        async function setServerUrl(url) {
            const cleaned = cleanBaseUrl(url);
            if (cleaned) {
                localStorage.setItem(STORAGE_KEY_SERVER_URL, cleaned);
            } else {
                localStorage.removeItem(STORAGE_KEY_SERVER_URL);
            }
            activeApiBase = null;
            isConnected = false;
            const base = await discoverServer();
            if (base) {
                await syncFromServer(false);
                connectEventStream(base);
                return true;
            }
            return false;
        }

        function isServerConnected() {
            return isConnected;
        }

        function getSettings() {
            if (!cachedSettings) {
                cachedSettings = readLocalSettings();
            }
            return { ...cachedSettings };
        }

        function saveSettings(settings) {
            try {
                const current = getSettings();
                const updated = { ...current, ...settings };
                cachedSettings = updated;
                writeLocalSettings(updated);
                notifyChange("settings_updated", updated);

                ensureApiBase().then(base => {
                    if (!base) return;
                    fetch(`${base}/api/settings`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(updated),
                        keepalive: true
                    }).catch(err => console.warn("Gagal simpan settings ke server:", err));
                });

                return true;
            } catch (e) {
                console.error("Gagal menyimpan settings:", e);
                return false;
            }
        }

        function verifyPin(pin) {
            const settings = getSettings();
            return String(settings.cashierPin).trim() === String(pin).trim();
        }

        /**
         * Mengambil semua pesanan dari cache/database
         */
        function getOrders() {
                if (!isConnected && cachedOrders.length === 0) {
                    cachedOrders = readLocalOrders();
                }
                return cachedOrders.map(order => normalizeOrder(order)).filter(Boolean);
            }

            /**
             * Normalisasi data pesanan agar backward-compatible
             */
            function normalizeOrder(order) {
                if (!order) return null;

                const id = order.id || order.invoice || `POP-${Math.floor(1000 + Math.random() * 9000)}`;
                const invoice = order.invoice || id;
                const createdAt = order.createdAt || new Date().toISOString();
                const time = order.time || new Date(createdAt).toLocaleString("id-ID");
                const status = order.status || "Baru";
                const address = order.address || "Take Away / Ambil Langsung";
                const source = order.source || (address.includes("Kamis") ? "Online (Web)" : "Kasir (Walk-in)");
                const total = typeof order.total === "number" ? order.total : parseInt(String(order.total).replace(/\D/g, ""), 10) || 0;

                return {
                    id,
                    invoice,
                    source,
                    name: order.name || "Pelanggan Walk-in",
                    whatsapp: order.whatsapp || "-",
                    address,
                    notes: order.notes || "-",
                    payment: order.payment || "Tunai (Cash)",
                    cashReceived: order.cashReceived || 0,
                    cashChange: order.cashChange || 0,
                    items: Array.isArray(order.items) ? order.items : [],
                    total,
                    status,
                    createdAt,
                    updatedAt: order.updatedAt,
                    time
                };
            }

            /**
             * Simpan pesanan baru ke cache lokal + server SQLite
             */
            function saveOrder(orderData) {
                try {
                    const normalized = normalizeOrder({
                        ...orderData,
                        createdAt: orderData.createdAt || new Date().toISOString(),
                        time: orderData.time || new Date().toLocaleString("id-ID"),
                        status: orderData.status || "Baru"
                    });

                    const existingIdx = cachedOrders.findIndex(o => o.invoice === normalized.invoice);
                    if (existingIdx !== -1) {
                        cachedOrders[existingIdx] = normalized;
                    } else {
                        cachedOrders.unshift(normalized);
                    }
                    writeLocalOrders(cachedOrders);
                    notifyChange("order_added", normalized);

                    // Kirim ke backend SQLite secara asynchronous dengan keepalive
                    ensureApiBase().then(base => {
                        if (!base) return;
                        fetch(`${base}/api/orders`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify(normalized),
                            keepalive: true
                        }).catch(err => console.warn("Gagal simpan order ke server:", err));
                    });

                    return normalized;
                } catch (e) {
                    console.error("Gagal menyimpan order:", e);
                    throw e;
                }
            }

            /**
             * Cari pesanan berdasarkan ID atau invoice
             */
            function getOrderById(invoiceOrId) {
                const orders = getOrders();
                return orders.find(o => o.invoice === invoiceOrId || o.id === invoiceOrId) || null;
            }

            /**
             * Update status pesanan
             */
            function updateOrderStatus(invoiceOrId, newStatus) {
                try {
                    const index = cachedOrders.findIndex(o => o.invoice === invoiceOrId || o.id === invoiceOrId);
                    if (index === -1) return false;

                    cachedOrders[index].status = newStatus;
                    cachedOrders[index].updatedAt = new Date().toISOString();
                    const updatedOrder = cachedOrders[index];

                    writeLocalOrders(cachedOrders);
                    notifyChange("order_updated", updatedOrder);

                    ensureApiBase().then(base => {
                        if (!base) return;
                        fetch(`${base}/api/orders/${encodeURIComponent(updatedOrder.invoice)}`, {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ status: newStatus }),
                            keepalive: true
                        }).catch(err => console.warn("Gagal update status di server:", err));
                    });

                    return updatedOrder;
                } catch (e) {
                    console.error("Gagal update status pesanan:", e);
                    return false;
                }
            }

            /**
             * Hapus pesanan berdasarkan ID/Invoice
             */
            function deleteOrder(invoiceOrId) {
                try {
                    const initialLen = cachedOrders.length;
                    cachedOrders = cachedOrders.filter(o => o.invoice !== invoiceOrId && o.id !== invoiceOrId);

                        if (cachedOrders.length !== initialLen) {
                            writeLocalOrders(cachedOrders);
                            notifyChange("order_deleted", { invoice: invoiceOrId });

                            ensureApiBase().then(base => {
                                if (!base) return;
                                fetch(`${base}/api/orders/${encodeURIComponent(invoiceOrId)}`, {
                                    method: "DELETE",
                                    keepalive: true
                                }).catch(err => console.warn("Gagal hapus order di server:", err));
                            });

                            return true;
                        }
                        return false;
                    } catch (e) {
                        console.error("Gagal menghapus pesanan:", e);
                        return false;
                    }
                }

    /**
     * Menghitung statistik penjualan untuk Dashboard Kasir
     */
    function getStats(period = "all") {
                    const orders = getOrders();
                    const now = new Date();
                    const todayStr = now.toISOString().slice(0, 10);

                    let filtered = orders;
                    if (period === "today") {
                        filtered = orders.filter(o => {
                            const orderDate = new Date(o.createdAt).toISOString().slice(0, 10);
                            return orderDate === todayStr;
                        });
                    } else if (period === "7days") {
                        const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
                        filtered = orders.filter(o => new Date(o.createdAt) >= sevenDaysAgo);
                    }

                    let totalRevenue = 0;
                    let countCompleted = 0;
                    let countPending = 0;
                    let countProcessing = 0;
                    let countCancelled = 0;

                    const productSales = {
                        "pang": { name: "Mini Pangsit (Pang)", qty: 0, total: 0 },
                        "ubi": { name: "Ubi Brule (Ubi)", qty: 0, total: 0 },
                        "pop": { name: "Bundling Package (Pop)", qty: 0, total: 0 }
                    };

                    const paymentBreakdown = {
                        "QRIS / GoPay": { count: 0, total: 0 },
                        "Tunai (Cash)": { count: 0, total: 0 },
                        "Lainnya": { count: 0, total: 0 }
                    };

                    filtered.forEach(order => {
                        if (order.status === "Selesai") {
                            totalRevenue += order.total;
                            countCompleted++;
                        } else if (order.status === "Baru") {
                            countPending++;
                        } else if (order.status === "Diproses") {
                            countProcessing++;
                        } else if (order.status === "Dibatalkan") {
                            countCancelled++;
                        }

                        if (order.status !== "Dibatalkan" && Array.isArray(order.items)) {
                            order.items.forEach(item => {
                                const itemName = (item.name || "").toLowerCase();
                                const qty = item.qty || 1;
                                const subtotal = item.subtotal || 0;

                                if (itemName.includes("pang") || itemName.includes("pangsit")) {
                                    productSales.pang.qty += qty;
                                    productSales.pang.total += subtotal;
                                } else if (itemName.includes("ubi") || itemName.includes("brule")) {
                                    productSales.ubi.qty += qty;
                                    productSales.ubi.total += subtotal;
                                } else if (itemName.includes("pop") || itemName.includes("bundling")) {
                                    productSales.pop.qty += qty;
                                    productSales.pop.total += subtotal;
                                }
                            });

                            const payKey = order.payment.includes("QRIS") ? "QRIS / GoPay"
                                : order.payment.includes("Tunai") || order.payment.includes("Cash") ? "Tunai (Cash)"
                                    : order.payment.includes("Transfer") ? "Transfer Bank"
                                        : "Lainnya";

                            if (!paymentBreakdown[payKey]) {
                                paymentBreakdown[payKey] = { count: 0, total: 0 };
                            }
                            paymentBreakdown[payKey].count++;
                            paymentBreakdown[payKey].total += order.total;
                        }
                    });

                    return {
                        period,
                        totalOrders: filtered.length,
                        totalRevenue,
                        countCompleted,
                        countPending,
                        countProcessing,
                        countCancelled,
                        productSales,
                        paymentBreakdown
                    };
                }

                /**
                 * Ekspor database ke file JSON (Backup)
                 */
                function exportJSON() {
                    const orders = getOrders();
                    const settings = getSettings();
                    const backupData = {
                        appName: "PangUbiPOP Database Backup",
                        exportedAt: new Date().toISOString(),
                        settings,
                        ordersCount: orders.length,
                        orders
                    };

                    const jsonStr = JSON.stringify(backupData, null, 2);
                    const blob = new Blob([jsonStr], { type: "application/json" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    const dateStr = new Date().toISOString().slice(0, 10);
                    a.href = url;
                    a.download = `PangUbiPOP-backup-${dateStr}.json`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                }

                /**
                 * Ekspor pesanan ke format CSV
                 */
                function exportCSV() {
                    const orders = getOrders();
                    if (orders.length === 0) {
                        alert("Belum ada data pesanan untuk diekspor!");
                        return;
                    }

                    const headers = [
                        "No. Invoice",
                        "Waktu Transaksi",
                        "Sumber Pesanan",
                        "Nama Pelanggan",
                        "No. WhatsApp",
                        "Jadwal / Pengambilan",
                        "Catatan",
                        "Daftar Item",
                        "Total (Rp)",
                        "Metode Bayar",
                        "Status"
                    ];

                    const rows = orders.map(o => {
                        const itemsStr = (o.items || []).map(i => `${i.name} (${i.qty}x)`).join(" + ");
                        return [
                            `"${o.invoice}"`,
                            `"${o.time || o.createdAt}"`,
                            `"${o.source}"`,
                            `"${(o.name || "").replace(/"/g, '""')}"`,
                            `"${(o.whatsapp || "").replace(/"/g, '""')}"`,
                            `"${(o.address || "").replace(/"/g, '""')}"`,
                            `"${(o.notes || "").replace(/"/g, '""')}"`,
                            `"${itemsStr.replace(/"/g, '""')}"`,
                            o.total,
                            `"${o.payment}"`,
                            `"${o.status}"`
                        ].join(",");
                    });

                    const csvContent = "\uFEFF" + [headers.join(","), ...rows].join("\r\n");
                    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    const dateStr = new Date().toISOString().slice(0, 10);
                    a.href = url;
                    a.download = `Laporan-Penjualan-PangUbiPOP-${dateStr}.csv`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                }

                /**
                 * Impor data backup dari JSON
                 */
                function importJSON(file, merge = true) {
                    return new Promise((resolve, reject) => {
                        const reader = new FileReader();
                            reader.onload = async function (e) {
                                try {
                                    const parsed = JSON.parse(e.target.result);
                                    let importedOrders = [];

                                    if (Array.isArray(parsed)) {
                                        importedOrders = parsed;
                                    } else if (parsed && Array.isArray(parsed.orders)) {
                                        importedOrders = parsed.orders;
                                        if (parsed.settings) {
                                            saveSettings(parsed.settings);
                                        }
                                    } else {
                                        throw new Error("Format file JSON tidak valid.");
                                    }

                                    const normalizedImported = importedOrders.map(normalizeOrder).filter(Boolean);

                                    let finalOrders = [];
                                    if (merge) {
                                        const existing = getOrders();
                                        const existingMap = new Map();
                                        existing.forEach(o => existingMap.set(o.invoice, o));
                                        normalizedImported.forEach(o => existingMap.set(o.invoice, o));
                                        finalOrders = Array.from(existingMap.values());
                                    } else {
                                        finalOrders = normalizedImported;
                                    }

                                    finalOrders.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

                                    cachedOrders = finalOrders;
                                    writeLocalOrders(finalOrders);

                                    const base = await ensureApiBase();
                                    if (base) {
                                        await fetch(`${base}/api/orders/import`, {
                                            method: "POST",
                                            headers: { "Content-Type": "application/json" },
                                            body: JSON.stringify({ orders: finalOrders, merge })
                                        });
                                    }

                                    notifyChange("database_imported", { count: finalOrders.length });
                                    resolve({ success: true, count: finalOrders.length });
                                } catch (err) {
                                    console.error("Gagal parsing JSON impor:", err);
                                    reject(err);
                                }
                            };
                            reader.onerror = () => reject(new Error("Gagal membaca file."));
                            reader.readAsText(file);
                        });
                }

                /**
                 * Bersihkan / Reset database pesanan
                 */
                function resetOrders() {
                    cachedOrders = [];
                    localStorage.removeItem(STORAGE_KEY_ORDERS);
                    notifyChange("database_reset", null);

                    ensureApiBase().then(base => {
                        if (!base) return;
                        fetch(`${base}/api/orders`, {
                            method: "DELETE",
                            keepalive: true
                        }).catch(err => console.warn("Gagal reset server database:", err));
                    });

                    return true;
                }

                function formatRupiah(num) {
                    return "Rp " + (Number(num) || 0).toLocaleString("id-ID");
                }

                // Otomatis inisialisasi saat dimuat di browser
                if (typeof window !== "undefined" && typeof fetch === "function") {
                    init();
                }

                return {
                    init,
                    syncFromServer,
                    getServerUrl,
                    setServerUrl,
                    isServerConnected,
                    getOrders,
                    getOrderById,
                    saveOrder,
                    updateOrderStatus,
                    deleteOrder,
                    getStats,
                    exportJSON,
                    exportCSV,
                    importJSON,
                    resetOrders,
                    getSettings,
                    saveSettings,
                    verifyPin,
                    formatRupiah,
                    notifyChange
                };
            }) ();

            if (typeof window !== "undefined") {
                window.PangUbiDB = PangUbiDB;
            }
