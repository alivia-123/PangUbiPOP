/**
 * PangUbiPOP - Kasir & POS Logic Script
 */

// State Aplikasi Kasir
const KasirApp = {
    catalog: {
        pang: { name: "Mini Pangsit (Pang)", price: 12000, img: "pangsit-logo.jpg" },
        ubi: { name: "Ubi Brule (Ubi)", price: 12000, img: "ubi.logo.jpg" },
        pop: { name: "Bundling Package (Pop)", price: 22000, img: "bundling-logo.png" }
    },
    cart: {
        pang: 0,
        ubi: 0,
        pop: 0
    },
    selectedPayment: "Tunai (Cash)",
    selectedInitialStatus: "Selesai",
    activeTab: "pos",
    activeStatusFilter: "all",
    activeSourceFilter: "all",
    searchQuery: "",
    activeReportPeriod: "today",
    activeReceiptOrder: null,
    audioContext: null
};

// Inisialisasi Aplikasi saat DOM Siap
document.addEventListener("DOMContentLoaded", () => {
    checkPinAuth();
    startClock();
    initSettingsForm();
    initListeners();
    renderPosCart();
    loadOrdersTable();
    renderReports();
});

// ================= 1. OTENTIKASI PIN KASIR =================
function checkPinAuth() {
    const isAuthed = sessionStorage.getItem("pangubipop_kasir_authed");
    const lockModal = document.getElementById("pin-lock-modal");
    if (isAuthed === "true") {
        lockModal.style.display = "none";
    } else {
        lockModal.style.display = "flex";
        setTimeout(() => {
            const pinIn = document.getElementById("pin-input");
            if (pinIn) pinIn.focus();
        }, 100);
    }
}

function submitPin() {
    const pinInput = document.getElementById("pin-input");
    const errorMsg = document.getElementById("pin-error-msg");
    const pin = pinInput.value.trim();

    if (PangUbiDB.verifyPin(pin)) {
        sessionStorage.setItem("pangubipop_kasir_authed", "true");
        document.getElementById("pin-lock-modal").style.display = "none";
        pinInput.value = "";
        errorMsg.style.display = "none";
        playBeep(880, 0.1);
    } else {
        errorMsg.style.display = "block";
        pinInput.value = "";
        pinInput.focus();
        playBeep(220, 0.25);
    }
}

function lockKasir() {
    sessionStorage.removeItem("pangubipop_kasir_authed");
    document.getElementById("pin-input").value = "";
    document.getElementById("pin-error-msg").style.display = "none";
    document.getElementById("pin-lock-modal").style.display = "flex";
}

// ================= 2. JAM & EVENT LISTENER =================
function startClock() {
    function update() {
        const now = new Date();
        const timeStr = now.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
        const dateStr = now.toLocaleDateString("id-ID", { weekday: "short", day: "numeric", month: "short" });
        const clockEl = document.getElementById("realtime-clock");
        if (clockEl) {
            clockEl.innerText = `${dateStr} • ${timeStr}`;
        }
    }
    update();
    setInterval(update, 1000);
}

function initListeners() {
    // Sinkronisasi realtime saat ada event database
    window.addEventListener("pangubipop_db_changed", (e) => {
        const detail = e.detail || {};
        updatePendingBadge();
            loadOrdersTable();
            if (KasirApp.activeTab === "reports") {
                renderReports();
            }
            if (detail.type === "settings_updated" || detail.type === "sync_complete") {
                loadSettingsForm();
            }

            // Jika pesanan baru masuk dari website, bunyikan alarm notifikasi!
            if (detail.type === "order_added") {
                playOrderNotification();
            }
        });

    window.addEventListener("pangubipop_connection_changed", () => {
        updateConnectionStatusUI();
    });

    // Cross-tab synchronization via native storage event
    window.addEventListener("storage", (e) => {
        if (e.key === "pangubipop_orders") {
            PangUbiDB.syncFromServer(false).then(() => {
                updatePendingBadge();
                loadOrdersTable();
                if (KasirApp.activeTab === "reports") renderReports();
            });
            playOrderNotification();
        }
    });

    updatePendingBadge();
    updateConnectionStatusUI();
}

