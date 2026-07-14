# Last-Mile Delivery Tracker

A self-contained delivery management platform for customers, admins, and delivery agents. It supports configurable zones, B2B/B2C rate cards, COD surcharges, charge preview before confirmation, nearest-agent assignment, immutable tracking history, failed-delivery rescheduling, and logged email/SMS notifications.

## Quick Start

```bash
npm start
```

Open `http://localhost:3000`.

No package installation is required because the app uses built-in Node.js APIs and browser JavaScript.

On Windows PowerShell, if script execution policy blocks `npm`, run:

```bash
node server.js
```

## Demo Logins

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@lmd.test` | `admin123` |
| Customer | `customer@lmd.test` | `customer123` |
| Agent | `agent.central@lmd.test` | `agent123` |

## Scripts

```bash
npm start       # run the app
npm run seed    # reset data/db.json from data/seed.json
npm run smoke   # run an end-to-end API smoke test
```

## Environment

Copy `.env.example` to `.env` if you want to customize runtime values. The app reads `PORT`, `SESSION_TTL_HOURS`, and `DB_FILE`. Notification provider keys are optional in this demo; every email/SMS event is persisted in `data/db.json` and logged to the server console.

## Core Features

- Role-based auth for customer, delivery agent, and admin.
- Customer registration, login, charge preview, order confirmation, live status, full timeline, notifications, and failed-order reschedule.
- Admin customer-order creation, all-order filtering, zone/rate/COD configuration, manual assignment, nearest-agent auto-assignment, and status override.
- Agent availability/location update and assigned-order status updates.
- Immutable tracking history: every status change stores timestamp, actor role, actor name, status, and note.
- JSON database seeded with zones, rate cards, agents, users, one sample order, and notifications.

## Rate Calculation Logic

1. Detect pickup and drop zones by pincode first, then exact area match, then nearest zone centroid when coordinates are available.
2. Compute volumetric weight as `(lengthCm * breadthCm * heightCm) / 5000`.
3. Use the higher of actual weight and volumetric weight.
4. Round the billable weight up to the next whole kilogram.
5. Select the admin-configured rate card for `orderType + pickupZone + dropZone`.
6. Calculate `baseCharge + ((billableWeightKg - baseKg) * additionalKgCharge)`.
7. Add the configured COD surcharge for B2B or B2C when payment type is `COD`.

The quote is recalculated on order creation, so clients cannot submit stale or edited charges.

## Database Schema

The datastore is `data/db.json`, initialized from `data/seed.json`.

| Collection | Key Fields |
| --- | --- |
| `users` | `id`, `name`, `email`, `phone`, `role`, `passwordHash`, `address` |
| `zones` | `id`, `name`, `areas[]`, `pincodes[]`, `centroid.lat`, `centroid.lng` |
| `rateCards` | `id`, `orderType`, `fromZoneId`, `toZoneId`, `baseKg`, `baseCharge`, `additionalKgCharge` |
| `codSurcharges` | `B2B`, `B2C` |
| `agents` | `id`, `userId`, `zoneId`, `currentLocation`, `available`, `activeOrderId` |
| `orders` | customer, pickup/drop addresses, package weights, zones, charge breakdown, status, agent, schedule, failure reason, `trackingHistory[]` |
| `notifications` | `id`, `orderId`, `userId`, `channels[]`, `subject`, `message`, `status`, `createdAt` |

## API Overview

All protected routes use `Authorization: Bearer <token>`.

### Auth

- `POST /api/auth/login`
- `POST /api/auth/register`
- `GET /api/me`

### Shared

- `GET /api/zones`
- `GET /api/rate-cards`
- `GET /api/meta`
- `GET /api/notifications`

### Orders

- `POST /api/orders/quote`
- `POST /api/orders`
- `GET /api/orders?status=&zoneId=&agentId=`
- `GET /api/orders/:id`
- `POST /api/orders/:id/assign`
- `PATCH /api/orders/:id/status`
- `POST /api/orders/:id/reschedule`

### Admin

- `GET /api/admin/dashboard`
- `GET /api/customers`
- `GET /api/agents`
- `POST /api/admin/zones`
- `PUT /api/admin/zones/:id`
- `POST /api/admin/rate-cards`
- `PUT /api/admin/rate-cards/:id`
- `PATCH /api/admin/cod-surcharges`
- `PATCH /api/admin/agents/:id`

### Agent

- `GET /api/agents`
- `PATCH /api/agents/me`

## Deployment

The app can be hosted on Render, Railway, or any Node-compatible service.

```bash
npm start
```

Set `PORT` from the hosting platform. For persistent production data, point `DB_FILE` to a mounted disk path or replace the JSON store with a managed database using the same schema.

## System Design

See [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md).
