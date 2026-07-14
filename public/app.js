const app = document.getElementById("app");
const toastBox = document.getElementById("toast");

const state = {
  token: localStorage.getItem("lmd_token") || "",
  user: null,
  meAgent: null,
  view: "",
  loginMode: "login",
  meta: { statuses: [] },
  zones: [],
  rateCards: [],
  codSurcharges: {},
  agents: [],
  customers: [],
  orders: [],
  notifications: [],
  stats: null,
  quote: null,
  orderDraft: null,
  selectedOrderId: null,
  editZoneId: null,
  editRateId: null,
  filters: {
    status: "",
    zoneId: "",
    agentId: ""
  }
};

const demoAccounts = [
  { label: "Admin", email: "admin@lmd.test", password: "admin123", detail: "Operations control" },
  { label: "Customer", email: "customer@lmd.test", password: "customer123", detail: "Orders and tracking" },
  { label: "Agent", email: "agent.central@lmd.test", password: "agent123", detail: "Assigned runs" }
];

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function toast(message, type = "ok") {
  toastBox.textContent = message;
  toastBox.className = `toast show ${type === "error" ? "error" : ""}`;
  window.clearTimeout(toastBox._timer);
  toastBox._timer = window.setTimeout(() => {
    toastBox.className = "toast";
  }, 3200);
}

async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : {};
  if (!response.ok) {
    if (response.status === 401) {
      logout(false);
    }
    throw new Error(payload.error || "Request failed");
  }
  return payload;
}

function money(value) {
  return `INR ${Number(value || 0).toLocaleString("en-IN")}`;
}

function shortDate(value) {
  if (!value) return "Not set";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return escapeHtml(value);
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: value.includes("T") ? "short" : undefined
  }).format(date);
}

function statusClass(status) {
  const key = String(status || "").toLowerCase();
  if (key.includes("delivered")) return "delivered";
  if (key.includes("failed")) return "failed";
  if (key.includes("picked")) return "picked";
  if (key.includes("transit")) return "transit";
  if (key.includes("delivery")) return "delivery";
  if (key.includes("assigned")) return "assigned";
  if (key.includes("rescheduled")) return "rescheduled";
  return "created";
}

function badge(status) {
  return `<span class="badge ${statusClass(status)}">${escapeHtml(status)}</span>`;
}

function zoneName(id) {
  return state.zones.find((zone) => zone.id === id)?.name || id || "Unmapped";
}

function customerName(id) {
  return state.customers.find((customer) => customer.id === id)?.name || state.orders.find((order) => order.customerId === id)?.customer?.name || id || "Customer";
}

function agentName(id) {
  if (!id) return "Unassigned";
  const agent = state.agents.find((candidate) => candidate.id === id);
  return agent?.user?.name || id;
}

function value(id) {
  return document.getElementById(id)?.value?.trim() || "";
}

function numberOrNull(id) {
  const raw = value(id);
  return raw === "" ? null : Number(raw);
}

function checked(id) {
  return Boolean(document.getElementById(id)?.checked);
}

function optionList(items, selected, labeler = (item) => item.name, valuer = (item) => item.id) {
  return items.map((item) => {
    const valueAttr = valuer(item);
    return `<option value="${escapeHtml(valueAttr)}" ${valueAttr === selected ? "selected" : ""}>${escapeHtml(labeler(item))}</option>`;
  }).join("");
}

function queryFromFilters() {
  const params = new URLSearchParams();
  for (const [key, val] of Object.entries(state.filters)) {
    if (val) params.set(key, val);
  }
  return params.toString() ? `?${params}` : "";
}

async function hydrate() {
  const me = await api("/api/me");
  state.user = me.user;
  state.meAgent = me.agent;
  if (!state.view) state.view = defaultView();

  const [meta, zones, rates, orders, notifications] = await Promise.all([
    api("/api/meta"),
    api("/api/zones"),
    api("/api/rate-cards"),
    api(`/api/orders${queryFromFilters()}`),
    api("/api/notifications")
  ]);
  state.meta = meta;
  state.zones = zones.zones;
  state.rateCards = rates.rateCards;
  state.codSurcharges = rates.codSurcharges;
  state.orders = orders.orders;
  state.notifications = notifications.notifications;

  if (state.user.role === "admin") {
    const [customers, agents, dashboard] = await Promise.all([
      api("/api/customers"),
      api("/api/agents"),
      api("/api/admin/dashboard")
    ]);
    state.customers = customers.customers;
    state.agents = agents.agents;
    state.stats = dashboard.stats;
  } else if (state.user.role === "agent") {
    const agents = await api("/api/agents");
    state.agents = agents.agents;
  }

  if (!state.selectedOrderId || !state.orders.some((order) => order.id === state.selectedOrderId)) {
    state.selectedOrderId = state.orders[0]?.id || null;
  }
}

function defaultView() {
  if (!state.user) return "orders";
  if (state.user.role === "admin") return "dashboard";
  if (state.user.role === "agent") return "assigned";
  return "new";
}

function logout(showMessage = true) {
  localStorage.removeItem("lmd_token");
  state.token = "";
  state.user = null;
  state.view = "";
  state.quote = null;
  renderAuth();
  if (showMessage) toast("Signed out");
}

