const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_HOURS || 12) * 60 * 60 * 1000;
const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, "db.json");
const SEED_FILE = path.join(DATA_DIR, "seed.json");
const PUBLIC_DIR = path.join(__dirname, "public");

const sessions = new Map();
const ORDER_STATUSES = [
  "Created",
  "Assigned",
  "Picked Up",
  "In Transit",
  "Out for Delivery",
  "Delivered",
  "Failed",
  "Rescheduled"
];

class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function fail(status, message, details) {
  throw new HttpError(status, message, details);
}

function now() {
  return new Date().toISOString();
}

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

function hashPassword(password) {
  return crypto.createHash("sha256").update(String(password || "")).digest("hex");
}

function ensureDatabase() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.copyFileSync(SEED_FILE, DB_FILE);
  }
}

function readDb() {
  ensureDatabase();
  return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
}

function writeDb(db) {
  const tempPath = `${DB_FILE}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(db, null, 2)}\n`);
  fs.renameSync(tempPath, DB_FILE);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function sendNoContent(res) {
  res.writeHead(204, { "Cache-Control": "no-store" });
  res.end();
}

function sendError(res, error) {
  const status = error instanceof HttpError ? error.status : 500;
  const payload = {
    error: error.message || "Unexpected server error"
  };
  if (error.details) {
    payload.details = error.details;
  }
  if (status === 500) {
    console.error(error);
  }
  sendJson(res, status, payload);
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        req.destroy();
        reject(new HttpError(413, "Request body is too large"));
      }
    });
    req.on("end", () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new HttpError(400, "Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function publicUser(user) {
  if (!user) return null;
  const { passwordHash, ...safe } = user;
  return safe;
}

function getZone(db, zoneId) {
  return db.zones.find((zone) => zone.id === zoneId) || null;
}

function getUser(db, userId) {
  return db.users.find((user) => user.id === userId) || null;
}

function getAgent(db, agentId) {
  return db.agents.find((agent) => agent.id === agentId) || null;
}

function getAgentByUser(db, userId) {
  return db.agents.find((agent) => agent.userId === userId) || null;
}

function actorFromUser(user) {
  return {
    id: user.id,
    role: user.role,
    name: user.name
  };
}

function cleanExpiredSessions() {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [token, session] of sessions.entries()) {
    if (session.createdAt < cutoff) {
      sessions.delete(token);
    }
  }
}

function requireAuth(req, db) {
  cleanExpiredSessions();
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const session = sessions.get(token);
  if (!session) {
    fail(401, "Authentication required");
  }
  const user = getUser(db, session.userId);
  if (!user) {
    sessions.delete(token);
    fail(401, "Session user no longer exists");
  }
  return user;
}

function requireRole(user, roles) {
  const allowed = Array.isArray(roles) ? roles : [roles];
  if (!allowed.includes(user.role)) {
    fail(403, "You do not have permission for this action");
  }
}

function toNumber(value, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    fail(400, `${label} must be a number`);
  }
  return parsed;
}