function updateConnectionStatusUI() {
    const connected = PangUbiDB.isServerConnected();
    const serverUrl = PangUbiDB.getServerUrl();
    const topbarStatus = document.getElementById("db-connection-status");
    const dbBadge = document.getElementById("db-server-badge");

    if (topbarStatus) {
        if (connected) {
            topbarStatus.innerHTML = `<span class="dot-live"></span> Server DB Terhubung`;
            topbarStatus.title = `Terhubung ke ${serverUrl}`;
        } else {
            topbarStatus.innerHTML = `<span class="dot-offline"></span> Mode Lokal (Offline)`;
            topbarStatus.title = "Server backend belum terhubung, data hanya disimpan di browser ini.";
        }
    }

    if (dbBadge) {
        if (connected) {
            dbBadge.style.background = "#dcfce7";
            dbBadge.style.color = "#15803d";
            dbBadge.innerText = `🟢 Terhubung ke Server SQLite (${serverUrl})`;
        } else {
            dbBadge.style.background = "#fef3c7";
            dbBadge.style.color = "#b45309";
            dbBadge.innerText = "🟡 Offline (Hanya LocalStorage Browser)";
        }
    }
}

async function refreshOrdersFromServer() {
    await PangUbiDB.syncFromServer(false);
    updateConnectionStatusUI();
    updatePendingBadge();
    loadOrdersTable();
    if (KasirApp.activeTab === "reports") renderReports();
}

function playBeep(freq = 660, duration = 0.15) {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.2, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + duration);
    } catch (e) {
        // Abaikan jika audio diblokir autoplay policy
    }
}

function playOrderNotification() {
    try {
        playBeep(587.33, 0.12); // D5
        setTimeout(() => playBeep(880, 0.25), 130); // A5
    } catch (e) { }
}

function updatePendingBadge() {
    const orders = PangUbiDB.getOrders();
    const pendingCount = orders.filter(o => o.status === "Baru").length;
    const badge = document.getElementById("badge-pending-count");
    if (badge) {
        if (pendingCount > 0) {
            badge.style.display = "inline-flex";
            badge.innerText = pendingCount;
        } else {
            badge.style.display = "none";
        }
    }
}

// ================= 3. NAVIGASI TAB KASIR =================
function switchTab(tabId) {
    KasirApp.activeTab = tabId;

    // Update active class pada tombol nav
    document.querySelectorAll(".kasir-nav .nav-tab").forEach(tab => {
        tab.classList.toggle("active", tab.dataset.tab === tabId);
    });

    // Update tampilan view section
    document.querySelectorAll(".view-section").forEach(sec => {
        sec.classList.remove("active");
    });
    const targetSection = document.getElementById(`view-${tabId}`);
    if (targetSection) {
        targetSection.classList.add("active");
    }

    // Refresh konten tab tujuan
    if (tabId === "orders") {
        loadOrdersTable();
    } else if (tabId === "reports") {
        renderReports();
    } else if (tabId === "database") {
        loadSettingsForm();
    }
}

// ================= 4. LOGIKA POS (KASIR WALK-IN) =================
function posAddToCart(key) {
    if (KasirApp.catalog[key]) {
        KasirApp.cart[key] = (KasirApp.cart[key] || 0) + 1;
        playBeep(750, 0.05);
        renderPosCart();
    }
}

function posUpdateQty(key, change) {
    if (KasirApp.cart[key] !== undefined) {
        const next = KasirApp.cart[key] + change;
        if (next > 0) {
            KasirApp.cart[key] = next;
        } else {
            KasirApp.cart[key] = 0;
        }
        renderPosCart();
    }
}

function posClearCart() {
    for (const k in KasirApp.cart) {
        KasirApp.cart[k] = 0;
    }
    document.getElementById("pos-cust-name").value = "";
    document.getElementById("pos-cust-notes").value = "";
    document.getElementById("pos-cash-input").value = "";
    renderPosCart();
}