function renderAuth() {
  const isLogin = state.loginMode === "login";
  app.innerHTML = `
    <section class="auth">
      <div class="auth-panel">
        <div class="brand">
          <div class="brand-mark">LM</div>
          <div>
            <h1>Last-Mile Delivery Tracker</h1>
            <span>Zones, rates, agents, tracking</span>
          </div>
        </div>
        <div class="login-toggle">
          <button class="tab-button ${isLogin ? "active" : ""}" data-action="auth-mode" data-mode="login">Sign in</button>
          <button class="tab-button ${!isLogin ? "active" : ""}" data-action="auth-mode" data-mode="register">Register</button>
        </div>
        <form id="auth-form">
          ${!isLogin ? `
            <div class="field">
              <label for="authName">Name</label>
              <input id="authName" autocomplete="name" required>
            </div>
          ` : ""}
          <div class="field">
            <label for="authEmail">Email</label>
            <input id="authEmail" type="email" autocomplete="email" value="${isLogin ? "admin@lmd.test" : ""}" required>
          </div>
          <div class="field">
            <label for="authPassword">Password</label>
            <input id="authPassword" type="password" autocomplete="${isLogin ? "current-password" : "new-password"}" value="${isLogin ? "admin123" : ""}" required>
          </div>
          ${!isLogin ? `
            <div class="field">
              <label for="authPhone">Phone</label>
              <input id="authPhone" autocomplete="tel">
            </div>
            <div class="field">
              <label for="authAddress">Address</label>
              <input id="authAddress" autocomplete="street-address">
            </div>
          ` : ""}
          <button class="btn primary" type="submit">${isLogin ? "Sign in" : "Create account"}</button>
        </form>
      </div>
      <div class="auth-side">
        <div class="panel">
          <div class="panel-header">
            <h2>Demo accounts</h2>
          </div>
          <div class="demo-grid">
            ${demoAccounts.map((account) => `
              <button class="demo-account" data-action="demo-login" data-email="${account.email}" data-password="${account.password}">
                <span class="badge">${account.label}</span>
                <strong>${account.email}</strong>
                <span class="muted">${account.detail}</span>
              </button>
            `).join("")}
          </div>
        </div>
        <div class="metric-grid">
          <div class="metric"><span class="muted">Rate engine</span><strong>B2B/B2C</strong><span>Zone pair plus COD</span></div>
          <div class="metric"><span class="muted">Assignment</span><strong>Nearest</strong><span>Availability and location</span></div>
          <div class="metric"><span class="muted">Tracking</span><strong>Immutable</strong><span>Timestamped history</span></div>
          <div class="metric"><span class="muted">Channels</span><strong>Email/SMS</strong><span>Logged notifications</span></div>
        </div>
      </div>
    </section>
  `;
}

function tabsForRole() {
  if (state.user.role === "admin") {
    return [
      ["dashboard", "Dashboard"],
      ["orders", "Orders"],
      ["new", "Create Order"],
      ["config", "Zones & Rates"],
      ["agents", "Agents"],
      ["notifications", "Notifications"]
    ];
  }
  if (state.user.role === "agent") {
    return [
      ["assigned", "Assigned Orders"],
      ["availability", "Availability"]
    ];
  }
  return [
    ["new", "Place Order"],
    ["orders", "My Orders"],
    ["notifications", "Notifications"]
  ];
}

function renderShell() {
  const tabs = tabsForRole();
  app.innerHTML = `
    <section class="layout">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">LM</div>
          <div>
            <h2>Last-Mile</h2>
            <span>${escapeHtml(state.user.role)}</span>
          </div>
        </div>
        <nav class="nav">
          ${tabs.map(([view, label]) => `
            <button class="${state.view === view ? "active" : ""}" data-action="set-view" data-view="${view}">
              <span>${label}</span>
              ${view === "notifications" ? `<span class="badge">${state.notifications.length}</span>` : ""}
            </button>
          `).join("")}
        </nav>
      </aside>
      <section class="main">
        <header class="topbar">
          <div>
            <strong>${escapeHtml(state.user.name)}</strong>
            <div class="muted">${escapeHtml(state.user.email)}</div>
          </div>
          <div class="inline">
            <button class="btn ghost" data-action="refresh">Refresh</button>
            <button class="btn" data-action="logout">Sign out</button>
          </div>
        </header>
        <div class="content">
          ${renderContent()}
        </div>
      </section>
    </section>
  `;
}

function renderContent() {
  if (state.view === "dashboard") return renderDashboard();
  if (state.view === "new") return renderOrderForm();
  if (state.view === "orders" || state.view === "assigned") return renderOrders();
  if (state.view === "config") return renderConfig();
  if (state.view === "agents") return renderAgents();
  if (state.view === "availability") return renderAvailability();
  if (state.view === "notifications") return renderNotifications();
  return renderOrders();
}