function positiveNumber(value, label) {
  const parsed = toNumber(value, label);
  if (parsed <= 0) {
    fail(400, `${label} must be greater than zero`);
  }
  return parsed;
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

function normalize(value) {
  return String(value || "").trim().toLowerCase();
}

function haversineKm(a, b) {
  if (!a || !b || !Number.isFinite(Number(a.lat)) || !Number.isFinite(Number(a.lng)) || !Number.isFinite(Number(b.lat)) || !Number.isFinite(Number(b.lng))) {
    return Infinity;
  }
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const earthKm = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earthKm * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function detectZone(db, address, label) {
  if (!address || typeof address !== "object") {
    fail(400, `${label} address is required`);
  }
  const pincode = String(address.pincode || "").trim();
  if (pincode) {
    const byPincode = db.zones.find((zone) => zone.pincodes.includes(pincode));
    if (byPincode) {
      return { zone: byPincode, reason: "pincode" };
    }
  }
  const area = normalize(address.area);
  if (area) {
    const byArea = db.zones.find((zone) => zone.areas.some((candidate) => normalize(candidate) === area));
    if (byArea) {
      return { zone: byArea, reason: "area" };
    }
  }
  const location = {
    lat: Number(address.lat),
    lng: Number(address.lng)
  };
  if (Number.isFinite(location.lat) && Number.isFinite(location.lng)) {
    const nearest = db.zones
      .map((zone) => ({ zone, km: haversineKm(location, zone.centroid) }))
      .sort((a, b) => a.km - b.km)[0];
    if (nearest && Number.isFinite(nearest.km)) {
      return { zone: nearest.zone, reason: "nearest centroid", distanceKm: round2(nearest.km) };
    }
  }
  fail(422, `Unable to detect ${label} zone from pincode, area, or coordinates`);
}

function findRateCard(db, orderType, pickupZoneId, dropZoneId) {
  return db.rateCards.find((rate) => (
    rate.orderType === orderType &&
    rate.fromZoneId === pickupZoneId &&
    rate.toZoneId === dropZoneId
  ));
}

function calculateQuote(db, payload) {
  const orderType = String(payload.orderType || "").toUpperCase();
  const paymentType = String(payload.paymentType || "");
  if (!["B2B", "B2C"].includes(orderType)) {
    fail(400, "orderType must be B2B or B2C");
  }
  if (!["Prepaid", "COD"].includes(paymentType)) {
    fail(400, "paymentType must be Prepaid or COD");
  }

  const pkg = payload.package || {};
  const lengthCm = positiveNumber(pkg.lengthCm, "lengthCm");
  const breadthCm = positiveNumber(pkg.breadthCm, "breadthCm");
  const heightCm = positiveNumber(pkg.heightCm, "heightCm");
  const actualWeightKg = positiveNumber(pkg.actualWeightKg, "actualWeightKg");
  const volumetricWeightKg = round2((lengthCm * breadthCm * heightCm) / 5000);
  const rawBillableWeightKg = Math.max(actualWeightKg, volumetricWeightKg);
  const billableWeightKg = Math.ceil(rawBillableWeightKg);

  const pickupDetection = detectZone(db, payload.pickup, "pickup");
  const dropDetection = detectZone(db, payload.drop, "drop");
  const rateCard = findRateCard(db, orderType, pickupDetection.zone.id, dropDetection.zone.id);
  if (!rateCard) {
    fail(422, "No rate card configured for this order type and zone pair", {
      orderType,
      pickupZoneId: pickupDetection.zone.id,
      dropZoneId: dropDetection.zone.id
    });
  }

  const baseKg = Number(rateCard.baseKg);
  const additionalKg = Math.max(0, billableWeightKg - baseKg);
  const additionalCharge = additionalKg * Number(rateCard.additionalKgCharge);
  const codSurcharge = paymentType === "COD" ? Number(db.codSurcharges[orderType] || 0) : 0;
  const total = Number(rateCard.baseCharge) + additionalCharge + codSurcharge;

  return {
    orderType,
    paymentType,
    pickupZone: {
      id: pickupDetection.zone.id,
      name: pickupDetection.zone.name,
      reason: pickupDetection.reason
    },
    dropZone: {
      id: dropDetection.zone.id,
      name: dropDetection.zone.name,
      reason: dropDetection.reason
    },
    package: {
      lengthCm,
      breadthCm,
      heightCm,
      actualWeightKg,
      volumetricWeightKg,
      rawBillableWeightKg: round2(rawBillableWeightKg),
      billableWeightKg
    },
    chargeBreakdown: {
      rateCardId: rateCard.id,
      baseCharge: Number(rateCard.baseCharge),
      baseKg,
      additionalKg,
      additionalCharge,
      codSurcharge,
      total,
      currency: "INR"
    }
  };
}

function addHistory(order, status, actor, note) {
  order.status = status;
  order.updatedAt = now();
  order.trackingHistory.push({
    id: uid("trk"),
    status,
    note: note || "",
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.name,
    createdAt: order.updatedAt
  });
}

function createNotification(db, order, subject, message, channels = ["email", "sms"]) {
  const notification = {
    id: uid("ntf"),
    orderId: order.id,
    userId: order.customerId,
    channels,
    subject,
    message,
    status: "queued",
    createdAt: now()
  };
  db.notifications.push(notification);
  console.log(`[notification:${channels.join("+")}] ${subject} -> ${message}`);
  return notification;
}

function orderLocation(order) {
  if (Number.isFinite(Number(order.pickup.lat)) && Number.isFinite(Number(order.pickup.lng))) {
    return {
      lat: Number(order.pickup.lat),
      lng: Number(order.pickup.lng)
    };
  }
  return null;
}

function findNearestAvailableAgent(db, order) {
  const pickupZone = getZone(db, order.pickupZoneId);
  const location = orderLocation(order) || (pickupZone ? pickupZone.centroid : null);
  return db.agents
    .filter((agent) => agent.available && !agent.activeOrderId)
    .map((agent) => {
      const sameZoneBonusKm = agent.zoneId === order.pickupZoneId ? -5 : 0;
      return {
        agent,
        score: haversineKm(agent.currentLocation, location) + sameZoneBonusKm
      };
    })
    .sort((a, b) => a.score - b.score)[0]?.agent || null;
}

function assignAgent(db, order, agent, actor, note) {
  if (!agent) {
    fail(422, "No available delivery agent found");
  }
  const previousAgent = order.agentId ? getAgent(db, order.agentId) : null;
  if (previousAgent && previousAgent.id !== agent.id) {
    previousAgent.available = true;
    previousAgent.activeOrderId = null;
  }
  agent.available = false;
  agent.activeOrderId = order.id;
  order.agentId = agent.id;
  const status = ["Created", "Failed", "Rescheduled"].includes(order.status) ? "Assigned" : order.status;
  addHistory(order, status, actor, note || `Assigned to ${getUser(db, agent.userId)?.name || "delivery agent"}.`);
  const agentUser = getUser(db, agent.userId);
  createNotification(
    db,
    order,
    "Order Assigned",
    `Your order ${order.id} has been assigned to ${agentUser?.name || "a delivery agent"}.`
  );
}

function freeAgentIfFinal(db, order) {
  if (!["Delivered", "Failed"].includes(order.status) || !order.agentId) {
    return;
  }
  const agent = getAgent(db, order.agentId);
  if (agent) {
    agent.available = true;
    agent.activeOrderId = null;
  }
}

function canAccessOrder(user, db, order) {
  if (user.role === "admin") return true;
  if (user.role === "customer") return order.customerId === user.id;
  if (user.role === "agent") {
    const agent = getAgentByUser(db, user.id);
    return Boolean(agent && order.agentId === agent.id);
  }
  return false;
}

function enrichOrder(db, order) {
  const customer = getUser(db, order.customerId);
  const agent = order.agentId ? getAgent(db, order.agentId) : null;
  const agentUser = agent ? getUser(db, agent.userId) : null;
  const pickupZone = getZone(db, order.pickupZoneId);
  const dropZone = getZone(db, order.dropZoneId);
  return {
    ...order,
    customer: publicUser(customer),
    agent: agent ? {
      ...agent,
      user: publicUser(agentUser),
      zone: getZone(db, agent.zoneId)
    } : null,
    pickupZone,
    dropZone
  };
}

function filterOrdersForUser(db, user, query) {
  let orders = db.orders;
  if (user.role === "customer") {
    orders = orders.filter((order) => order.customerId === user.id);
  } else if (user.role === "agent") {
    const agent = getAgentByUser(db, user.id);
    orders = orders.filter((order) => agent && order.agentId === agent.id);
  }

  if (query.status) {
    orders = orders.filter((order) => order.status === query.status);
  }
  if (query.zoneId) {
    orders = orders.filter((order) => order.pickupZoneId === query.zoneId || order.dropZoneId === query.zoneId);
  }
  if (query.agentId && user.role === "admin") {
    orders = orders.filter((order) => order.agentId === query.agentId);
  }
  return orders
    .slice()
    .sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt))
    .map((order) => enrichOrder(db, order));
}

