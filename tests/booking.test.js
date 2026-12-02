const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-booking-tests";
process.env.DEMO_MODE = "true";
process.env.SSL_IS_LIVE = "false";
process.env.SSL_STORE_ID = "test_store";
process.env.SSL_STORE_PASSWORD = "test_password";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
// Ensure tests do not attempt external SMTP/Brevo network calls
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;
delete process.env.BREVO_API_KEY;
delete process.env.RESEND_API_KEY;

const { app } = require("../server");
const { seedDemoData } = require("../helpers/units/seedService");
const { resetDemoData } = require("../scripts/resetDemo");
const { expireStaleBookings } = require("../helpers/booking/expireBookings");
const { calculateBookingPricing } = require("../helpers/booking/pricing");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");
const { signDemoToken } = require("../helpers/sslcommerz/sslCommerzService");
const { invalidateCache } = require("../middlewares/redisCache");

const authSchema = require("../models/authSchema");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const bookingPaymentSchema = require("../models/bookingPaymentSchema");
const contactMessageSchema = require("../models/contactMessageSchema");

let mongoServer;
let server;
let baseUrl;
let adminCookie;
let tenantCookie;
let demoUnits = [];
let demoCategories = [];
let demoProperty;

const futureDate = (daysAhead) => addDays(getTodayInTimezone("Asia/Dhaka"), daysAhead);

const api = async (path, { method = "GET", body, cookie, headers = {}, redirect = "manual" } = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    redirect,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON response (HTML or redirect)
  }
  return { status: res.status, headers: res.headers, json, text };
};