function renderDashboard() {
  const stats = state.stats || {};
  return `
    <section class="metric-grid">
      <div class="metric"><span class="muted">Total orders</span><strong>${stats.orders || 0}</strong><span>All customers</span></div>
      <div class="metric"><span class="muted">Active</span><strong>${stats.activeOrders || 0}</strong><span>Open delivery work</span></div>
      <div class="metric"><span class="muted">Available agents</span><strong>${stats.availableAgents || 0}</strong><span>Ready for assignment</span></div>
      <div class="metric"><span class="muted">Revenue</span><strong>${money(stats.revenue || 0)}</strong><span>Booked charges</span></div>
    </section>
    <section class="panel">
      <div class="panel-header">
        <h2>Status mix</h2>
      </div>
      <div class="cards-grid">
        ${(state.meta.statuses || []).map((status) => `
          <div class="card status-row">
            ${badge(status)}
            <strong>${stats.byStatus?.[status] || 0}</strong>
          </div>
        `).join("")}
      </div>
    </section>
    ${renderOrders()}
  `;
}

function defaultOrderValue(id, fallback) {
  return escapeHtml(document.getElementById(id)?.value || fallback);
}

function renderOrderForm() {
  const selectedCustomer = value("customerId") || state.orderDraft?.customerId || state.customers[0]?.id || "";
  const quote = state.quote;
  const currentOrderType = value("orderType") || state.orderDraft?.orderType || "B2C";
  const currentPaymentType = value("paymentType") || state.orderDraft?.paymentType || "Prepaid";
  const currentAutoAssign = value("autoAssign") || String(Boolean(state.orderDraft?.autoAssign));
  const currentScheduledDate = value("scheduledDate") || state.orderDraft?.scheduledDate || "";
  return `
    <section class="panel">
      <div class="panel-header">
        <h2>${state.user.role === "admin" ? "Create Customer Order" : "Place Order"}</h2>
        <span class="badge">Charge preview required</span>
      </div>
      <div class="stack">
        ${state.user.role === "admin" ? `
          <div class="field">
            <label for="customerId">Customer</label>
            <select id="customerId">
              ${optionList(state.customers, selectedCustomer, (customer) => `${customer.name} (${customer.email})`)}
            </select>
          </div>
        ` : ""}
        <div class="split">
          <div class="card stack">
            <h3 class="section-title">Pickup</h3>
            <div class="form-grid">
              <div class="field"><label for="pickupLine1">Address</label><input id="pickupLine1" value="${defaultOrderValue("pickupLine1", "21 Janpath Road")}"></div>
              <div class="field"><label for="pickupArea">Area</label><input id="pickupArea" value="${defaultOrderValue("pickupArea", "Connaught Place")}"></div>
              <div class="field"><label for="pickupPincode">Pincode</label><input id="pickupPincode" value="${defaultOrderValue("pickupPincode", "110001")}"></div>
              <div class="field"><label for="pickupLat">Lat</label><input id="pickupLat" type="number" step="0.0001" value="${defaultOrderValue("pickupLat", "28.627")}"></div>
              <div class="field"><label for="pickupLng">Lng</label><input id="pickupLng" type="number" step="0.0001" value="${defaultOrderValue("pickupLng", "77.219")}"></div>
            </div>
          </div>
          <div class="card stack">
            <h3 class="section-title">Drop</h3>
            <div class="form-grid">
              <div class="field"><label for="dropLine1">Address</label><input id="dropLine1" value="${defaultOrderValue("dropLine1", "17 Press Enclave Road")}"></div>
              <div class="field"><label for="dropArea">Area</label><input id="dropArea" value="${defaultOrderValue("dropArea", "Saket")}"></div>
              <div class="field"><label for="dropPincode">Pincode</label><input id="dropPincode" value="${defaultOrderValue("dropPincode", "110030")}"></div>
              <div class="field"><label for="dropLat">Lat</label><input id="dropLat" type="number" step="0.0001" value="${defaultOrderValue("dropLat", "28.524")}"></div>
              <div class="field"><label for="dropLng">Lng</label><input id="dropLng" type="number" step="0.0001" value="${defaultOrderValue("dropLng", "77.206")}"></div>
            </div>
          </div>
        </div>
        <div class="card">
          <h3 class="section-title">Shipment</h3>
          <div class="form-grid">
            <div class="field"><label for="lengthCm">Length cm</label><input id="lengthCm" type="number" min="1" step="0.1" value="${defaultOrderValue("lengthCm", "35")}"></div>
            <div class="field"><label for="breadthCm">Breadth cm</label><input id="breadthCm" type="number" min="1" step="0.1" value="${defaultOrderValue("breadthCm", "24")}"></div>
            <div class="field"><label for="heightCm">Height cm</label><input id="heightCm" type="number" min="1" step="0.1" value="${defaultOrderValue("heightCm", "18")}"></div>
            <div class="field"><label for="actualWeightKg">Actual kg</label><input id="actualWeightKg" type="number" min="0.1" step="0.1" value="${defaultOrderValue("actualWeightKg", "3.2")}"></div>
            <div class="field"><label for="orderType">Order type</label><select id="orderType"><option ${currentOrderType === "B2C" ? "selected" : ""}>B2C</option><option ${currentOrderType === "B2B" ? "selected" : ""}>B2B</option></select></div>
            <div class="field"><label for="paymentType">Payment</label><select id="paymentType"><option ${currentPaymentType === "Prepaid" ? "selected" : ""}>Prepaid</option><option ${currentPaymentType === "COD" ? "selected" : ""}>COD</option></select></div>
            <div class="field"><label for="scheduledDate">Scheduled date</label><input id="scheduledDate" type="date" value="${escapeHtml(currentScheduledDate)}"></div>
            <div class="field"><label for="autoAssign">Auto assign</label><select id="autoAssign"><option value="false" ${currentAutoAssign === "false" ? "selected" : ""}>After creation</option><option value="true" ${currentAutoAssign === "true" ? "selected" : ""}>Immediately</option></select></div>
          </div>
        </div>
        <div class="inline">
          <button class="btn primary" data-action="quote-order">Get quote</button>
          <button class="btn ${quote ? "primary" : ""}" data-action="create-order" ${quote ? "" : "disabled"}>Confirm order</button>
        </div>
        ${quote ? renderQuote(quote) : ""}
      </div>
    </section>
  `;
}