function serializeAgent(db, agent) {
  return {
    ...agent,
    user: publicUser(getUser(db, agent.userId)),
    zone: getZone(db, agent.zoneId),
    activeOrder: agent.activeOrderId ? enrichOrder(db, db.orders.find((order) => order.id === agent.activeOrderId)) : null
  };
}

function validateAddress(address, label) {
  if (!address || typeof address !== "object") {
    fail(400, `${label} address is required`);
  }
  return {
    line1: String(address.line1 || "").trim(),
    area: String(address.area || "").trim(),
    pincode: String(address.pincode || "").trim(),
    lat: Number.isFinite(Number(address.lat)) ? Number(address.lat) : null,
    lng: Number.isFinite(Number(address.lng)) ? Number(address.lng) : null
  };
}

function requireExistingCustomer(db, customerId) {
  const customer = getUser(db, customerId);
  if (!customer || customer.role !== "customer") {
    fail(422, "A valid customer is required");
  }
  return customer;
}

function createOrder(db, body, user) {
  const customerId = user.role === "admin" ? body.customerId : user.id;
  requireExistingCustomer(db, customerId);
  const quote = calculateQuote(db, body);
  const timestamp = now();
  const actor = actorFromUser(user);
  const order = {
    id: uid("ord"),
    customerId,
    createdBy: user.id,
    pickup: validateAddress(body.pickup, "pickup"),
    drop: validateAddress(body.drop, "drop"),
    package: quote.package,
    orderType: quote.orderType,
    paymentType: quote.paymentType,
    pickupZoneId: quote.pickupZone.id,
    dropZoneId: quote.dropZone.id,
    chargeBreakdown: quote.chargeBreakdown,
    status: "Created",
    agentId: null,
    scheduledDate: String(body.scheduledDate || "").trim() || null,
    rescheduleDate: null,
    failedReason: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    trackingHistory: []
  };
  addHistory(order, "Created", actor, "Order created after charge confirmation.");
  db.orders.push(order);
  createNotification(db, order, "Order Created", `Your order ${order.id} was created. Total charge: INR ${quote.chargeBreakdown.total}.`);
  if (body.autoAssign) {
    const agent = findNearestAvailableAgent(db, order);
    assignAgent(db, order, agent, actor, "Auto-assigned to nearest available agent.");
  }
  return enrichOrder(db, order);
}

