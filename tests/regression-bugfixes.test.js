const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-regression";
process.env.SSL_IS_LIVE = "false";
process.env.SSL_STORE_ID = "test_store";
process.env.SSL_STORE_PASSWORD = "test_password";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
process.env.CLIENT_URL = "http://localhost:3000,https://rent-nest.example.org";

const { app } = require("../server");
const { resetTestBookingData } = require("./helpers/testFixtures");
const {
  invalidatePropertyCache,
  isLongTermRentalEnabled,
} = require("../helpers/property/propertyService");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");

const authSchema = require("../models/authSchema");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");

let mongoServer;
let httpServer;
let baseUrl;
let adminCookie;
let seededUnits = [];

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
    // non-json response
  }
  return { status: res.status, headers: res.headers, json, text };
};

describe("Final Bugfix Regression Tests", () => {
  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Promise.all([
      propertySchema.syncIndexes(),
      categorySchema.syncIndexes(),
      unitSchema.syncIndexes(),
      authSchema.syncIndexes(),
    ]);

    await new Promise((resolve) => {
      httpServer = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${httpServer.address().port}/api/v1`;
        resolve();
      });
    });
  });

  after(async () => {
    if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    await authSchema.deleteMany({});
    await resetTestBookingData();
    seededUnits = await unitSchema.find({}).sort({ unitNumber: 1 }).lean();

    const admin = await authSchema.create({
      name: "Regression Admin",
      email: "admin.reg@rentnest.demo",
      phone: "01811000088",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    const token = jwt.sign({ _id: admin._id, role: "admin" }, process.env.JWT_SEC, {
      expiresIn: "1d",
    });
    adminCookie = `accTkn=${token}`;
  });

  it("1. isLongTermRentalEnabled does not insert a Property document when DB is empty", async () => {
    await propertySchema.deleteMany({});
    invalidatePropertyCache();
    const enabled = await isLongTermRentalEnabled();
    assert.equal(enabled, true);
    assert.equal(await propertySchema.countDocuments({}), 0);
  });

  it("2. null guest, array reset password, deactivated profile access, and unknown calendar filters are handled safely", async () => {
    const badBook = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: seededUnits[2]._id,
        checkIn: futureDate(15),
        checkOut: futureDate(17),
        adults: 1,
        guest: null,
      },
    });
    assert.equal(badBook.status, 400);

    const badReset = await api("/auth/reset-password/fake-token", {
      method: "PATCH",
      body: { password: ["a", "b", "c", "d", "e", "f"] },
    });
    assert.equal(badReset.status, 400);

    const inactiveUser = await authSchema.create({
      name: "Deactivated User",
      email: "inactive@rentnest.demo",
      phone: "01711000066",
      password: "password123",
      role: "tenant",
      isVerified: true,
      isActive: false,
    });
    const inactiveToken = jwt.sign({ _id: inactiveUser._id, role: "tenant" }, process.env.JWT_SEC, {
      expiresIn: "1d",
    });
    const profRes = await api("/auth/get-profile", { cookie: `accTkn=${inactiveToken}` });
    assert.equal(profRes.status, 403);

    const calEmpty = await api("/admin/calendar?category=non-existent-slug", { cookie: adminCookie });
    assert.equal(calEmpty.status, 200);
    assert.deepEqual(calEmpty.json.units, []);

    const calFloor = await api("/admin/calendar?floor=A", { cookie: adminCookie });
    assert.equal(calFloor.status, 200);
    assert.ok(calFloor.json.units.length > 0);
    assert.ok(calFloor.json.units.every((u) => u.floor === "A (Floor 1)"));
  });
});
