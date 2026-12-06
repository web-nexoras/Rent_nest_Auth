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
const { verifyAndSettleRentPayment } = require("../helpers/sslcommerz/rentPaymentService");
const {
  invalidatePropertyCache,
  isLongTermRentalEnabled,
} = require("../helpers/property/propertyService");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");

const authSchema = require("../models/authSchema");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");
const paymentSchema = require("../models/paymentSchema");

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
      paymentSchema.syncIndexes(),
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
    await Promise.all([paymentSchema.deleteMany({}), authSchema.deleteMany({})]);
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

  it("2. parallel SSLCommerz rent settlement extends lease by +30 days only once", async () => {
    const tenant = await authSchema.create({
      name: "Lease Tenant",
      email: "lease.tenant@rentnest.demo",
      phone: "01711000099",
      password: "password123",
      role: "tenant",
      approvalStatus: "approved",
      assignedUnit: seededUnits[0]._id,
      isVerified: true,
      isActive: true,
      leaseExpiresAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
    });
    const beforeMs = tenant.leaseExpiresAt.getTime();

    const payment = await paymentSchema.create({
      tenant: tenant._id,
      unit: seededUnits[0]._id,
      amount: seededUnits[0].rentAmount,
      month: "2026-12",
      transactionId: "RN-A101-202612-RACE1",
      paymentMethod: "SSLCommerz",
      status: "pending",
    });

    const origFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes("validationserverAPI.php")) {
        return new Response(
          JSON.stringify({
            status: "VALID",
            tran_id: payment.transactionId,
            amount: String(payment.amount),
            currency: "BDT",
            val_id: "VAL-RACE-1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return origFetch(url, opts);
    };

    try {
      const payload = {
        tran_id: payment.transactionId,
        val_id: "VAL-RACE-1",
        amount: payment.amount,
        currency: "BDT",
      };
      const [r1, r2] = await Promise.all([
        verifyAndSettleRentPayment({ data: payload }),
        verifyAndSettleRentPayment({ data: payload }),
      ]);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(Number(!r1.alreadyProcessed) + Number(!r2.alreadyProcessed), 1);

      const updated = await authSchema.findById(tenant._id).lean();
      const addedDays = (new Date(updated.leaseExpiresAt).getTime() - beforeMs) / (24 * 60 * 60 * 1000);
      assert.ok(addedDays >= 29 && addedDays <= 31, `Expected +30d lease extension once, got ${addedDays}d`);
    } finally {
      global.fetch = origFetch;
    }
  });

  it("3. unauthenticated rent cancel/fail callbacks cannot delete or reject manual pending payments", async () => {
    const tenant = await authSchema.create({
      name: "Manual Payer",
      email: "manual.payer@rentnest.demo",
      phone: "01711000077",
      password: "password123",
      role: "tenant",
      approvalStatus: "approved",
      assignedUnit: seededUnits[1]._id,
      isVerified: true,
      isActive: true,
    });
    const manualPay = await paymentSchema.create({
      tenant: tenant._id,
      unit: seededUnits[1]._id,
      amount: seededUnits[1].rentAmount,
      month: "2026-12",
      transactionId: "BKASH-TXN-999",
      paymentMethod: "bKash",
      status: "pending",
    });

    await api(`/payments/subscription/cancel?paymentId=${manualPay._id}&tran_id=${manualPay.transactionId}`);
    await api(`/payments/subscription/fail?paymentId=${manualPay._id}&tran_id=${manualPay.transactionId}`);

    const stillPending = await paymentSchema.findById(manualPay._id).lean();
    assert.ok(stillPending, "Manual pending payment must not be deleted");
    assert.equal(stillPending.status, "pending");
  });

  it("4. null guest, array reset password, deactivated profile access, and unknown calendar filters are handled safely", async () => {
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