function upsertZone(db, body, existing) {
  const name = String(body.name || "").trim();
  if (!name) fail(400, "Zone name is required");
  const zone = existing || {
    id: uid("zone"),
    name,
    areas: [],
    pincodes: [],
    centroid: { lat: 0, lng: 0 }
  };
  zone.name = name;
  zone.areas = Array.isArray(body.areas)
    ? body.areas.map(String).map((value) => value.trim()).filter(Boolean)
    : String(body.areas || "").split(",").map((value) => value.trim()).filter(Boolean);
  zone.pincodes = Array.isArray(body.pincodes)
    ? body.pincodes.map(String).map((value) => value.trim()).filter(Boolean)
    : String(body.pincodes || "").split(",").map((value) => value.trim()).filter(Boolean);
  zone.centroid = {
    lat: toNumber(body.centroid?.lat ?? body.lat, "centroid lat"),
    lng: toNumber(body.centroid?.lng ?? body.lng, "centroid lng")
  };
  if (!existing) {
    db.zones.push(zone);
  }
  return zone;
}

function upsertRateCard(db, body, existing) {
  const orderType = String(body.orderType || "").toUpperCase();
  if (!["B2B", "B2C"].includes(orderType)) fail(400, "orderType must be B2B or B2C");
  if (!getZone(db, body.fromZoneId) || !getZone(db, body.toZoneId)) fail(422, "Valid from and to zones are required");
  const duplicate = db.rateCards.find((rate) => (
    rate.id !== existing?.id &&
    rate.orderType === orderType &&
    rate.fromZoneId === body.fromZoneId &&
    rate.toZoneId === body.toZoneId
  ));
  if (duplicate) {
    fail(409, "A rate card already exists for this order type and zone pair");
  }
  const rate = existing || {
    id: uid("rate")
  };
  rate.orderType = orderType;
  rate.fromZoneId = body.fromZoneId;
  rate.toZoneId = body.toZoneId;
  rate.baseKg = positiveNumber(body.baseKg, "baseKg");
  rate.baseCharge = positiveNumber(body.baseCharge, "baseCharge");
  rate.additionalKgCharge = positiveNumber(body.additionalKgCharge, "additionalKgCharge");
  if (!existing) {
    db.rateCards.push(rate);
  }
  return rate;
}

function dashboardStats(db) {
  const byStatus = ORDER_STATUSES.reduce((memo, status) => {
    memo[status] = db.orders.filter((order) => order.status === status).length;
    return memo;
  }, {});
  return {
    orders: db.orders.length,
    activeOrders: db.orders.filter((order) => !["Delivered", "Failed"].includes(order.status)).length,
    availableAgents: db.agents.filter((agent) => agent.available).length,
    revenue: db.orders.reduce((sum, order) => sum + Number(order.chargeBreakdown?.total || 0), 0),
    byStatus
  };
}