function renderQuote(quote) {
  return `
    <div class="quote">
      <div class="cards-grid">
        <div><span class="muted">Pickup zone</span><strong class="order-title">${escapeHtml(quote.pickupZone.name)}</strong></div>
        <div><span class="muted">Drop zone</span><strong class="order-title">${escapeHtml(quote.dropZone.name)}</strong></div>
        <div><span class="muted">Volumetric kg</span><strong class="order-title">${quote.package.volumetricWeightKg}</strong></div>
        <div><span class="muted">Billable kg</span><strong class="order-title">${quote.package.billableWeightKg}</strong></div>
      </div>
      <div class="quote-total">
        <span>Total charge</span>
        <span>${money(quote.chargeBreakdown.total)}</span>
      </div>
      <div class="muted">
        Base ${money(quote.chargeBreakdown.baseCharge)} + extra ${money(quote.chargeBreakdown.additionalCharge)} + COD ${money(quote.chargeBreakdown.codSurcharge)}
      </div>
    </div>
  `;
}

function collectOrderPayload() {
  return {
    customerId: state.user.role === "admin" ? value("customerId") : undefined,
    pickup: {
      line1: value("pickupLine1"),
      area: value("pickupArea"),
      pincode: value("pickupPincode"),
      lat: numberOrNull("pickupLat"),
      lng: numberOrNull("pickupLng")
    },
    drop: {
      line1: value("dropLine1"),
      area: value("dropArea"),
      pincode: value("dropPincode"),
      lat: numberOrNull("dropLat"),
      lng: numberOrNull("dropLng")
    },
    package: {
      lengthCm: Number(value("lengthCm")),
      breadthCm: Number(value("breadthCm")),
      heightCm: Number(value("heightCm")),
      actualWeightKg: Number(value("actualWeightKg"))
    },
    orderType: value("orderType"),
    paymentType: value("paymentType"),
    scheduledDate: value("scheduledDate"),
    autoAssign: value("autoAssign") === "true"
  };
}

function renderOrders() {
  const isAdmin = state.user.role === "admin";
  const orders = state.orders || [];
  const selected = orders.find((order) => order.id === state.selectedOrderId) || orders[0];
  if (selected && selected.id !== state.selectedOrderId) state.selectedOrderId = selected.id;

  return `
    <section class="panel">
      <div class="panel-header">
        <h2>${state.user.role === "agent" ? "Assigned Orders" : "Orders"}</h2>
        <span class="badge">${orders.length}</span>
      </div>
      ${isAdmin ? renderOrderFilters() : ""}
      ${orders.length ? renderOrderTable(orders) : `<div class="empty">No orders found.</div>`}
    </section>
    ${selected ? renderOrderDetails(selected) : ""}
  `;
}