describe("Rent Nest Booking System Integration Tests", () => {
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
      contactMessageSchema.syncIndexes(),
      authSchema.syncIndexes(),
    ]);

    const seeded = await seedDemoData();
    demoProperty = seeded.property;
    demoCategories = seeded.categories;
    demoUnits = await unitSchema.find({}).sort({ floorLevel: 1, unitNumber: 1 }).lean();

    const admin = await authSchema.create({
      name: "Admin Tester",
      email: "admin.test@rentnest.demo",
      phone: "01711111111",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    const tenant = await authSchema.create({
      name: "Tenant Tester",
      email: "tenant.test@rentnest.demo",
      phone: "01722222222",
      password: "password123",
      role: "tenant",
      approvalStatus: "approved",
      isVerified: true,
      isActive: true,
    });

    const adminToken = jwt.sign({ _id: admin._id }, process.env.JWT_SEC, { expiresIn: "1h" });
    const tenantToken = jwt.sign({ _id: tenant._id }, process.env.JWT_SEC, { expiresIn: "1h" });
    adminCookie = `accTkn=${adminToken}`;
    tenantCookie = `accTkn=${tenantToken}`;

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    process.env.DEMO_MODE = "true";
    process.env.SSL_IS_LIVE = "false";
    process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
    await propertySchema.updateOne({}, { $set: { approvalMode: "manual" } });
    await unitSchema.updateMany({}, { $set: { assignedTenant: null, status: "vacant", isBookable: true } });
    await resetDemoData();
    await invalidateCache("*");
  });

  it("1. Seeded 4 categories and 48 units (12 per category) with floor premiums", async () => {
    assert.equal(demoCategories.length, 4);
    assert.equal(demoUnits.length, 48);

    const publicCats = await api("/public/categories");
    assert.equal(publicCats.status, 200);
    assert.equal(publicCats.json.categories.length, 4);
    for (const cat of publicCats.json.categories) {
      assert.equal(cat.tier, undefined, "Public category response must not expose internal tier");
      assert.equal(cat.bookableUnits, 12);
    }

    const a101 = demoUnits.find((u) => u.unitNumber === "A-101");
    const e501 = demoUnits.find((u) => u.unitNumber === "E-501");
    const i901 = demoUnits.find((u) => u.unitNumber === "I-901");
    assert.equal(a101.nightlyPremium, 0);
    assert.equal(e501.nightlyPremium, 100);
    assert.equal(i901.nightlyPremium, 200);
  });

  it("2. Concurrency: 20 parallel booking requests for the same unit and dates allow exactly 1", async () => {
    const unit = demoUnits[0];
    const checkIn = futureDate(10);
    const checkOut = futureDate(13);

    const requests = Array.from({ length: 20 }, (_, i) =>
      api("/public/bookings", {
        method: "POST",
        body: {
          unitId: unit._id,
          checkIn,
          checkOut,
          adults: 2,
          children: 0,
          guest: {
            name: `Guest ${i + 1}`,
            email: `guest${i + 1}@example.com`,
            phone: `017100000${String(i).padStart(2, "0")}`,
          },
        },
      }),
    );

    const results = await Promise.all(requests);
    const successes = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);

    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 19);
    assert.ok(Array.isArray(conflicts[0].json.occupiedDates));
    assert.equal(conflicts[0].json.occupiedDates.length, 3);
  });

  it("3. Partial overlap rejected (booked 10-15, requesting 12-18 returns 409)", async () => {
    const unit = demoUnits[1];
    const r1 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(10),
        checkOut: futureDate(15),
        adults: 2,
        guest: { name: "First Guest", email: "first@example.com", phone: "01711110001" },
      },
    });
    assert.equal(r1.status, 201);

    const r2 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(12),
        checkOut: futureDate(18),
        adults: 2,
        guest: { name: "Overlap Guest", email: "overlap@example.com", phone: "01711110002" },
      },
    });
    assert.equal(r2.status, 409);
    assert.deepEqual(r2.json.occupiedDates, [
      futureDate(12),
      futureDate(13),
      futureDate(14),
    ]);
  });

  it("4. Same-day turnover: guest 2 can check in on guest 1 check-out date", async () => {
    const unit = demoUnits[2];
    const r1 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(10),
        checkOut: futureDate(15),
        adults: 2,
        guest: { name: "Guest One", email: "one@example.com", phone: "01711110003" },
      },
    });
    assert.equal(r1.status, 201);

    const r2 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(15),
        checkOut: futureDate(18),
        adults: 2,
        guest: { name: "Guest Two", email: "two@example.com", phone: "01711110004" },
      },
    });
    assert.equal(r2.status, 201);
  });

  it("5. Nights are released on expiry, admin reject, and guest/admin cancel", async () => {
    const unit = demoUnits[3];
    const checkIn = futureDate(20);
    const checkOut = futureDate(23);

    // 5a. Expiry releases nights
    const b1 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn,
        checkOut,
        adults: 1,
        guest: { name: "Expire Guest", email: "exp@example.com", phone: "01711110005" },
      },
    });
    assert.equal(b1.status, 201);
    await bookingSchema.updateOne(
      { _id: b1.json.booking._id },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );
    await expireStaleBookings();

    const expiredDoc = await bookingSchema.findById(b1.json.booking._id).lean();
    assert.equal(expiredDoc.status, "expired");

    // 5b. Re-book same dates -> admin reject -> releases nights
    const b2 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn,
        checkOut,
        adults: 1,
        guest: { name: "Reject Guest", email: "rej@example.com", phone: "01711110006" },
      },
    });
    assert.equal(b2.status, 201);

    const rejRes = await api(`/admin/bookings/${b2.json.booking._id}/reject`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { reason: "Unavailable" },
    });
    assert.equal(rejRes.status, 200);
    assert.equal(rejRes.json.booking.status, "rejected");

    // 5c. Re-book -> guest cancel -> releases nights -> re-book succeeds
    const b3 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn,
        checkOut,
        adults: 1,
        guest: { name: "Cancel Guest", email: "can@example.com", phone: "01711110007" },
      },
    });
    assert.equal(b3.status, 201);

    const cancelRes = await api(`/public/bookings/${b3.json.booking.code}/cancel`, {
      method: "POST",
      body: { email: "can@example.com", reason: "Plans changed" },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.booking.status, "cancelled");

    const b4 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn,
        checkOut,
        adults: 1,
        guest: { name: "Final Guest", email: "fin@example.com", phone: "01711110008" },
      },
    });
    assert.equal(b4.status, 201);
  });

  it("6. Units with assignedTenant or maintenance blocks cannot be booked", async () => {
    const tenantUnit = demoUnits[4];
    const tenantUser = await authSchema.findOne({ role: "tenant" });
    await unitSchema.updateOne(
      { _id: tenantUnit._id },
      { $set: { assignedTenant: tenantUser._id, status: "occupied" } },
    );

    const resTenant = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: tenantUnit._id,
        checkIn: futureDate(5),
        checkOut: futureDate(7),
        adults: 1,
        guest: { name: "Tenant Conflict Guest", email: "g@example.com", phone: "01711110009" },
      },
    });
    assert.equal(resTenant.status, 409);

    const blockUnit = demoUnits[5];
    const blockRes = await api("/admin/blocks", {
      method: "POST",
      cookie: adminCookie,
      body: {
        unitId: blockUnit._id,
        from: futureDate(8),
        to: futureDate(10),
        reason: "AC Repair",
      },
    });
    assert.equal(blockRes.status, 201);

    const resBlocked = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: blockUnit._id,
        checkIn: futureDate(7),
        checkOut: futureDate(10),
        adults: 1,
        guest: { name: "Blocked Guest", email: "g@example.com", phone: "01711110010" },
      },
    });
    assert.equal(resBlocked.status, 409);
    assert.ok(resBlocked.json.occupiedDates.includes(futureDate(8)));
  });

  it("7. Server-side pricing: nightly, weekly (7+), monthly (30+), cleaning fee, service charge & tax", async () => {
    const e501 = demoUnits.find((u) => u.unitNumber === "E-501"); // Corner Family Suite +100 premium = 2600/night
    const cat = demoCategories.find((c) => c.slug === "corner-family-suite");

    // 1 night
    const q1 = await api("/public/quote", {
      method: "POST",
      body: { unitId: e501._id, checkIn: futureDate(5), checkOut: futureDate(6), adults: 2 },
    });
    assert.equal(q1.status, 200);
    assert.equal(q1.json.quote.rateType, "nightly");
    assert.equal(q1.json.quote.subtotal, 2600);
    assert.equal(q1.json.quote.cleaningFee, 500);
    assert.equal(q1.json.quote.serviceCharge, Math.round(3100 * 0.05));
    assert.equal(q1.json.quote.tax, Math.round(3100 * 0.05));
    assert.equal(q1.json.quote.total, 3410);

    // 7 nights weekly discount (10%)
    const q7 = await api("/public/quote", {
      method: "POST",
      body: { unitId: e501._id, checkIn: futureDate(5), checkOut: futureDate(12), adults: 2 },
    });
    assert.equal(q7.status, 200);
    assert.equal(q7.json.quote.rateType, "weekly");
    assert.equal(q7.json.quote.baseSubtotal, 18200);
    assert.equal(q7.json.quote.discountAmount, 1820);
    assert.equal(q7.json.quote.subtotal, 16380);

    // 30 nights monthlyRate / 30
    const q30 = await api("/public/quote", {
      method: "POST",
      body: { unitId: e501._id, checkIn: futureDate(5), checkOut: futureDate(35), adults: 2 },
    });
    assert.equal(q30.status, 200);
    assert.equal(q30.json.quote.rateType, "monthly");
    assert.equal(q30.json.quote.subtotal, cat.monthlyRate);

    const direct = calculateBookingPricing({ category: cat, unit: e501, property: demoProperty, nights: 30 });
    assert.equal(q30.json.quote.total, direct.total);
  });

  it("8. Payment security: missing val_id, wrong amount/tran_id, non-VALID status, idempotent callback, expired payment", async () => {
    const unit = demoUnits[6];
    const bRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(15),
        checkOut: futureDate(17),
        adults: 2,
        guest: { name: "Pay Guest", email: "pay@example.com", phone: "01711110011" },
      },
    });
    assert.equal(bRes.status, 201);
    const bookingId = bRes.json.booking._id;
    const code = bRes.json.booking.code;

    // Cannot pay before approval
    const payPending = await api(`/public/bookings/${code}/pay`, { method: "POST" });
    assert.equal(payPending.status, 409);

    // Approve booking
    const appRes = await api(`/admin/bookings/${bookingId}/approve`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(appRes.status, 200);

    // Init payment
    const payInit = await api(`/public/bookings/${code}/pay`, { method: "POST" });
    assert.equal(payInit.status, 200);
    const { tranId, amount } = payInit.json;

    // 8a. Reject IPN/success when val_id missing
    const noValIpn = await api("/payments/booking/ipn", {
      method: "POST",
      body: { tran_id: tranId, amount, currency: "BDT" },
    });
    assert.equal(noValIpn.status, 400);

    const noValSuccess = await api("/payments/booking/success", {
      method: "POST",
      body: { tran_id: tranId, amount, currency: "BDT" },
    });
    assert.equal(noValSuccess.status, 302);
    assert.match(noValSuccess.headers.get("location"), /payment=error/);

    // 8b. Mock fetch for SSLCommerz validation API: reject non-VALID status, wrong amount, wrong tran_id
    const originalFetch = globalThis.fetch;
    try {
      let mockValidationResponse = { status: "FAILED", tran_id: tranId, amount, currency: "BDT" };
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes("validationserverAPI.php")) {
          return new Response(JSON.stringify(mockValidationResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return originalFetch(url, opts);
      };

      const badStatus = await api("/payments/booking/ipn", {
        method: "POST",
        body: { tran_id: tranId, val_id: "VAL-BAD-STATUS" },
      });
      assert.equal(badStatus.status, 400);

      mockValidationResponse = { status: "VALID", tran_id: tranId, amount: amount - 100, currency: "BDT" };
      const badAmount = await api("/payments/booking/ipn", {
        method: "POST",
        body: { tran_id: tranId, val_id: "VAL-BAD-AMT" },
      });
      assert.equal(badAmount.status, 400);

      mockValidationResponse = { status: "VALID", tran_id: "WRONG-TRAN", amount, currency: "BDT" };
      const badTran = await api("/payments/booking/ipn", {
        method: "POST",
        body: { tran_id: tranId, val_id: "VAL-BAD-TRAN" },
      });
      assert.equal(badTran.status, 400);

      // 8c. Valid IPN confirms booking, and duplicate IPN is idempotent
      mockValidationResponse = { status: "VALID", tran_id: tranId, val_id: "VAL-OK-1", amount, currency: "BDT" };
      const goodIpn1 = await api("/payments/booking/ipn", {
        method: "POST",
        body: { tran_id: tranId, val_id: "VAL-OK-1" },
      });
      assert.equal(goodIpn1.status, 200);
      assert.equal(goodIpn1.json.bookingStatus, "confirmed");
      assert.equal(goodIpn1.json.alreadyProcessed, false);

      const goodIpn2 = await api("/payments/booking/ipn", {
        method: "POST",
        body: { tran_id: tranId, val_id: "VAL-OK-1" },
      });
      assert.equal(goodIpn2.status, 200);
      assert.equal(goodIpn2.json.alreadyProcessed, true);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 8d. Sandbox checkout works in DEMO_MODE=true and is blocked when SSL_IS_LIVE=true or DEMO_MODE=false
    const unit2 = demoUnits[7];
    const b2 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit2._id,
        checkIn: futureDate(20),
        checkOut: futureDate(22),
        adults: 2,
        guest: { name: "Demo Guest", email: "demo@example.com", phone: "01711110012" },
      },
    });
    await api(`/admin/bookings/${b2.json.booking._id}/approve`, { method: "PATCH", cookie: adminCookie });
    const pay2 = await api(`/public/bookings/${b2.json.booking.code}/pay`, { method: "POST" });
    assert.equal(pay2.status, 200);

    const sandboxHtml = await api(`/payments/booking/sandbox-checkout?tran_id=${pay2.json.tranId}`);
    assert.equal(sandboxHtml.status, 200);
    assert.match(sandboxHtml.text, /DEMO-VAL-/);

    const valMatch = sandboxHtml.text.match(/name="val_id" value="([^"]+)"/);
    const sigMatch = sandboxHtml.text.match(/name="demo_sig" value="([^"]+)"/);
    const demoPayRes = await api("/payments/booking/success", {
      method: "POST",
      body: {
        tran_id: pay2.json.tranId,
        val_id: valMatch[1],
        amount: pay2.json.amount,
        currency: "BDT",
        demo_sig: sigMatch[1],
      },
    });
    assert.equal(demoPayRes.status, 302);
    assert.match(demoPayRes.headers.get("location"), /payment=success/);

    process.env.SSL_IS_LIVE = "true";
    const blockedSandbox = await api(`/payments/booking/sandbox-checkout?tran_id=${pay2.json.tranId}`);
    assert.equal(blockedSandbox.status, 403);
    process.env.SSL_IS_LIVE = "false";

    // 8e. Expired booking payment: refund_due when nights taken by another booking
    const unit3 = demoUnits[8];
    const bExp = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit3._id,
        checkIn: futureDate(25),
        checkOut: futureDate(27),
        adults: 2,
        guest: { name: "Late Pay", email: "late@example.com", phone: "01711110013" },
      },
    });
    await api(`/admin/bookings/${bExp.json.booking._id}/approve`, { method: "PATCH", cookie: adminCookie });
    const payExp = await api(`/public/bookings/${bExp.json.booking.code}/pay`, { method: "POST" });

    // Force booking to expire and another guest takes the nights
    await bookingSchema.updateOne(
      { _id: bExp.json.booking._id },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );
    await expireStaleBookings();

    const bNew = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit3._id,
        checkIn: futureDate(25),
        checkOut: futureDate(27),
        adults: 2,
        guest: { name: "New Guest", email: "new@example.com", phone: "01711110014" },
      },
    });
    assert.equal(bNew.status, 201);

    const lateValId = `DEMO-VAL-${Date.now()}`;
    const lateSig = signDemoToken({
      tranId: payExp.json.tranId,
      amount: payExp.json.amount,
      valId: lateValId,
    });
    const lateIpn = await api("/payments/booking/ipn", {
      method: "POST",
      body: {
        tran_id: payExp.json.tranId,
        val_id: lateValId,
        amount: payExp.json.amount,
        currency: "BDT",
        demo_sig: lateSig,
      },
    });
    assert.equal(lateIpn.status, 200);
    assert.equal(lateIpn.json.outcome, "refund_due");
    assert.equal(lateIpn.json.paymentStatus, "refund_due");
  });

  it("9. Lookup anti-enumeration, RBAC (401/403 on admin routes), and public rate limiting", async () => {
    const unit = demoUnits[9];
    const b = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(30),
        checkOut: futureDate(32),
        adults: 1,
        guest: { name: "Lookup Guest", email: "real@example.com", phone: "01711110015" },
      },
    });

    // Wrong email for real code vs non-existent code return identical status & message
    const wrongEmail = await api("/public/bookings/lookup", {
      method: "POST",
      body: { code: b.json.booking.code, email: "wrong@example.com" },
    });
    const fakeCode = await api("/public/bookings/lookup", {
      method: "POST",
      body: { code: "RN-ZZZZZZ", email: "wrong@example.com" },
    });
    assert.equal(wrongEmail.status, 404);
    assert.equal(fakeCode.status, 404);
    assert.equal(wrongEmail.json.message, fakeCode.json.message);

    // Guest (401) and normal tenant (403) blocked from admin booking routes
    const unauth = await api("/admin/bookings");
    assert.equal(unauth.status, 401);

    const tenantAttempt = await api("/admin/bookings", { cookie: tenantCookie });
    assert.equal(tenantAttempt.status, 403);

    // Rate limit enforcement
    process.env.PUBLIC_RATE_LIMIT_PER_MIN = "2";
    const limited = await api("/public/property");
    assert.equal(limited.status, 429);
  });

  it("10. Availability, calendar, instant mode, check-in/out, invoice, stats, dashboard & contact form", async () => {
    const unit = demoUnits[10];
    const checkIn = futureDate(40);
    const checkOut = futureDate(42);

    // Switch to instant approval mode
    const propRes = await api("/admin/property", {
      method: "PATCH",
      cookie: adminCookie,
      body: { approvalMode: "instant" },
    });
    assert.equal(propRes.status, 200);
    assert.equal(propRes.json.property.approvalMode, "instant");

    // Availability lists unit before booking
    const availBefore = await api(`/public/availability?checkIn=${checkIn}&checkOut=${checkOut}&guests=2`);
    assert.equal(availBefore.status, 200);
    assert.ok(availBefore.json.units.some((u) => String(u._id) === String(unit._id)));

    // Create instant-approved booking
    const bRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn,
        checkOut,
        adults: 2,
        guest: { name: "Instant Guest", email: "instant@example.com", phone: "01711110099" },
      },
    });
    assert.equal(bRes.status, 201);
    assert.equal(bRes.json.booking.status, "approved");

    // Calendar shows held
    const calHeld = await api(`/public/units/${unit._id}/calendar?from=${checkIn}&to=${checkOut}`);
    assert.equal(calHeld.status, 200);
    assert.equal(calHeld.json.days[0].status, "held");
    assert.equal(calHeld.json.days[2].status, "available");

    // Admin mark paid -> check-in -> check-out
    const paidRes = await api(`/admin/bookings/${bRes.json.booking._id}/mark-paid`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { method: "bKash" },
    });
    assert.equal(paidRes.status, 200);
    assert.equal(paidRes.json.booking.status, "confirmed");

    const calBooked = await api(`/public/units/${unit._id}/calendar?from=${checkIn}&to=${checkOut}`);
    assert.equal(calBooked.json.days[0].status, "booked");

    const checkInRes = await api(`/admin/bookings/${bRes.json.booking._id}/check-in`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(checkInRes.status, 200);
    assert.equal(checkInRes.json.booking.status, "checked_in");

    const checkOutRes = await api(`/admin/bookings/${bRes.json.booking._id}/check-out`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(checkOutRes.status, 200);
    assert.equal(checkOutRes.json.booking.status, "completed");

    // Public & Admin Invoice API
    const pubInv = await api(`/public/bookings/${bRes.json.booking.code}/invoice?email=instant@example.com`);
    assert.equal(pubInv.status, 200);
    assert.equal(pubInv.json.invoice.invoiceNumber, `INV-${bRes.json.booking.code}`);

    const admInv = await api(`/admin/bookings/${bRes.json.booking._id}/invoice`, { cookie: adminCookie });
    assert.equal(admInv.status, 200);
    assert.equal(admInv.json.invoice.payments.length, 1);

    // Contact form & Admin contact messages
    const contactRes = await api("/public/contact", {
      method: "POST",
      body: {
        name: "Visitor",
        email: "visitor@example.com",
        phone: "01799999999",
        subject: "Early check-in",
        message: "Can I check in at 12 PM?",
      },
    });
    assert.equal(contactRes.status, 201);

    const msgsRes = await api("/admin/contact-messages", { cookie: adminCookie });
    assert.equal(msgsRes.status, 200);
    assert.equal(msgsRes.json.total, 1);

    const listBookingsRes = await api("/admin/bookings?status=completed", { cookie: adminCookie });
    assert.equal(listBookingsRes.status, 200);
    assert.equal(listBookingsRes.json.total, 1);

    // Booking stats & Admin dashboard bookingStats
    const statsRes = await api("/admin/bookings/stats", { cookie: adminCookie });
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.json.stats.byStatus.completed, 1);
    assert.ok(statsRes.json.stats.bookingRevenueTotal > 0);

    const dashRes = await api("/admin", { cookie: adminCookie });
    assert.equal(dashRes.status, 200);
    assert.ok(dashRes.json.bookingStats);
    assert.equal(dashRes.json.bookingStats.totalBookings, 1);
  });
});