async function handleApi(req, res, parsedUrl) {
  const db = readDb();
  const method = req.method;
  const pathname = parsedUrl.pathname;
  const parts = pathname.split("/").filter(Boolean);
  const query = Object.fromEntries(parsedUrl.searchParams.entries());

  if (method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, { ok: true, app: "Last-Mile Delivery Tracker", time: now() });
    return;
  }

  if (method === "POST" && pathname === "/api/auth/login") {
    const body = await parseJsonBody(req);
    const email = normalize(body.email);
    const user = db.users.find((candidate) => normalize(candidate.email) === email);
    if (!user || user.passwordHash !== hashPassword(body.password)) {
      fail(401, "Invalid email or password");
    }
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { userId: user.id, createdAt: Date.now() });
    sendJson(res, 200, { token, user: publicUser(user), sessionTtlHours: SESSION_TTL_MS / 3600000 });
    return;
  }

  if (method === "POST" && pathname === "/api/auth/register") {
    const body = await parseJsonBody(req);
    const name = String(body.name || "").trim();
    const email = normalize(body.email);
    const password = String(body.password || "");
    if (!name || !email || password.length < 6) {
      fail(400, "Name, email, and a password of at least six characters are required");
    }
    if (db.users.some((user) => normalize(user.email) === email)) {
      fail(409, "An account with this email already exists");
    }
    const user = {
      id: uid("usr"),
      name,
      email,
      phone: String(body.phone || "").trim(),
      role: "customer",
      passwordHash: hashPassword(password),
      address: String(body.address || "").trim()
    };
    db.users.push(user);
    writeDb(db);
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { userId: user.id, createdAt: Date.now() });
    sendJson(res, 201, { token, user: publicUser(user), sessionTtlHours: SESSION_TTL_MS / 3600000 });
    return;
  }

  const user = requireAuth(req, db);

  if (method === "GET" && pathname === "/api/me") {
    sendJson(res, 200, { user: publicUser(user), agent: user.role === "agent" ? serializeAgent(db, getAgentByUser(db, user.id)) : null });
    return;
  }

  if (method === "GET" && pathname === "/api/meta") {
    sendJson(res, 200, { statuses: ORDER_STATUSES, roles: ["customer", "agent", "admin"] });
    return;
  }

  if (method === "GET" && pathname === "/api/zones") {
    sendJson(res, 200, { zones: db.zones });
    return;
  }

  if (method === "GET" && pathname === "/api/rate-cards") {
    sendJson(res, 200, { rateCards: db.rateCards, codSurcharges: db.codSurcharges });
    return;
  }

  if (method === "GET" && pathname === "/api/customers") {
    requireRole(user, "admin");
    sendJson(res, 200, { customers: db.users.filter((candidate) => candidate.role === "customer").map(publicUser) });
    return;
  }

  if (method === "GET" && pathname === "/api/agents") {
    if (user.role === "admin") {
      sendJson(res, 200, { agents: db.agents.map((agent) => serializeAgent(db, agent)) });
      return;
    }
    if (user.role === "agent") {
      sendJson(res, 200, { agents: [serializeAgent(db, getAgentByUser(db, user.id))] });
      return;
    }
    fail(403, "Only admins and agents can view agent records");
  }

  if (method === "PATCH" && pathname === "/api/agents/me") {
    requireRole(user, "agent");
    const body = await parseJsonBody(req);
    const agent = getAgentByUser(db, user.id);
    if (!agent) fail(404, "Agent profile not found");
    if (typeof body.available === "boolean" && !agent.activeOrderId) {
      agent.available = body.available;
    }
    if (body.currentLocation) {
      agent.currentLocation = {
        lat: toNumber(body.currentLocation.lat, "lat"),
        lng: toNumber(body.currentLocation.lng, "lng")
      };
    }
    writeDb(db);
    sendJson(res, 200, { agent: serializeAgent(db, agent) });
    return;
  }

  if (method === "GET" && pathname === "/api/orders") {
    sendJson(res, 200, { orders: filterOrdersForUser(db, user, query) });
    return;
  }

  if (method === "POST" && pathname === "/api/orders/quote") {
    requireRole(user, ["customer", "admin"]);
    const body = await parseJsonBody(req);
    sendJson(res, 200, { quote: calculateQuote(db, body) });
    return;
  }

  if (method === "POST" && pathname === "/api/orders") {
    requireRole(user, ["customer", "admin"]);
    const body = await parseJsonBody(req);
    const order = createOrder(db, body, user);
    writeDb(db);
    sendJson(res, 201, { order });
    return;
  }

  if (parts[0] === "api" && parts[1] === "orders" && parts[2]) {
    const order = db.orders.find((candidate) => candidate.id === parts[2]);
    if (!order) fail(404, "Order not found");
    if (!canAccessOrder(user, db, order)) fail(403, "You do not have access to this order");

    if (method === "GET" && parts.length === 3) {
      sendJson(res, 200, { order: enrichOrder(db, order) });
      return;
    }

    if (method === "POST" && parts[3] === "assign") {
      requireRole(user, "admin");
      const body = await parseJsonBody(req);
      const actor = actorFromUser(user);
      const agent = body.mode === "auto"
        ? findNearestAvailableAgent(db, order)
        : getAgent(db, body.agentId);
      if (!agent) fail(422, "Agent not found or no available agent matched");
      assignAgent(db, order, agent, actor, body.mode === "auto" ? "Auto-assigned to nearest available agent." : "Manually assigned by admin.");
      writeDb(db);
      sendJson(res, 200, { order: enrichOrder(db, order), agent: serializeAgent(db, agent) });
      return;
    }

    if (method === "PATCH" && parts[3] === "status") {
      if (user.role === "customer") fail(403, "Customers cannot change order status");
      if (user.role === "agent") {
        const agent = getAgentByUser(db, user.id);
        if (!agent || order.agentId !== agent.id) fail(403, "This order is not assigned to you");
      }
      const body = await parseJsonBody(req);
      const status = String(body.status || "");
      if (!ORDER_STATUSES.includes(status)) fail(400, "Unknown order status");
      if (user.role === "agent" && !["Picked Up", "In Transit", "Out for Delivery", "Delivered", "Failed"].includes(status)) {
        fail(403, "Agents can only move assigned orders through delivery statuses");
      }
      if (status === "Failed") {
        order.failedReason = String(body.failedReason || body.note || "Delivery attempt failed").trim();
      }
      if (status !== "Failed") {
        order.failedReason = null;
      }
      addHistory(order, status, actorFromUser(user), String(body.note || "").trim() || `Status changed to ${status}.`);
      freeAgentIfFinal(db, order);
      createNotification(db, order, `Order ${status}`, `Your order ${order.id} is now ${status}.`);
      writeDb(db);
      sendJson(res, 200, { order: enrichOrder(db, order) });
      return;
    }

    if (method === "POST" && parts[3] === "reschedule") {
      if (user.role === "agent") fail(403, "Agents cannot reschedule customer orders");
      const body = await parseJsonBody(req);
      if (order.status !== "Failed") fail(409, "Only failed orders can be rescheduled");
      const requestedDate = String(body.date || "").trim();
      if (!requestedDate) fail(400, "A new delivery date is required");
      order.rescheduleDate = requestedDate;
      order.scheduledDate = requestedDate;
      order.failedReason = null;
      addHistory(order, "Rescheduled", actorFromUser(user), `Customer requested a new delivery attempt on ${requestedDate}.`);
      createNotification(db, order, "Order Rescheduled", `Your order ${order.id} has been rescheduled for ${requestedDate}.`);
      const agent = findNearestAvailableAgent(db, order);
      if (agent) {
        assignAgent(db, order, agent, actorFromUser(user), "Reassigned for rescheduled delivery attempt.");
      }
      writeDb(db);
      sendJson(res, 200, { order: enrichOrder(db, order), reassigned: Boolean(agent) });
      return;
    }
  }

  if (method === "GET" && pathname === "/api/notifications") {
    const notifications = user.role === "admin"
      ? db.notifications
      : db.notifications.filter((notification) => notification.userId === user.id);
    sendJson(res, 200, { notifications: notifications.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)) });
    return;
  }

  if (method === "GET" && pathname === "/api/admin/dashboard") {
    requireRole(user, "admin");
    sendJson(res, 200, { stats: dashboardStats(db) });
    return;
  }

  if (method === "POST" && pathname === "/api/admin/zones") {
    requireRole(user, "admin");
    const zone = upsertZone(db, await parseJsonBody(req));
    writeDb(db);
    sendJson(res, 201, { zone });
    return;
  }

  if (method === "PUT" && parts[0] === "api" && parts[1] === "admin" && parts[2] === "zones" && parts[3]) {
    requireRole(user, "admin");
    const zone = getZone(db, parts[3]);
    if (!zone) fail(404, "Zone not found");
    const updated = upsertZone(db, await parseJsonBody(req), zone);
    writeDb(db);
    sendJson(res, 200, { zone: updated });
    return;
  }

  if (method === "POST" && pathname === "/api/admin/rate-cards") {
    requireRole(user, "admin");
    const rateCard = upsertRateCard(db, await parseJsonBody(req));
    writeDb(db);
    sendJson(res, 201, { rateCard });
    return;
  }

  if (method === "PUT" && parts[0] === "api" && parts[1] === "admin" && parts[2] === "rate-cards" && parts[3]) {
    requireRole(user, "admin");
    const rateCard = db.rateCards.find((rate) => rate.id === parts[3]);
    if (!rateCard) fail(404, "Rate card not found");
    const updated = upsertRateCard(db, await parseJsonBody(req), rateCard);
    writeDb(db);
    sendJson(res, 200, { rateCard: updated });
    return;
  }

  if (method === "PATCH" && pathname === "/api/admin/cod-surcharges") {
    requireRole(user, "admin");
    const body = await parseJsonBody(req);
    if (body.B2B !== undefined) db.codSurcharges.B2B = positiveNumber(body.B2B, "B2B COD surcharge");
    if (body.B2C !== undefined) db.codSurcharges.B2C = positiveNumber(body.B2C, "B2C COD surcharge");
    writeDb(db);
    sendJson(res, 200, { codSurcharges: db.codSurcharges });
    return;
  }

  if (method === "PATCH" && parts[0] === "api" && parts[1] === "admin" && parts[2] === "agents" && parts[3]) {
    requireRole(user, "admin");
    const body = await parseJsonBody(req);
    const agent = getAgent(db, parts[3]);
    if (!agent) fail(404, "Agent not found");
    if (body.zoneId !== undefined) {
      if (!getZone(db, body.zoneId)) fail(422, "Zone not found");
      agent.zoneId = body.zoneId;
    }
    if (typeof body.available === "boolean" && !agent.activeOrderId) {
      agent.available = body.available;
    }
    if (body.currentLocation) {
      agent.currentLocation = {
        lat: toNumber(body.currentLocation.lat, "lat"),
        lng: toNumber(body.currentLocation.lng, "lng")
      };
    }
    writeDb(db);
    sendJson(res, 200, { agent: serializeAgent(db, agent) });
    return;
  }

  fail(404, "API route not found");
}