function renderPosCart() {
    const container = document.getElementById("pos-cart-items");
    let totalItems = 0;
    let totalPrice = 0;
    let html = "";

    for (const key in KasirApp.cart) {
        const qty = KasirApp.cart[key];
        if (qty > 0) {
            const item = KasirApp.catalog[key];
            const subtotal = item.price * qty;
            totalItems += qty;
            totalPrice += subtotal;

            html += `
                <div class="cart-item-row">
                    <div class="cart-item-details">
                        <h4>${item.name}</h4>
                        <span class="cart-item-price">${PangUbiDB.formatRupiah(item.price)} x ${qty} = <strong>${PangUbiDB.formatRupiah(subtotal)}</strong></span>
                    </div>
                    <div class="cart-qty-buttons">
                        <button type="button" class="btn-qty-sm" onclick="posUpdateQty('${key}', -1)">-</button>
                        <span class="qty-num">${qty}</span>
                        <button type="button" class="btn-qty-sm" onclick="posUpdateQty('${key}', 1)">+</button>
                        <button type="button" class="btn-del-sm" onclick="posUpdateQty('${key}', -${qty})" title="Hapus">🗑️</button>
                    </div>
                </div>
            `;
        }
    }

    if (totalItems === 0) {
        container.innerHTML = `
            <div class="cart-empty-state">
                <span>🛒</span>
                <p>Keranjang masih kosong</p>
                <small>Klik menu di samping untuk menambahkan</small>
            </div>
        `;
    } else {
        container.innerHTML = html;
    }

    document.getElementById("cart-item-count").innerText = `${totalItems} item`;
    document.getElementById("pos-total-display").innerText = PangUbiDB.formatRupiah(totalPrice);

    posCalculateChange();
}

function posSelectPayment(method) {
    KasirApp.selectedPayment = method;

    // Toggle tombol aktif
    document.querySelectorAll(".btn-pay-method").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.method === method);
    });

    const cashCalc = document.getElementById("cash-calculator-box");
    if (method === "Tunai (Cash)") {
        cashCalc.style.display = "block";
        posCalculateChange();
    } else {
        cashCalc.style.display = "none";
    }
}

function posSelectInitialStatus(status) {
    KasirApp.selectedInitialStatus = status;
    const btnSelesai = document.getElementById("btn-status-selesai");
    const btnProses = document.getElementById("btn-status-proses");
    if (btnSelesai && btnProses) {
        btnSelesai.classList.toggle("active", status === "Selesai");
        btnProses.classList.toggle("active", status === "Diproses");
    }
}

function posGetTotal() {
    let total = 0;
    for (const key in KasirApp.cart) {
        if (KasirApp.cart[key] > 0) {
            total += KasirApp.catalog[key].price * KasirApp.cart[key];
        }
    }
    return total;
}

function posQuickCash(amount) {
    document.getElementById("pos-cash-input").value = amount;
    posCalculateChange();
}

function posAddCash(amount) {
    const input = document.getElementById("pos-cash-input");
    const current = parseInt(input.value) || 0;
    input.value = current + amount;
    posCalculateChange();
}

function posSubtCash(amount) {
    const input = document.getElementById("pos-cash-input");
    const current = parseInt(input.value) || 0;
    const next = Math.max(0, current - amount);
    input.value = next > 0 ? next : "";
    posCalculateChange();
}

function posClearCash() {
    const input = document.getElementById("pos-cash-input");
    input.value = "";
    posCalculateChange();
}

function posSetExactCash() {
    const total = posGetTotal();
    document.getElementById("pos-cash-input").value = total;
    posCalculateChange();
}

function posCalculateChange() {
    const total = posGetTotal();
    const cashInput = document.getElementById("pos-cash-input");
    const changeDisplay = document.getElementById("pos-change-display");

    if (!cashInput || !changeDisplay) return;

    const cashReceived = parseInt(cashInput.value) || 0;

    if (cashReceived === 0 && total > 0) {
        changeDisplay.innerText = "Rp 0";
        changeDisplay.className = "change-amount";
        return;
    }

    const change = cashReceived - total;
    if (change >= 0) {
        changeDisplay.innerText = PangUbiDB.formatRupiah(change);
        changeDisplay.className = "change-amount change-ok";
    } else {
        changeDisplay.innerText = `Kurang ${PangUbiDB.formatRupiah(Math.abs(change))}`;
        changeDisplay.className = "change-amount change-warning";
    }
}