function renderOrderFilters() {
  return `
    <div class="toolbar">
      <div class="field">
        <label for="filterStatus">Status</label>
        <select id="filterStatus">
          <option value="">All</option>
          ${(state.meta.statuses || []).map((status) => `<option value="${status}" ${state.filters.status === status ? "selected" : ""}>${status}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label for="filterZone">Zone</label>
        <select id="filterZone">
          <option value="">All</option>
          ${optionList(state.zones, state.filters.zoneId)}
        </select>
      </div>
      <div class="field">
        <label for="filterAgent">Agent</label>
        <select id="filterAgent">
          <option value="">All</option>
          ${optionList(state.agents, state.filters.agentId, (agent) => agent.user?.name || agent.id)}
        </select>
      </div>
      <button class="btn primary" data-action="apply-filters">Apply</button>
      <button class="btn ghost" data-action="reset-filters">Reset</button>
    </div>
  `;
}

function renderOrderTable(orders) {
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Order</th>
            <th>Customer</th>
            <th>Route</th>
            <th>Status</th>
            <th>Agent</th>
            <th>Charge</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${orders.map((order) => `
            <tr>
              <td><strong>${escapeHtml(order.id)}</strong><div class="muted">${shortDate(order.createdAt)}</div></td>
              <td>${escapeHtml(order.customer?.name || customerName(order.customerId))}</td>
              <td>${escapeHtml(order.pickupZone?.name || zoneName(order.pickupZoneId))} to ${escapeHtml(order.dropZone?.name || zoneName(order.dropZoneId))}</td>
              <td>${badge(order.status)}</td>
              <td>${escapeHtml(order.agent?.user?.name || agentName(order.agentId))}</td>
              <td>${money(order.chargeBreakdown.total)}</td>
              <td><button class="btn small" data-action="select-order" data-order-id="${order.id}">Open</button></td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderOrderDetails(order) {
  return `
    <section class="details-grid">
      <div class="panel stack">
        <div class="panel-header">
          <div>
            <h2>${escapeHtml(order.id)}</h2>
            <span class="muted">${escapeHtml(order.orderType)} · ${escapeHtml(order.paymentType)}</span>
          </div>
          ${badge(order.status)}
        </div>
        <div class="cards-grid">
          <div class="card"><span class="muted">Customer</span><strong class="order-title">${escapeHtml(order.customer?.name || customerName(order.customerId))}</strong></div>
          <div class="card"><span class="muted">Agent</span><strong class="order-title">${escapeHtml(order.agent?.user?.name || "Unassigned")}</strong></div>
          <div class="card"><span class="muted">Scheduled</span><strong class="order-title">${shortDate(order.scheduledDate)}</strong></div>
          <div class="card"><span class="muted">Charge</span><strong class="order-title">${money(order.chargeBreakdown.total)}</strong></div>
        </div>
        <div class="split">
          <div class="card">
            <strong>Pickup</strong>
            <div>${escapeHtml(order.pickup.line1)}</div>
            <div class="muted">${escapeHtml(order.pickup.area)} ${escapeHtml(order.pickup.pincode)}</div>
          </div>
          <div class="card">
            <strong>Drop</strong>
            <div>${escapeHtml(order.drop.line1)}</div>
            <div class="muted">${escapeHtml(order.drop.area)} ${escapeHtml(order.drop.pincode)}</div>
          </div>
        </div>
        <div class="quote">
          <div class="cards-grid">
            <div><span class="muted">Actual kg</span><strong class="order-title">${order.package.actualWeightKg}</strong></div>
            <div><span class="muted">Volumetric kg</span><strong class="order-title">${order.package.volumetricWeightKg}</strong></div>
            <div><span class="muted">Billable kg</span><strong class="order-title">${order.package.billableWeightKg}</strong></div>
            <div><span class="muted">COD</span><strong class="order-title">${money(order.chargeBreakdown.codSurcharge)}</strong></div>
          </div>
        </div>
        ${order.failedReason ? `<div class="card"><strong>Failed reason</strong><div>${escapeHtml(order.failedReason)}</div></div>` : ""}
        ${renderOrderActions(order)}
      </div>
      <div class="panel">
        <div class="panel-header">
          <h2>Tracking Timeline</h2>
          <span class="badge">${order.trackingHistory.length}</span>
        </div>
        <ol class="timeline">
          ${order.trackingHistory.map((event) => `
            <li>
              <span class="dot"></span>
              <div class="timeline-card">
                <strong>${escapeHtml(event.status)}</strong>
                <div>${escapeHtml(event.note || "")}</div>
                <div class="muted">${shortDate(event.createdAt)} · ${escapeHtml(event.actorName)} (${escapeHtml(event.actorRole)})</div>
              </div>
            </li>
          `).join("")}
        </ol>
      </div>
    </section>
  `;
}

function renderOrderActions(order) {
  if (state.user.role === "admin") {
    return `
      <div class="actions-panel">
        <strong>Admin actions</strong>
        <div class="inline">
          <select id="manualAgentId">
            <option value="">Select agent</option>
            ${state.agents.map((agent) => `
              <option value="${agent.id}">${escapeHtml(agent.user?.name || agent.id)} · ${escapeHtml(agent.zone?.name || zoneName(agent.zoneId))} · ${agent.available ? "available" : "busy"}</option>
            `).join("")}
          </select>
          <button class="btn primary" data-action="manual-assign" data-order-id="${order.id}">Assign</button>
          <button class="btn" data-action="auto-assign" data-order-id="${order.id}">Auto assign</button>
        </div>
        <div class="inline">
          <select id="statusSelect">
            ${(state.meta.statuses || []).map((status) => `<option value="${status}" ${status === order.status ? "selected" : ""}>${status}</option>`).join("")}
          </select>
          <input id="statusNote" placeholder="Status note">
          <input id="failedReason" placeholder="Failed reason">
          <button class="btn warn" data-action="update-status" data-order-id="${order.id}">Update status</button>
        </div>
      </div>
    `;
  }
  if (state.user.role === "agent" && !["Delivered", "Failed"].includes(order.status)) {
    return `
      <div class="actions-panel">
        <strong>Delivery update</strong>
        <div class="inline">
          <select id="statusSelect">
            ${["Picked Up", "In Transit", "Out for Delivery", "Delivered", "Failed"].map((status) => `<option value="${status}">${status}</option>`).join("")}
          </select>
          <input id="statusNote" placeholder="Status note">
          <input id="failedReason" placeholder="Failed reason">
          <button class="btn primary" data-action="update-status" data-order-id="${order.id}">Update</button>
        </div>
      </div>
    `;
  }
  if (state.user.role === "customer" && order.status === "Failed") {
    return `
      <div class="actions-panel">
        <strong>Reschedule</strong>
        <div class="inline">
          <input id="rescheduleDate" type="date">
          <button class="btn primary" data-action="reschedule" data-order-id="${order.id}">Submit date</button>
        </div>
      </div>
    `;
  }
  return "";
}

function renderConfig() {
  const zone = state.zones.find((candidate) => candidate.id === state.editZoneId) || {};
  const rate = state.rateCards.find((candidate) => candidate.id === state.editRateId) || {};
  return `
    <section class="panel">
      <div class="panel-header">
        <h2>Zones</h2>
        <button class="btn ghost" data-action="clear-zone-form">New zone</button>
      </div>
      <div class="form-grid">
        <div class="field"><label for="zoneName">Name</label><input id="zoneName" value="${escapeHtml(zone.name || "")}"></div>
        <div class="field"><label for="zoneAreas">Areas</label><input id="zoneAreas" value="${escapeHtml((zone.areas || []).join(", "))}"></div>
        <div class="field"><label for="zonePincodes">Pincodes</label><input id="zonePincodes" value="${escapeHtml((zone.pincodes || []).join(", "))}"></div>
        <div class="field"><label for="zoneLat">Lat</label><input id="zoneLat" type="number" step="0.0001" value="${escapeHtml(zone.centroid?.lat || "")}"></div>
        <div class="field"><label for="zoneLng">Lng</label><input id="zoneLng" type="number" step="0.0001" value="${escapeHtml(zone.centroid?.lng || "")}"></div>
        <div class="field"><label>&nbsp;</label><button class="btn primary" data-action="save-zone">${state.editZoneId ? "Save zone" : "Add zone"}</button></div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Areas</th><th>Pincodes</th><th>Centroid</th><th></th></tr></thead>
          <tbody>
            ${state.zones.map((item) => `
              <tr>
                <td><strong>${escapeHtml(item.name)}</strong></td>
                <td>${escapeHtml(item.areas.join(", "))}</td>
                <td>${escapeHtml(item.pincodes.join(", "))}</td>
                <td>${item.centroid.lat}, ${item.centroid.lng}</td>
                <td><button class="btn small" data-action="edit-zone" data-zone-id="${item.id}">Edit</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </section>
    <section class="panel">
      <div class="panel-header">
        <h2>Rate cards</h2>
        <button class="btn ghost" data-action="clear-rate-form">New rate</button>
      </div>
      <div class="form-grid">
        <div class="field"><label for="rateOrderType">Type</label><select id="rateOrderType"><option ${rate.orderType === "B2C" ? "selected" : ""}>B2C</option><option ${rate.orderType === "B2B" ? "selected" : ""}>B2B</option></select></div>
        <div class="field"><label for="rateFromZone">From</label><select id="rateFromZone">${optionList(state.zones, rate.fromZoneId)}</select></div>
        <div class="field"><label for="rateToZone">To</label><select id="rateToZone">${optionList(state.zones, rate.toZoneId)}</select></div>
        <div class="field"><label for="rateBaseKg">Base kg</label><input id="rateBaseKg" type="number" step="0.1" value="${escapeHtml(rate.baseKg || 1)}"></div>
        <div class="field"><label for="rateBaseCharge">Base charge</label><input id="rateBaseCharge" type="number" step="1" value="${escapeHtml(rate.baseCharge || "")}"></div>
        <div class="field"><label for="rateAdditionalCharge">Extra kg charge</label><input id="rateAdditionalCharge" type="number" step="1" value="${escapeHtml(rate.additionalKgCharge || "")}"></div>
        <div class="field"><label>&nbsp;</label><button class="btn primary" data-action="save-rate">${state.editRateId ? "Save rate" : "Add rate"}</button></div>
      </div>
      <div class="toolbar">
        <div class="field"><label for="codB2C">B2C COD</label><input id="codB2C" type="number" value="${escapeHtml(state.codSurcharges.B2C || "")}"></div>
        <div class="field"><label for="codB2B">B2B COD</label><input id="codB2B" type="number" value="${escapeHtml(state.codSurcharges.B2B || "")}"></div>
        <button class="btn warn" data-action="save-cod">Save COD</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Type</th><th>From</th><th>To</th><th>Base</th><th>Extra kg</th><th></th></tr></thead>
          <tbody>
            ${state.rateCards.map((item) => `
              <tr>
                <td>${escapeHtml(item.orderType)}</td>
                <td>${escapeHtml(zoneName(item.fromZoneId))}</td>
                <td>${escapeHtml(zoneName(item.toZoneId))}</td>
                <td>${money(item.baseCharge)} / ${item.baseKg} kg</td>
                <td>${money(item.additionalKgCharge)}</td>
                <td><button class="btn small" data-action="edit-rate" data-rate-id="${item.id}">Edit</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderAgents() {
  return `
    <section class="panel">
      <div class="panel-header">
        <h2>Agents</h2>
        <span class="badge">${state.agents.length}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Agent</th><th>Zone</th><th>Status</th><th>Location</th><th></th></tr></thead>
          <tbody>
            ${state.agents.map((agent) => `
              <tr>
                <td><strong>${escapeHtml(agent.user?.name || agent.id)}</strong><div class="muted">${escapeHtml(agent.user?.email || "")}</div></td>
                <td>
                  <select id="agentZone_${agent.id}">
                    ${optionList(state.zones, agent.zoneId)}
                  </select>
                </td>
                <td>${agent.available ? `<span class="badge available">Available</span>` : `<span class="badge busy">Busy</span>`}</td>
                <td>
                  <div class="inline">
                    <input id="agentLat_${agent.id}" type="number" step="0.0001" value="${agent.currentLocation.lat}">
                    <input id="agentLng_${agent.id}" type="number" step="0.0001" value="${agent.currentLocation.lng}">
                  </div>
                </td>
                <td><button class="btn small" data-action="save-agent" data-agent-id="${agent.id}">Save</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderAvailability() {
  const agent = state.agents[0] || state.meAgent;
  if (!agent) return `<section class="panel"><div class="empty">Agent profile not found.</div></section>`;
  return `
    <section class="panel">
      <div class="panel-header">
        <h2>Availability</h2>
        ${agent.available ? `<span class="badge available">Available</span>` : `<span class="badge busy">Busy</span>`}
      </div>
      <div class="cards-grid">
        <div class="card"><span class="muted">Zone</span><strong class="order-title">${escapeHtml(agent.zone?.name || zoneName(agent.zoneId))}</strong></div>
        <div class="card"><span class="muted">Active order</span><strong class="order-title">${escapeHtml(agent.activeOrderId || "None")}</strong></div>
        <div class="card"><span class="muted">Lat</span><strong class="order-title">${agent.currentLocation.lat}</strong></div>
        <div class="card"><span class="muted">Lng</span><strong class="order-title">${agent.currentLocation.lng}</strong></div>
      </div>
      <div class="toolbar">
        <div class="field"><label for="meAvailable">Availability</label><select id="meAvailable" ${agent.activeOrderId ? "disabled" : ""}><option value="true" ${agent.available ? "selected" : ""}>Available</option><option value="false" ${!agent.available ? "selected" : ""}>Unavailable</option></select></div>
        <div class="field"><label for="meLat">Lat</label><input id="meLat" type="number" step="0.0001" value="${agent.currentLocation.lat}"></div>
        <div class="field"><label for="meLng">Lng</label><input id="meLng" type="number" step="0.0001" value="${agent.currentLocation.lng}"></div>
        <button class="btn primary" data-action="update-agent-me">Save</button>
      </div>
    </section>
  `;
}

function renderNotifications() {
  return `
    <section class="panel">
      <div class="panel-header">
        <h2>Notifications</h2>
        <span class="badge">${state.notifications.length}</span>
      </div>
      ${state.notifications.length ? `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Subject</th><th>Order</th><th>Channels</th><th>Message</th></tr></thead>
            <tbody>
              ${state.notifications.map((notification) => `
                <tr>
                  <td>${shortDate(notification.createdAt)}</td>
                  <td><strong>${escapeHtml(notification.subject)}</strong></td>
                  <td>${escapeHtml(notification.orderId)}</td>
                  <td>${notification.channels.map((channel) => `<span class="badge">${escapeHtml(channel)}</span>`).join(" ")}</td>
                  <td>${escapeHtml(notification.message)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      ` : `<div class="empty">No notifications yet.</div>`}
    </section>
  `;
}

async function login(email, password) {
  const result = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password })
  });
  state.token = result.token;
  localStorage.setItem("lmd_token", result.token);
  state.user = result.user;
  state.view = defaultView();
  await hydrate();
  renderShell();
  toast(`Signed in as ${result.user.name}`);
}

async function registerCustomer() {
  const result = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: value("authName"),
      email: value("authEmail"),
      password: value("authPassword"),
      phone: value("authPhone"),
      address: value("authAddress")
    })
  });
  state.token = result.token;
  localStorage.setItem("lmd_token", result.token);
  state.user = result.user;
  state.view = defaultView();
  await hydrate();
  renderShell();
  toast("Account created");
}

