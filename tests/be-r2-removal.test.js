const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-be-r2-tests";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "500";

const { app } = require("../server");
const { seedTestPropertyAndUnits, resetTestBookingData } = require("./helpers/testFixtures");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");
const { invalidateCache } = require("../middlewares/redisCache");

const authSchema = require("../models/authSchema");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const bookingPaymentSchema = require("../models/bookingPaymentSchema");

let mongoServer;
let server;
let baseUrl;
let adminCookie;
let demoUnits = [];

const futureDate = (daysAhead) => addDays(getTodayInTimezone("Asia/Dhaka"), daysAhead);

const api = async (urlPath, { method = "GET", body, cookie } = {}) => {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    redirect: "manual",
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json
  }
  return { status: res.status, json };
};

const collectJsFiles = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.isFile() && full.endsWith(".js")) out.push(full);
  }
  return out;
};

describe("BE-R2 Tenant & Rent Module Removed", () => {
  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Promise.all([
      propertySchema.syncIndexes(),
      categorySchema.syncIndexes(),
      unitSchema.syncIndexes(),
      bookingSchema.syncIndexes(),
      unitNightSchema.syncIndexes(),
      bookingPaymentSchema.syncIndexes(),
      authSchema.syncIndexes(),
    ]);

    await seedTestPropertyAndUnits();
    demoUnits = await unitSchema.find({}).sort({ floorLevel: 1, unitNumber: 1 }).lean();

    const admin = await authSchema.create({
      name: "Admin R2",
      email: "admin-r2@example.com",
      phone: "01722000001",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    adminCookie = `accTkn=${jwt.sign({ _id: admin._id }, process.env.JWT_SEC, { expiresIn: "1h" })}`;

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    await resetTestBookingData();
    await invalidateCache("*");
  });

  it("1. availability no longer depends on any legacy tenant field on Unit documents", async () => {
    const unit = demoUnits[0];
    // Simulate legacy raw assignedTenant still present on DB document
    await unitSchema.collection.updateOne(
      { _id: unit._id },
      { $set: { assignedTenant: new mongoose.Types.ObjectId(), status: "occupied" } },
    );

    const checkIn = futureDate(5);
    const checkOut = futureDate(7);
    const avail = await api(`/public/availability?checkIn=${checkIn}&checkOut=${checkOut}&guests=1`);
    assert.equal(avail.status, 200);
    const entry = avail.json.unitStatuses.find((u) => String(u.unitId) === String(unit._id));
    assert.equal(entry.status, "available");

    const quote = await api("/public/quote", {
      method: "POST",
      body: { unitId: String(unit._id), checkIn, checkOut, guests: 1 },
    });
    assert.equal(quote.status, 200);
  });

  it("2. unit status matrix derives available, held, booked, in_stay, and maintenance from bookings & UnitNights", async () => {
    const today = getTodayInTimezone("Asia/Dhaka");
    const tomorrow = addDays(today, 1);
    const dayAfter = addDays(today, 2);

    const [heldUnit, bookedUnit, inStayUnit, maintUnit] = [
      demoUnits[0],
      demoUnits[1],
      demoUnits[2],
      demoUnits[3],
    ];

    // Held booking covering today
    const bHeld = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: String(heldUnit._id),
        checkIn: today,
        checkOut: tomorrow,
        guests: 1,
        guest: { name: "Held Matrix", email: "held-m@example.com", phone: "01733000001" },
      },
    });
    assert.equal(bHeld.status, 201);

    // Booked (confirmed + markPaid) covering today
    const bBooked = await api("/admin/bookings", {
      method: "POST",
      cookie: adminCookie,
      body: {
        unitId: String(bookedUnit._id),
        checkIn: today,
        checkOut: dayAfter,
        guests: 1,
        guest: { name: "Booked Matrix", email: "booked-m@example.com", phone: "01733000002" },
        markPaid: { method: "Cash", reference: "CASH-M1" },
      },
    });
    assert.equal(bBooked.status, 201);

    // In-stay (checked_in) covering today
    const bStay = await api("/admin/bookings", {
      method: "POST",
      cookie: adminCookie,
      body: {
        unitId: String(inStayUnit._id),
        checkIn: today,
        checkOut: dayAfter,
        guests: 1,
        guest: { name: "Stay Matrix", email: "stay-m@example.com", phone: "01733000003" },
        markPaid: { method: "Cash", reference: "CASH-M2" },
      },
    });
    assert.equal(bStay.status, 201);
    const checkInRes = await api(`/admin/bookings/${bStay.json.booking._id}/check-in`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(checkInRes.status, 200);

    // Maintenance block on today
    const blkRes = await api("/admin/blocks", {
      method: "POST",
      cookie: adminCookie,
      body: { unitId: String(maintUnit._id), checkIn: today, checkOut: tomorrow, reason: "AC Servicing" },
    });
    assert.equal(blkRes.status, 201);

    const matrixRes = await api(`/unit/status-matrix?date=${today}`, { cookie: adminCookie });
    assert.equal(matrixRes.status, 200);

    const byId = new Map(matrixRes.json.units.map((u) => [String(u._id), u]));
    assert.equal(byId.get(String(heldUnit._id)).status, "held");
    assert.equal(byId.get(String(bookedUnit._id)).status, "booked");
    assert.equal(byId.get(String(inStayUnit._id)).status, "in_stay");
    assert.equal(byId.get(String(maintUnit._id)).status, "maintenance");
    assert.equal(byId.get(String(demoUnits[4]._id)).status, "available");

    assert.equal(matrixRes.json.summary.heldUnits, 1);
    assert.equal(matrixRes.json.summary.bookedUnits, 1);
    assert.equal(matrixRes.json.summary.inStayUnits, 1);
    assert.equal(matrixRes.json.summary.maintenanceUnits, 1);
    assert.equal(matrixRes.json.summary.availableUnits, 44);
  });

  it("3. admin stats compute revenue from BookingPayment and GET /admin/booking-payments lists records", async () => {
    const createRes = await api("/admin/bookings", {
      method: "POST",
      cookie: adminCookie,
      body: {
        unitId: String(demoUnits[5]._id),
        checkIn: futureDate(1),
        checkOut: futureDate(3),
        guests: 2,
        guest: { name: "Stats Guest", email: "stats-g@example.com", phone: "01733000009" },
        markPaid: { method: "bKash", reference: "BK-STAT-1" },
      },
    });
    assert.equal(createRes.status, 201);
    const expectedTotal = createRes.json.booking.pricing.total;

    const statsRes = await api("/admin", { cookie: adminCookie });
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.json.bookingStats.bookingRevenueTotal, expectedTotal);
    assert.equal(statsRes.json.stats.thisMonthCollection, expectedTotal);
    assert.ok(Array.isArray(statsRes.json.stats.dailyRevenue));
    assert.ok(Array.isArray(statsRes.json.stats.monthlyRevenue));
    assert.ok(Array.isArray(statsRes.json.bookingStats.upcomingCheckIns));

    const payList = await api("/admin/booking-payments", { cookie: adminCookie });
    assert.equal(payList.status, 200);
    assert.equal(payList.json.payments.length, 1);
    assert.equal(payList.json.payments[0].amount, expectedTotal);
    assert.equal(payList.json.payments[0].status, "paid");
  });

  it("4. source-file grep confirms no runtime source file references assignedTenant, rentAmount, or paymentSchema", async () => {
    const rootDir = path.resolve(__dirname, "..");
    const filesToScan = [
      path.join(rootDir, "server.js"),
      ...collectJsFiles(path.join(rootDir, "configs")),
      ...collectJsFiles(path.join(rootDir, "controllers")),
      ...collectJsFiles(path.join(rootDir, "cron")),
      ...collectJsFiles(path.join(rootDir, "helpers")),
      ...collectJsFiles(path.join(rootDir, "middlewares")),
      ...collectJsFiles(path.join(rootDir, "models")),
      ...collectJsFiles(path.join(rootDir, "routes")),
    ];

    const forbidden = /\b(assignedTenant|rentAmount|paymentSchema)\b/;
    const matches = [];
    for (const file of filesToScan) {
      const content = fs.readFileSync(file, "utf8");
      if (forbidden.test(content)) {
        matches.push(path.relative(rootDir, file));
      }
    }
    assert.deepEqual(matches, [], `Unexpected references found in: ${matches.join(", ")}`);
  });
});