function posProcessTransaction(printReceipt = false) {
    const total = posGetTotal();
    if (total === 0) {
        alert("Keranjang masih kosong! Silakan pilih menu terlebih dahulu.");
        return;
    }

    let cashReceived = total;
    let cashChange = 0;

    if (KasirApp.selectedPayment === "Tunai (Cash)") {
        const cashVal = parseInt(document.getElementById("pos-cash-input").value) || 0;
        if (cashVal < total) {
            alert(`Uang tunai yang diterima (${PangUbiDB.formatRupiah(cashVal)}) masih kurang dari total tagihan (${PangUbiDB.formatRupiah(total)})!`);
            return;
        }
        cashReceived = cashVal;
        cashChange = cashVal - total;
    }

    // Bangun daftar item
    const items = [];
    for (const key in KasirApp.cart) {
        const qty = KasirApp.cart[key];
        if (qty > 0) {
            const item = KasirApp.catalog[key];
            items.push({
                name: item.name,
                qty: qty,
                subtotal: item.price * qty
            });
        }
    }

    const custName = document.getElementById("pos-cust-name").value.trim() || "Pelanggan Walk-in";
    const custType = "Take Away (Bungkus)";
    const custNotes = document.getElementById("pos-cust-notes").value.trim() || "-";
    const randomNum = Math.floor(1000 + Math.random() * 9000);

    const newOrder = {
        invoice: `KSR-${randomNum}`,
        source: "Kasir (Walk-in)",
        name: custName,
        whatsapp: "-",
        address: custType,
        notes: custNotes,
        payment: KasirApp.selectedPayment,
        cashReceived: cashReceived,
        cashChange: cashChange,
        items: items,
        total: total,
        status: KasirApp.selectedInitialStatus || "Selesai"
    };

    // Simpan ke database
    PangUbiDB.saveOrder(newOrder);

    // Mainkan sound sukses
    playBeep(880, 0.15);

    // Reset keranjang
    posClearCart();

    if (printReceipt) {
        showReceiptModal(newOrder);
    } else {
        alert(`Transaksi #${newOrder.invoice} berhasil disimpan!`);
    }
}

// ================= 5. DAFTAR PESANAN & TRANSAKSI =================
function filterByStatus(status) {
    KasirApp.activeStatusFilter = status;
    document.querySelectorAll(".order-status-tabs .status-tab").forEach(tab => {
        tab.classList.toggle("active", tab.dataset.status === status);
    });
    loadOrdersTable();
}

function filterOrders() {
    KasirApp.searchQuery = document.getElementById("order-search-input").value.toLowerCase().trim();
    KasirApp.activeSourceFilter = document.getElementById("order-source-filter").value;
    loadOrdersTable();
}