function contentTypeFor(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon"
  }[extension] || "application/octet-stream";
}

function serveStatic(req, res, parsedUrl) {
  if (!["GET", "HEAD"].includes(req.method)) {
    res.writeHead(405, { "Allow": "GET, HEAD" });
    res.end();
    return;
  }
  const requested = parsedUrl.pathname === "/" ? "/index.html" : parsedUrl.pathname;
  const normalized = path.normalize(decodeURIComponent(requested)).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, normalized);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (error, content) => {
    if (error) {
      fs.readFile(path.join(PUBLIC_DIR, "index.html"), (indexError, indexContent) => {
        if (indexError) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        if (req.method === "GET") res.end(indexContent);
        else res.end();
      });
      return;
    }
    res.writeHead(200, {
      "Content-Type": contentTypeFor(filePath),
      "Cache-Control": "no-cache"
    });
    if (req.method === "GET") res.end(content);
    else res.end();
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    if (parsedUrl.pathname.startsWith("/api/")) {
      await handleApi(req, res, parsedUrl);
      return;
    }
    serveStatic(req, res, parsedUrl);
  } catch (error) {
    sendError(res, error);
  }
});

if (require.main === module) {
  ensureDatabase();
  server.listen(PORT, () => {
    console.log(`Last-Mile Delivery Tracker running at http://localhost:${PORT}`);
  });
}

module.exports = {
  server,
  ensureDatabase,
  readDb,
  writeDb,
  calculateQuote,
  findNearestAvailableAgent
};
