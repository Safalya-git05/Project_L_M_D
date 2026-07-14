const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const root = path.join(__dirname, "..");
const port = Number(process.env.SMOKE_PORT || 3917);
const dbPath = path.join(root, "data", "smoke-db.json");
const baseUrl = `http://localhost:${port}`;

fs.rmSync(dbPath, { force: true });

const child = spawn(process.execPath, ["server.js"], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    DB_FILE: dbPath
  },
  stdio: ["ignore", "pipe", "pipe"]
});

child.stdout.on("data", (chunk) => process.stdout.write(chunk));
child.stderr.on("data", (chunk) => process.stderr.write(chunk));

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function request(pathname, options = {}, token) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) {
    throw new Error(`${response.status} ${data.error || response.statusText}`);
  }
  return data;
}

async function waitForServer() {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 6000) {
    try {
      const health = await request("/api/health");
      if (health.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  throw new Error("Server did not start in time");
}

async function login(email, password) {
  return request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password })
  });
}

async function main() {
  await waitForServer();

  const admin = await login("admin@lmd.test", "admin123");
  const customer = await login("customer@lmd.test", "customer123");
  const agent = await login("agent.central@lmd.test", "agent123");

  const orderPayload = {
    pickup: {
      line1: "21 Janpath Road",
      area: "Connaught Place",
      pincode: "110001",
      lat: 28.627,
      lng: 77.219
    },
    drop: {
      line1: "47 Ring Road",
      area: "Lajpat Nagar",
      pincode: "110024",
      lat: 28.566,
      lng: 77.243
    },
    package: {
      lengthCm: 20,
      breadthCm: 15,
      heightCm: 12,
      actualWeightKg: 2.4
    },
    orderType: "B2C",
    paymentType: "COD",
    scheduledDate: "2026-07-15",
    autoAssign: false
  };

  const quote = await request("/api/orders/quote", {
    method: "POST",
    body: JSON.stringify(orderPayload)
  }, customer.token);
  assert(quote.quote.package.volumetricWeightKg === 0.72, "volumetric weight should be calculated");
  assert(quote.quote.package.billableWeightKg === 3, "billable weight should be rounded up");
  assert(quote.quote.chargeBreakdown.total === 183, "quote total should include rate card and COD surcharge");

  const created = await request("/api/orders", {
    method: "POST",
    body: JSON.stringify(orderPayload)
  }, customer.token);
  assert(created.order.status === "Created", "new order should start as Created");

  const assigned = await request(`/api/orders/${created.order.id}/assign`, {
    method: "POST",
    body: JSON.stringify({ mode: "auto" })
  }, admin.token);
  assert(assigned.order.status === "Assigned", "auto assignment should move order to Assigned");
  assert(assigned.order.agent.user.email === "agent.central@lmd.test", "nearest available agent should be selected");

  const failed = await request(`/api/orders/${created.order.id}/status`, {
    method: "PATCH",
    body: JSON.stringify({
      status: "Failed",
      note: "Customer unavailable",
      failedReason: "Customer unavailable"
    })
  }, agent.token);
  assert(failed.order.status === "Failed", "agent should be able to mark failed delivery");

  const rescheduled = await request(`/api/orders/${created.order.id}/reschedule`, {
    method: "POST",
    body: JSON.stringify({ date: "2026-07-20" })
  }, customer.token);
  assert(rescheduled.order.scheduledDate === "2026-07-20", "reschedule date should be captured");
  assert(rescheduled.order.trackingHistory.some((event) => event.status === "Rescheduled"), "reschedule should be logged in history");
  assert(rescheduled.reassigned === true, "failed order should be reassigned");

  const notifications = await request("/api/notifications", {}, customer.token);
  assert(notifications.notifications.length >= 4, "customer should receive status notifications");

  console.log("Smoke test passed");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    child.kill();
    fs.rmSync(dbPath, { force: true });
  });