function loadOrdersTable() {
    const container = document.getElementById("orders-list-container");
    if (!container) return;

    const allOrders = PangUbiDB.getOrders();

    // Update jumlah pada tabs
    const counts = { all: allOrders.length, Baru: 0, Diproses: 0, Selesai: 0, Dibatalkan: 0 };
    allOrders.forEach(o => {
        if (counts[o.status] !== undefined) counts[o.status]++;
    });

    document.getElementById("count-all").innerText = counts.all;
    document.getElementById("count-baru").innerText = counts.Baru;
    document.getElementById("count-proses").innerText = counts.Diproses;
    document.getElementById("count-selesai").innerText = counts.Selesai;
    document.getElementById("count-batal").innerText = counts.Dibatalkan;

    // Filter daftar
    let filtered = allOrders;

    // Filter status
    if (KasirApp.activeStatusFilter !== "all") {
        filtered = filtered.filter(o => o.status === KasirApp.activeStatusFilter);
    }

    // Filter sumber
    if (KasirApp.activeSourceFilter !== "all") {
        filtered = filtered.filter(o => o.source.includes(KasirApp.activeSourceFilter));
    }

    // Filter pencarian
    if (KasirApp.searchQuery) {
        const q = KasirApp.searchQuery;
        filtered = filtered.filter(o =>
            (o.invoice || "").toLowerCase().includes(q) ||
            (o.name || "").toLowerCase().includes(q) ||
            (o.whatsapp || "").toLowerCase().includes(q) ||
            (o.notes || "").toLowerCase().includes(q)
        );
    }

    if (filtered.length === 0) {
        container.innerHTML = `
            <div class="orders-empty-state">
                <span>📭</span>
                <h3>Tidak ada pesanan yang sesuai</h3>
                <p>Coba ubah filter status atau kata kunci pencarian Anda.</p>
            </div>
        `;
        return;
    }

    // Render daftar kartu pesanan
    container.innerHTML = filtered.map(order => {
        const statusClass =
            order.status === "Baru" ? "status-tag-baru" :
                order.status === "Diproses" ? "status-tag-proses" :
                    order.status === "Selesai" ? "status-tag-selesai" : "status-tag-batal";

        const sourceClass = order.source.includes("Online") ? "source-tag-online" : "source-tag-pos";
        const sourceIcon = order.source.includes("Online") ? "🌐" : "🛒";

        const itemsSummary = (order.items || []).map(i => `
            <div class="order-card-item-line">
                <span>${i.name} <strong>(x${i.qty})</strong></span>
                <span>${PangUbiDB.formatRupiah(i.subtotal || 0)}</span>
            </div>
        `).join("");

        // Action buttons tergantung status
        let actionButtonsHtml = "";
        if (order.status === "Baru") {
            actionButtonsHtml += `
                <button type="button" class="btn-action-primary" onclick="changeOrderStatus('${order.invoice}', 'Diproses')">
                    👨‍🍳 Proses
                </button>
                <button type="button" class="btn-action-success" onclick="changeOrderStatus('${order.invoice}', 'Selesai')">
                    ✅ Sudah Selesai
                </button>
                <button type="button" class="btn-action-danger" onclick="changeOrderStatus('${order.invoice}', 'Dibatalkan')">
                    Batal
                </button>
            `;
        } else if (order.status === "Diproses") {
            actionButtonsHtml += `
                <button type="button" class="btn-action-success" onclick="changeOrderStatus('${order.invoice}', 'Selesai')">
                    ✅ Sudah Selesai
                </button>
                <button type="button" class="btn-action-secondary" onclick="changeOrderStatus('${order.invoice}', 'Baru')">
                    ⏳ Jadikan Baru
                </button>
                <button type="button" class="btn-action-danger" onclick="changeOrderStatus('${order.invoice}', 'Dibatalkan')">
                    Batal
                </button>
            `;
        } else if (order.status === "Selesai") {
            actionButtonsHtml += `
                <button type="button" class="btn-action-primary" onclick="changeOrderStatus('${order.invoice}', 'Diproses')">
                    👨‍🍳 Ubah ke Diproses
                </button>
            `;
        } else if (order.status === "Dibatalkan") {
            actionButtonsHtml += `
                <button type="button" class="btn-action-secondary" onclick="changeOrderStatus('${order.invoice}', 'Baru')">
                    🔄 Pulihkan ke Baru
                </button>
                <button type="button" class="btn-action-primary" onclick="changeOrderStatus('${order.invoice}', 'Diproses')">
                    👨‍🍳 Proses
                </button>
            `;
        }

        // WhatsApp link jika ada nomor
        let waBtn = "";
        if (order.whatsapp && order.whatsapp !== "-") {
            const cleanWa = order.whatsapp.replace(/\D/g, "");
            const waNumber = cleanWa.startsWith("0") ? "62" + cleanWa.slice(1) : cleanWa;
            const waMsg = encodeURIComponent(`Halo Kak ${order.name}, mengenai pesanan #${order.invoice} di PangUbiPop: status pesanan Anda saat ini [${order.status}].`);
            waBtn = `<a href="https://wa.me/${waNumber}?text=${waMsg}" target="_blank" class="btn-wa-link" title="Chat Pembeli via WhatsApp">💬 WA</a>`;
        }

        return `
            <div class="order-card">
                <div class="order-card-top">
                    <div>
                        <span class="order-invoice">#${order.invoice}</span>
                        <span class="source-tag ${sourceClass}">${sourceIcon} ${order.source}</span>
                    </div>
                    <select class="status-dropdown ${statusClass}" onchange="changeOrderStatus('${order.invoice}', this.value)" title="Klik untuk mengubah status pesanan">
                        <option value="Baru" ${order.status === "Baru" ? "selected" : ""}>⏳ Baru</option>
                        <option value="Diproses" ${order.status === "Diproses" ? "selected" : ""}>👨‍🍳 Diproses</option>
                        <option value="Selesai" ${order.status === "Selesai" ? "selected" : ""}>✅ Sudah Selesai</option>
                        <option value="Dibatalkan" ${order.status === "Dibatalkan" ? "selected" : ""}>❌ Batal</option>
                    </select>
                </div>

                <div class="order-card-meta">
                    <div class="meta-row"><strong>Nama:</strong> <span>${order.name}</span> ${waBtn}</div>
                    <div class="meta-row"><strong>Waktu:</strong> <span>${order.time}</span></div>
                    <div class="meta-row"><strong>Jadwal/Lokasi:</strong> <span>${order.address}</span></div>
                    ${order.notes && order.notes !== "-" ? `<div class="meta-row notes-row"><strong>Catatan:</strong> <span>${order.notes}</span></div>` : ""}
                </div>

                <div class="order-card-items">
                    ${itemsSummary}
                </div>

                <div class="order-card-total">
                    <div>
                        <span class="pay-method-badge">${order.payment}</span>
                    </div>
                    <div class="total-price-tag">
                        Total: <strong>${PangUbiDB.formatRupiah(order.total)}</strong>
                    </div>
                </div>

                <div class="order-card-actions">
                    <div class="left-actions">
                        ${actionButtonsHtml}
                    </div>
                    <div class="right-actions">
                        <button type="button" class="btn-action-view" onclick="showReceiptModalByInvoice('${order.invoice}')" title="Lihat & Cetak Struk">
                            🧾 Struk
                        </button>
                        <button type="button" class="btn-action-delete" onclick="handleDeleteOrder('${order.invoice}')" title="Hapus Data">
                            🗑️
                        </button>
                    </div>
                </div>
            </div>
        `;
    }).join("");
}