async function refresh() {
  await hydrate();
  renderShell();
}

async function handleAction(button) {
  const action = button.dataset.action;
  if (!action) return;

  if (action === "auth-mode") {
    state.loginMode = button.dataset.mode;
    renderAuth();
    return;
  }
  if (action === "demo-login") {
    await login(button.dataset.email, button.dataset.password);
    return;
  }
  if (action === "set-view") {
    state.view = button.dataset.view;
    state.quote = null;
    await refresh();
    return;
  }
  if (action === "logout") {
    logout();
    return;
  }
  if (action === "refresh") {
    await refresh();
    toast("Updated");
    return;
  }
  if (action === "quote-order") {
    state.orderDraft = collectOrderPayload();
    const result = await api("/api/orders/quote", {
      method: "POST",
      body: JSON.stringify(state.orderDraft)
    });
    state.quote = result.quote;
    renderShell();
    toast("Quote ready");
    return;
  }
  if (action === "create-order") {
    if (!state.quote) return;
    const payload = state.orderDraft || collectOrderPayload();
    const result = await api("/api/orders", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    state.quote = null;
    state.orderDraft = null;
    state.view = "orders";
    state.selectedOrderId = result.order.id;
    await hydrate();
    renderShell();
    toast("Order created");
    return;
  }
  if (action === "select-order") {
    state.selectedOrderId = button.dataset.orderId;
    renderShell();
    return;
  }
  if (action === "apply-filters") {
    state.filters = {
      status: value("filterStatus"),
      zoneId: value("filterZone"),
      agentId: value("filterAgent")
    };
    await refresh();
    return;
  }
  if (action === "reset-filters") {
    state.filters = { status: "", zoneId: "", agentId: "" };
    await refresh();
    return;
  }
  if (action === "auto-assign") {
    await api(`/api/orders/${button.dataset.orderId}/assign`, {
      method: "POST",
      body: JSON.stringify({ mode: "auto" })
    });
    await refresh();
    toast("Order auto-assigned");
    return;
  }
  if (action === "manual-assign") {
    await api(`/api/orders/${button.dataset.orderId}/assign`, {
      method: "POST",
      body: JSON.stringify({ agentId: value("manualAgentId") })
    });
    await refresh();
    toast("Order assigned");
    return;
  }
  if (action === "update-status") {
    await api(`/api/orders/${button.dataset.orderId}/status`, {
      method: "PATCH",
      body: JSON.stringify({
        status: value("statusSelect"),
        note: value("statusNote"),
        failedReason: value("failedReason")
      })
    });
    await refresh();
    toast("Status updated");
    return;
  }
  if (action === "reschedule") {
    await api(`/api/orders/${button.dataset.orderId}/reschedule`, {
      method: "POST",
      body: JSON.stringify({ date: value("rescheduleDate") })
    });
    await refresh();
    toast("Delivery rescheduled");
    return;
  }
  if (action === "edit-zone") {
    state.editZoneId = button.dataset.zoneId;
    renderShell();
    return;
  }
  if (action === "clear-zone-form") {
    state.editZoneId = null;
    renderShell();
    return;
  }
  if (action === "save-zone") {
    const body = {
      name: value("zoneName"),
      areas: value("zoneAreas"),
      pincodes: value("zonePincodes"),
      centroid: {
        lat: Number(value("zoneLat")),
        lng: Number(value("zoneLng"))
      }
    };
    await api(state.editZoneId ? `/api/admin/zones/${state.editZoneId}` : "/api/admin/zones", {
      method: state.editZoneId ? "PUT" : "POST",
      body: JSON.stringify(body)
    });
    state.editZoneId = null;
    await refresh();
    toast("Zone saved");
    return;
  }
  if (action === "edit-rate") {
    state.editRateId = button.dataset.rateId;
    renderShell();
    return;
  }
  if (action === "clear-rate-form") {
    state.editRateId = null;
    renderShell();
    return;
  }
  if (action === "save-rate") {
    const body = {
      orderType: value("rateOrderType"),
      fromZoneId: value("rateFromZone"),
      toZoneId: value("rateToZone"),
      baseKg: Number(value("rateBaseKg")),
      baseCharge: Number(value("rateBaseCharge")),
      additionalKgCharge: Number(value("rateAdditionalCharge"))
    };
    await api(state.editRateId ? `/api/admin/rate-cards/${state.editRateId}` : "/api/admin/rate-cards", {
      method: state.editRateId ? "PUT" : "POST",
      body: JSON.stringify(body)
    });
    state.editRateId = null;
    await refresh();
    toast("Rate card saved");
    return;
  }
  if (action === "save-cod") {
    await api("/api/admin/cod-surcharges", {
      method: "PATCH",
      body: JSON.stringify({
        B2C: Number(value("codB2C")),
        B2B: Number(value("codB2B"))
      })
    });
    await refresh();
    toast("COD surcharge saved");
    return;
  }
  if (action === "save-agent") {
    const id = button.dataset.agentId;
    await api(`/api/admin/agents/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        zoneId: value(`agentZone_${id}`),
        currentLocation: {
          lat: Number(value(`agentLat_${id}`)),
          lng: Number(value(`agentLng_${id}`))
        }
      })
    });
    await refresh();
    toast("Agent saved");
    return;
  }
  if (action === "update-agent-me") {
    await api("/api/agents/me", {
      method: "PATCH",
      body: JSON.stringify({
        available: value("meAvailable") === "true",
        currentLocation: {
          lat: Number(value("meLat")),
          lng: Number(value("meLng"))
        }
      })
    });
    await refresh();
    toast("Availability saved");
  }
}

app.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  event.preventDefault();
  try {
    await handleAction(button);
  } catch (error) {
    toast(error.message, "error");
  }
});

app.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (event.target.id !== "auth-form") return;
  try {
    if (state.loginMode === "login") {
      await login(value("authEmail"), value("authPassword"));
    } else {
      await registerCustomer();
    }
  } catch (error) {
    toast(error.message, "error");
  }
});

(async function init() {
  if (!state.token) {
    renderAuth();
    return;
  }
  try {
    await hydrate();
    renderShell();
  } catch {
    logout(false);
  }
})();
