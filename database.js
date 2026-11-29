/**
 * PangUbiPOP - Database Management Module
 * Mengelola penyimpanan pesanan, pengaturan kasir, ekspor/impor data, dan analitik.
 */

const PangUbiDB = (function () {
    const STORAGE_KEY_ORDERS = "pangubipop_orders";
    const STORAGE_KEY_SETTINGS = "pangubipop_settings";

    // BroadcastChannel untuk notifikasi real-time antar-tab (kasir & halaman pesanan)
    let broadcastChannel = null;
    try {
        if (typeof BroadcastChannel !== "undefined") {
            broadcastChannel = new BroadcastChannel("pangubipop_db_channel");
        }
    } catch (e) {
        console.warn("BroadcastChannel tidak didukung di browser ini.", e);
    }

    function notifyChange(type, data) {
        // Event internal di window saat ini
        window.dispatchEvent(new CustomEvent("pangubipop_db_changed", {
            detail: { type, data }
        }));

        // Broadcast ke tab lain
        if (broadcastChannel) {
            try {
                broadcastChannel.postMessage({ type, data, timestamp: Date.now() });
            } catch (e) {
                console.error("Gagal broadcast:", e);
            }
        }
    }

    // Default settings
    const DEFAULT_SETTINGS = {
        storeName: "PangUbiPop",
        storeTagline: "Camilan Gurih & Manis",
        storePhone: "088299702438",
        storeAddress: "Kampus SB, Bogor",
        cashierPin: "1234",
        soundAlert: true
    };

    function getSettings() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
            if (!raw) return { ...DEFAULT_SETTINGS };
            return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
        } catch (e) {
            console.error("Gagal membaca settings:", e);
            return { ...DEFAULT_SETTINGS };
        }
    }

    function saveSettings(settings) {
        try {
            const current = getSettings();
            const updated = { ...current, ...settings };
            localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(updated));
            notifyChange("settings_updated", updated);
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
     * Mengambil semua pesanan dari database (localStorage)
     * Format dinormalisasi agar pesanan lama dan baru selalu kompatibel.
     */
    function getOrders() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_ORDERS);
            if (!raw) return [];
            const list = JSON.parse(raw);
            if (!Array.isArray(list)) return [];

            return list.map(order => normalizeOrder(order));
        } catch (e) {
            console.error("Gagal membaca orders:", e);
            return [];
        }
    }

    /**
     * Normalisasi data pesanan agar backward-compatible dengan data sebelumnya
     */
    function normalizeOrder(order) {
        if (!order) return null;

        const id = order.id || order.invoice || `POP-${Math.floor(1000 + Math.random() * 9000)}`;
        const invoice = order.invoice || id;
        const createdAt = order.createdAt || (order.time ? new Date().toISOString() : new Date().toISOString());
        const time = order.time || new Date(createdAt).toLocaleString("id-ID");
        const status = order.status || "Baru"; // Baru, Diproses, Selesai, Dibatalkan
        const source = order.source || (order.address && order.address.includes("Kamis") ? "Online (Web)" : "Kasir (Walk-in)");
        const total = typeof order.total === "number" ? order.total : parseInt(String(order.total).replace(/\D/g, "")) || 0;

        return {
            id,
            invoice,
            source,
            name: order.name || "Pelanggan Walk-in",
            whatsapp: order.whatsapp || "-",
            address: order.address || "Take Away / Ambil Langsung",
            notes: order.notes || "-",
            payment: order.payment || "Tunai",
            cashReceived: order.cashReceived || 0,
            cashChange: order.cashChange || 0,
            items: Array.isArray(order.items) ? order.items : [],
            total,
            status,
            createdAt,
            time
        };
    }

    /**
     * Simpan pesanan baru
     */
    function saveOrder(orderData) {
        try {
            const orders = getOrders();
            const normalized = normalizeOrder({
                ...orderData,
                createdAt: orderData.createdAt || new Date().toISOString(),
                time: orderData.time || new Date().toLocaleString("id-ID"),
                status: orderData.status || "Baru"
            });

            // Tambahkan di posisi paling depan (paling baru)
            orders.unshift(normalized);
            localStorage.setItem(STORAGE_KEY_ORDERS, JSON.stringify(orders));

            notifyChange("order_added", normalized);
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
     * Update status pesanan (misal: "Baru" -> "Diproses" -> "Selesai" / "Dibatalkan")
     */
    function updateOrderStatus(invoiceOrId, newStatus) {
        try {
            const orders = getOrders();
            const index = orders.findIndex(o => o.invoice === invoiceOrId || o.id === invoiceOrId);
            if (index === -1) return false;

            orders[index].status = newStatus;
            orders[index].updatedAt = new Date().toISOString();

            localStorage.setItem(STORAGE_KEY_ORDERS, JSON.stringify(orders));
            notifyChange("order_updated", orders[index]);
            return orders[index];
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
            let orders = getOrders();
            const initialLen = orders.length;
            orders = orders.filter(o => o.invoice !== invoiceOrId && o.id !== invoiceOrId);

            if (orders.length !== initialLen) {
                localStorage.setItem(STORAGE_KEY_ORDERS, JSON.stringify(orders));
                notifyChange("order_deleted", { invoice: invoiceOrId });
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

        // Hitung metrik
        let totalRevenue = 0;
        let countCompleted = 0;
        let countPending = 0;
        let countProcessing = 0;
        let countCancelled = 0;

        const productSales = {
            "pang": { name: "Mini Pangsit (Pang)", qty: 0, total: 0 },
            "ubi":  { name: "Ubi Brule (Ubi)", qty: 0, total: 0 },
            "pop":  { name: "Bundling Package (Pop)", qty: 0, total: 0 }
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

            // Hitung penjualan per produk untuk pesanan yang tidak dibatalkan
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

                // Metode pembayaran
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
     * Ekspor pesanan ke format CSV (Kompatibel Excel / Google Sheets)
     */
    function exportCSV() {
        const orders = getOrders();
        if (orders.length === 0) {
            alert("Belum ada data pesanan untuk diekspor!");
            return;
        }

        // Header CSV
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

        // Tambahkan UTF-8 BOM agar Excel menampilkan aksen/karakter Indonesia dengan benar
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
            reader.onload = function (e) {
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

                    const normalizedImported = importedOrders.map(o => normalizeOrder(o));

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

                    // Urutkan berdasarkan waktu descending
                    finalOrders.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

                    localStorage.setItem(STORAGE_KEY_ORDERS, JSON.stringify(finalOrders));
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
        localStorage.removeItem(STORAGE_KEY_ORDERS);
        notifyChange("database_reset", null);
        return true;
    }

    /**
     * Format Rupiah helper
     */
    function formatRupiah(num) {
        return "Rp " + (Number(num) || 0).toLocaleString("id-ID");
    }

    // Public API
    return {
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
})();

// Ekspor ke window agar bisa diakses di script kasir maupun index
window.PangUbiDB = PangUbiDB;