function changeOrderStatus(invoice, newStatus) {
    if (newStatus === "Dibatalkan") {
        if (!confirm(`Batalkan pesanan #${invoice}?`)) {
            loadOrdersTable();
            return;
        }
    }
    PangUbiDB.updateOrderStatus(invoice, newStatus);
    playBeep(newStatus === "Selesai" ? 880 : 660, 0.1);
    loadOrdersTable();
}

function handleDeleteOrder(invoice) {
    if (confirm(`Apakah Anda yakin ingin menghapus pesanan #${invoice} secara permanen dari database?`)) {
        PangUbiDB.deleteOrder(invoice);
        loadOrdersTable();
    }
}

// ================= 6. LAPORAN & STATISTIK =================
function changeReportPeriod(period) {
    KasirApp.activeReportPeriod = period;
    document.querySelectorAll(".report-period-selector .btn-period").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.period === period);
    });
    renderReports();
}

function renderReports() {
    const stats = PangUbiDB.getStats(KasirApp.activeReportPeriod);

    // Update KPI Cards
    const revEl = document.getElementById("kpi-revenue");
    const compEl = document.getElementById("kpi-completed");
    const actEl = document.getElementById("kpi-active");
    const packEl = document.getElementById("kpi-packs");
    const totOrdersEl = document.getElementById("kpi-total-orders");

    if (revEl) revEl.innerText = PangUbiDB.formatRupiah(stats.totalRevenue);
    if (compEl) compEl.innerText = stats.countCompleted;
    if (actEl) actEl.innerText = stats.countPending + stats.countProcessing;
    if (totOrdersEl) totOrdersEl.innerText = `Dari total ${stats.totalOrders} pesanan`;

    const totalPacks = stats.productSales.pang.qty + stats.productSales.ubi.qty + stats.productSales.pop.qty;
    if (packEl) packEl.innerText = `${totalPacks} Pack`;

    // Render Rincian Produk
    const productBox = document.getElementById("report-product-breakdown");
    if (productBox) {
        let pRows = "";
        const pList = [
            { key: "pang", emoji: "🥟", ...stats.productSales.pang },
            { key: "ubi", emoji: "🍠", ...stats.productSales.ubi },
            { key: "pop", emoji: "🫧", ...stats.productSales.pop }
        ];

        pRows = pList.map(item => {
            const percent = totalPacks > 0 ? Math.round((item.qty / totalPacks) * 100) : 0;
            return `
                <div class="report-stat-row">
                    <div class="stat-row-info">
                        <span class="product-title-bold">${item.emoji} ${item.name}</span>
                        <span class="product-qty-badge">${item.qty} Pack (${percent}%)</span>
                    </div>
                    <div class="progress-bar-bg">
                        <div class="progress-bar-fill" style="width: ${percent}%;"></div>
                    </div>
                    <div class="stat-row-sub">
                        <span>Total Penjualan:</span>
                        <strong>${PangUbiDB.formatRupiah(item.total)}</strong>
                    </div>
                </div>
            `;
        }).join("");

        productBox.innerHTML = pRows;
    }

    // Render Metode Bayar
    const payBox = document.getElementById("report-payment-breakdown");
    if (payBox) {
        let payRows = "";
        for (const method in stats.paymentBreakdown) {
            const data = stats.paymentBreakdown[method];
            if (data.count > 0) {
                payRows += `
                    <div class="report-pay-row">
                        <div class="pay-row-title">
                            <strong>${method}</strong>
                            <span>${data.count} Transaksi</span>
                        </div>
                        <span class="pay-row-nominal">${PangUbiDB.formatRupiah(data.total)}</span>
                    </div>
                `;
            }
        }

        if (!payRows) {
            payRows = `<p style="color: #64748b; font-size: 0.9rem;">Belum ada transaksi di periode ini.</p>`;
        }

        payBox.innerHTML = payRows;
    }
}

// ================= 7. DATABASE & PENGATURAN =================
function loadSettingsForm() {
    const settings = PangUbiDB.getSettings();
    const nameEl = document.getElementById("setting-store-name");
    const phoneEl = document.getElementById("setting-store-phone");
    const pinEl = document.getElementById("setting-cashier-pin");
    const serverEl = document.getElementById("setting-server-url");
    if (nameEl) nameEl.value = settings.storeName || "PangUbiPop";
    if (phoneEl) phoneEl.value = settings.storePhone || "088299702438";
    if (pinEl) pinEl.value = settings.cashierPin || "1234";
    if (serverEl) serverEl.value = PangUbiDB.getServerUrl() || "http://localhost:3000";
    updateConnectionStatusUI();
}

async function handleSaveServerUrl() {
    const input = document.getElementById("setting-server-url");
    const url = input ? input.value.trim() : "";
    const ok = await PangUbiDB.setServerUrl(url);
    updateConnectionStatusUI();
    loadOrdersTable();
    renderReports();
    updatePendingBadge();
    if (ok) {
        alert(`Berhasil terhubung & sinkronisasi dengan server (${PangUbiDB.getServerUrl()})!`);
    } else {
        alert("Gagal terhubung ke alamat server tersebut. Pastikan server.js sedang berjalan.");
    }
}

function initSettingsForm() {
    loadSettingsForm();
}

function handleSaveSettings(e) {
    e.preventDefault();
    const name = document.getElementById("setting-store-name").value.trim();
    const phone = document.getElementById("setting-store-phone").value.trim();
    const pin = document.getElementById("setting-cashier-pin").value.trim();

    if (!pin || pin.length < 4) {
        alert("PIN kasir minimal 4 karakter / angka!");
        return;
    }

    PangUbiDB.saveSettings({
        storeName: name,
        storePhone: phone,
        cashierPin: pin
    });

    alert("Pengaturan kasir & PIN berhasil disimpan!");
}

function handleImportFile(event) {
    const file = event.target.files[0];
    if (!file) return;

    if (confirm("Apakah Anda ingin menggabungkan (merge) data ini dengan data yang sudah ada? Klik Cancel jika ingin menimpa (overwrite).")) {
        PangUbiDB.importJSON(file, true)
            .then(res => {
                alert(`Berhasil memulihkan ${res.count} pesanan ke database!`);
                loadOrdersTable();
                renderReports();
            })
            .catch(err => alert("Gagal impor: " + err.message));
    } else {
        PangUbiDB.importJSON(file, false)
            .then(res => {
                alert(`Berhasil mengganti database dengan ${res.count} pesanan dari file cadangan!`);
                loadOrdersTable();
                renderReports();
            })
            .catch(err => alert("Gagal impor: " + err.message));
    }

    event.target.value = "";
}

function handleResetDatabase() {
    const promptPin = prompt("PERINGATAN: Seluruh riwayat pesanan akan dihapus!\nMasukkan PIN Kasir untuk konfirmasi:");
    if (promptPin === null) return;

    if (PangUbiDB.verifyPin(promptPin)) {
        PangUbiDB.resetOrders();
        alert("Seluruh database riwayat pesanan telah dibersihkan.");
        loadOrdersTable();
        renderReports();
    } else {
        alert("PIN salah! Pembersihan database dibatalkan.");
    }
}

// ================= 8. MODAL STRUK KASIR (THERMAL RECEIPT) =================
function showReceiptModalByInvoice(invoice) {
    const order = PangUbiDB.getOrderById(invoice);
    if (order) {
        showReceiptModal(order);
    }
}

function showReceiptModal(order) {
    KasirApp.activeReceiptOrder = order;
    const settings = PangUbiDB.getSettings();
    const receiptBox = document.getElementById("thermal-receipt-content");

    const itemsHtml = (order.items || []).map(i => {
        return `
            <div class="receipt-row-item">
                <div class="r-item-name">${i.name}</div>
                <div class="r-item-calc">
                    <span>${i.qty} x ${PangUbiDB.formatRupiah((i.subtotal / i.qty) || 0)}</span>
                    <span>${PangUbiDB.formatRupiah(i.subtotal || 0)}</span>
                </div>
            </div>
        `;
    }).join("");

    let paymentDetailsHtml = "";
    if (order.payment.includes("Tunai") && order.cashReceived > 0) {
        paymentDetailsHtml = `
            <div class="receipt-row"><span>Tunai Diterima:</span> <span>${PangUbiDB.formatRupiah(order.cashReceived)}</span></div>
            <div class="receipt-row"><span>Kembalian:</span> <span>${PangUbiDB.formatRupiah(order.cashChange)}</span></div>
        `;
    }

    receiptBox.innerHTML = `
        <div class="receipt-paper">
            <div class="receipt-header">
                <h2>${settings.storeName || "PANGUBIPOP"}</h2>
                <p>${settings.storeTagline || "Camilan Gurih & Manis"}</p>
                <small>${settings.storeAddress || "Kampus SB, Bogor"}</small>
                <small>WA: ${settings.storePhone || "088299702438"}</small>
            </div>

            <div class="receipt-divider">================================</div>

            <div class="receipt-meta">
                <div class="receipt-row"><span>No. Nota:</span> <strong>#${order.invoice}</strong></div>
                <div class="receipt-row"><span>Waktu:</span> <span>${order.time}</span></div>
                <div class="receipt-row"><span>Pelanggan:</span> <span>${order.name}</span></div>
                <div class="receipt-row"><span>Kasir/Sumber:</span> <span>${order.source}</span></div>
                <div class="receipt-row"><span>Status:</span> <strong>${order.status}</strong></div>
            </div>

            <div class="receipt-divider">--------------------------------</div>

            <div class="receipt-items-list">
                ${itemsHtml}
            </div>

            <div class="receipt-divider">--------------------------------</div>

            <div class="receipt-totals">
                <div class="receipt-row total-large"><span>TOTAL:</span> <strong>${PangUbiDB.formatRupiah(order.total)}</strong></div>
                <div class="receipt-row"><span>Metode:</span> <span>${order.payment}</span></div>
                ${paymentDetailsHtml}
            </div>

            <div class="receipt-divider">================================</div>

            <div class="receipt-footer">
                <p>Terima Kasih Telah Berbelanja!</p>
                <small>Follow IG: @pangubipop.id</small>
                <small>Nikmati kelezatan gurih & manisnya! 🫧</small>
            </div>
        </div>
    `;

    document.getElementById("receipt-modal").style.display = "flex";
}

function closeReceiptModal() {
    document.getElementById("receipt-modal").style.display = "none";
}

// Tutup modal jika klik di luar area konten
window.addEventListener("click", (e) => {
    const rModal = document.getElementById("receipt-modal");
    if (e.target === rModal) {
        closeReceiptModal();
    }
});
