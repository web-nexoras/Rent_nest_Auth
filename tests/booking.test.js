const { describe, it, before, after, beforeEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-booking-tests";
process.env.SSL_IS_LIVE = "false";
process.env.SSL_STORE_ID = "test_store";
process.env.SSL_STORE_PASSWORD = "test_password";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "500";
process.env.CONTACT_LIMIT_PER_HOUR = "500";
process.env.GUEST_LOOKUP_LIMIT_PER_15MIN = "500";
process.env.MAX_ACTIVE_HOLDS_PER_CONTACT = "2";
// Ensure tests do not attempt external SMTP/Brevo network calls
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;
delete process.env.BREVO_API_KEY;
delete process.env.RESEND_API_KEY;

const { app } = require("../server");
const { seedTestPropertyAndUnits, resetTestBookingData } = require("./helpers/testFixtures");
const {
  expireStaleBookings,
  healOrphanBookingNights,
  resetSelfHealThrottle,
} = require("../helpers/booking/expireBookings");
const { calculateBookingPricing } = require("../helpers/booking/pricing");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");
const { signStatusToken, verifyStatusToken } = require("../helpers/booking/statusToken");
const { processBookingPaymentSuccess } = require("../helpers/sslcommerz/bookingPaymentService");
const { listPendingBookings } = require("../scripts/listPendingBookings");
const bookingEmails = require("../helpers/email/bookingEmails");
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

    const seeded = await seedTestPropertyAndUnits();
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
    process.env.NODE_ENV = "test";
    process.env.SSL_IS_LIVE = "false";
    process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
    process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "500";
    process.env.CONTACT_LIMIT_PER_HOUR = "500";
    process.env.GUEST_LOOKUP_LIMIT_PER_15MIN = "500";
    process.env.MAX_ACTIVE_HOLDS_PER_CONTACT = "2";
    delete process.env.PUBLIC_API_URL;
    await propertySchema.updateOne(
      {},
      {
        $set: {
          approvalMode: "manual",
          "payments.onlineEnabled": true,
          "payments.offlineInstructions": "Pay offline at reception",
        },
      },
    );
    await unitSchema.updateMany({}, { $set: { isBookable: true } });
    await resetTestBookingData();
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

    // 5b. Legacy pending booking -> admin reject -> releases nights
    const legacyPending = await bookingSchema.create({
      property: unit.property,
      code: `RN-LEG${Date.now().toString(36).slice(-4).toUpperCase()}`,
      unit: unit._id,
      category: unit.category,
      unitNumber: unit.unitNumber,
      floor: unit.floor,
      categoryName: "Test Suite",
      categorySlug: "test-suite",
      guest: { name: "Reject Guest", email: "rej@example.com", phone: "01711110006", country: "Bangladesh" },
      adults: 1,
      children: 0,
      checkIn,
      checkOut,
      nights: 3,
      rateType: "nightly",
      pricing: {
        baseNightlyRate: 1000,
        effectiveNightlyRate: 1000,
        nights: 3,
        rateType: "nightly",
        baseSubtotal: 3000,
        discountPercent: 0,
        discountAmount: 0,
        subtotal: 3000,
        cleaningFee: 0,
        serviceCharge: 0,
        taxAmount: 0,
        total: 3000,
        currency: "BDT",
      },
      status: "pending",
      paymentStatus: "unpaid",
      expiresAt: new Date(Date.now() + 3600_000),
      source: "online",
    });
    await unitNightSchema.insertMany([
      { property: unit.property, unit: unit._id, date: checkIn, booking: legacyPending._id, kind: "booking" },
      { property: unit.property, unit: unit._id, date: addDays(checkIn, 1), booking: legacyPending._id, kind: "booking" },
      { property: unit.property, unit: unit._id, date: addDays(checkIn, 2), booking: legacyPending._id, kind: "booking" },
    ]);

    const pendingReport = await listPendingBookings();
    assert.equal(pendingReport.count, 1);
    assert.equal(pendingReport.bookings[0].code, legacyPending.code);

    const rejRes = await api(`/admin/bookings/${legacyPending._id}/reject`, {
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

  it("6. Non-bookable units or maintenance blocks cannot be booked", async () => {
    const disabledUnit = demoUnits[4];
    await unitSchema.updateOne(
      { _id: disabledUnit._id },
      { $set: { isBookable: false } },
    );

    const resDisabled = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: disabledUnit._id,
        checkIn: futureDate(5),
        checkOut: futureDate(7),
        adults: 1,
        guest: { name: "Disabled Unit Guest", email: "g@example.com", phone: "01711110009" },
      },
    });
    assert.equal(resDisabled.status, 409);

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

    // 7 nights weekly discount (7%)
    const q7 = await api("/public/quote", {
      method: "POST",
      body: { unitId: e501._id, checkIn: futureDate(5), checkOut: futureDate(12), adults: 2 },
    });
    assert.equal(q7.status, 200);
    assert.equal(q7.json.quote.rateType, "weekly");
    assert.equal(q7.json.quote.baseSubtotal, 18200);
    assert.equal(q7.json.quote.discountAmount, 1274);
    assert.equal(q7.json.quote.subtotal, 16926);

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
    assert.equal(bRes.json.booking.status, "approved");
    const code = bRes.json.booking.code;

    // Stub SSLCommerz gateway session init and validation endpoints
    const originalFetch = globalThis.fetch;
    try {
      let mockValidationResponse = { status: "FAILED", tran_id: "", amount: 0, currency: "BDT" };
      let mockSessionResponse = {
        status: "SUCCESS",
        GatewayPageURL: "https://sandbox.sslcommerz.com/gw/test-session",
      };
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes("gwprocess/v4/api.php")) {
          return new Response(JSON.stringify(mockSessionResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (String(url).includes("validationserverAPI.php")) {
          return new Response(JSON.stringify(mockValidationResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return originalFetch(url, opts);
      };

      // Init payment
      const payInit = await api(`/public/bookings/${code}/pay`, { method: "POST" });
      assert.equal(payInit.status, 200);
      const { tranId, amount } = payInit.json;
      mockValidationResponse = { status: "FAILED", tran_id: tranId, amount, currency: "BDT" };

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

      // 8b. Mocked SSLCommerz validation API: reject non-VALID status, wrong amount, wrong tran_id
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

      // 8d. Sandbox checkout routes are removed (404) and failed gateway init returns 502 with no fake fallback
      const unit2 = demoUnits[7];
      const b2 = await api("/public/bookings", {
        method: "POST",
        body: {
          unitId: unit2._id,
          checkIn: futureDate(20),
          checkOut: futureDate(22),
          adults: 2,
          guest: { name: "Gateway Guest", email: "gateway@example.com", phone: "01711110012" },
        },
      });
      assert.equal(b2.json.booking.status, "approved");

      mockSessionResponse = { status: "FAILED", failedreason: "Invalid credentials" };
      const payFail502 = await api(`/public/bookings/${b2.json.booking.code}/pay`, { method: "POST" });
      assert.equal(payFail502.status, 502);

      const noBookingSandbox = await api("/payments/booking/sandbox-checkout?tran_id=ANY");
      assert.equal(noBookingSandbox.status, 404);
      const noRentSandbox = await api("/payments/ssl/sandbox-checkout?tran_id=ANY");
      assert.equal(noRentSandbox.status, 404);

      mockSessionResponse = {
        status: "SUCCESS",
        GatewayPageURL: "https://sandbox.sslcommerz.com/gw/test-session-2",
      };
      const pay2 = await api(`/public/bookings/${b2.json.booking.code}/pay`, { method: "POST" });
      assert.equal(pay2.status, 200);

      mockValidationResponse = {
        status: "VALID",
        tran_id: pay2.json.tranId,
        val_id: "VAL-GW-2",
        amount: pay2.json.amount,
        currency: "BDT",
      };
      const successPayRes = await api("/payments/booking/success", {
        method: "POST",
        body: {
          tran_id: pay2.json.tranId,
          val_id: "VAL-GW-2",
          amount: pay2.json.amount,
          currency: "BDT",
        },
      });
      assert.equal(successPayRes.status, 302);
      assert.match(successPayRes.headers.get("location"), /payment=success/);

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
      assert.equal(bExp.json.booking.status, "approved");
      const payExp = await api(`/public/bookings/${bExp.json.booking.code}/pay`, { method: "POST" });
      assert.equal(payExp.status, 200);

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

      const lateValId = `VAL-LATE-${Date.now()}`;
      mockValidationResponse = {
        status: "VALID",
        tran_id: payExp.json.tranId,
        val_id: lateValId,
        amount: payExp.json.amount,
        currency: "BDT",
      };
      const lateIpn = await api("/payments/booking/ipn", {
        method: "POST",
        body: {
          tran_id: payExp.json.tranId,
          val_id: lateValId,
          amount: payExp.json.amount,
          currency: "BDT",
        },
      });
      assert.equal(lateIpn.status, 200);
      assert.equal(lateIpn.json.outcome, "refund_due");
      assert.equal(lateIpn.json.paymentStatus, "refund_due");
    } finally {
      globalThis.fetch = originalFetch;
    }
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

    // Deprecated approvalMode is accepted silently (ignored) and omitted from public property
    const propRes = await api("/admin/property", {
      method: "PATCH",
      cookie: adminCookie,
      body: { approvalMode: "manual" },
    });
    assert.equal(propRes.status, 200);
    const pubProp = await api("/public/property");
    assert.equal(pubProp.status, 200);
    assert.equal(pubProp.json.property.approvalMode, undefined);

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

  it("11. Abuse protection & hygiene: honeypot, active hold cap, booking-create limiter, property payments, CORS in prod", async () => {
    // 11a. getPublicProperty exposes payments and omits removed demoMode field
    const pubProp = await api("/public/property");
    assert.equal(pubProp.status, 200);
    assert.equal(pubProp.json.demoMode, undefined);
    assert.deepEqual(pubProp.json.property.payments, {
      onlineEnabled: true,
      offlineInstructions: "Pay offline at reception",
    });

    // 11b. Honeypot rejects non-empty website field with 400
    const honeypotRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[11]._id,
        checkIn: futureDate(50),
        checkOut: futureDate(52),
        adults: 1,
        website: "https://spam-bot.example.com",
        guest: { name: "Bot Guest", email: "bot@example.com", phone: "01711119001" },
      },
    });
    assert.equal(honeypotRes.status, 400);
    assert.deepEqual(honeypotRes.json, { success: false, message: "Invalid request" });

    // 11c. Active hold cap: 3rd active hold for same phone (last 10 digits) or same email returns 429
    const h1 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[11]._id,
        checkIn: futureDate(50),
        checkOut: futureDate(52),
        adults: 1,
        guest: { name: "Hold Tester", email: "holdcap@example.com", phone: "+8801711119002" },
      },
    });
    assert.equal(h1.status, 201);

    const h2 = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[12]._id,
        checkIn: futureDate(50),
        checkOut: futureDate(52),
        adults: 1,
        guest: { name: "Hold Tester", email: "other-email@example.com", phone: "01711119002" },
      },
    });
    assert.equal(h2.status, 201);

    // 3rd hold matching phone (last 10 digits) -> 429
    const h3Phone = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[13]._id,
        checkIn: futureDate(50),
        checkOut: futureDate(52),
        adults: 1,
        guest: { name: "Hold Tester", email: "third-email@example.com", phone: "01711119002" },
      },
    });
    assert.equal(h3Phone.status, 429);

    // 2nd hold for holdcap@example.com (different phone) succeeds, 3rd for same email -> 429
    const h2Email = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[15]._id,
        checkIn: futureDate(50),
        checkOut: futureDate(52),
        adults: 1,
        guest: { name: "Hold Tester", email: "holdcap@example.com", phone: "01799998888" },
      },
    });
    assert.equal(h2Email.status, 201);

    const h3Email = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[16]._id,
        checkIn: futureDate(50),
        checkOut: futureDate(52),
        adults: 1,
        guest: { name: "Hold Tester", email: "holdcap@example.com", phone: "01799997777" },
      },
    });
    assert.equal(h3Email.status, 429);

    // 11d. CORS rejects localhost in production
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      const corsBlocked = await api("/public/property", {
        headers: { Origin: "http://localhost:3000" },
      });
      assert.equal(corsBlocked.status, 403);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    // 11e. PUBLIC_API_URL overrides SSL gateway callback URLs
    process.env.PUBLIC_API_URL = "https://api.rentnest.example.com";
    const origFetchUrlTest = globalThis.fetch;
    let capturedSuccessUrl = "";
    try {
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes("gwprocess/v4/api.php")) {
          const params = new URLSearchParams(opts.body);
          capturedSuccessUrl = params.get("success_url") || "";
          return new Response(
            JSON.stringify({ status: "SUCCESS", GatewayPageURL: "https://sandbox.sslcommerz.com/gw/url-test" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return origFetchUrlTest(url, opts);
      };
      const payUrlRes = await api(`/public/bookings/${h1.json.booking.code}/pay`, { method: "POST" });
      assert.equal(payUrlRes.status, 200);
      assert.ok(capturedSuccessUrl.startsWith("https://api.rentnest.example.com/"));
    } finally {
      globalThis.fetch = origFetchUrlTest;
      delete process.env.PUBLIC_API_URL;
    }

    // 11g. bookingCreateLimiter returns 429 when BOOKING_CREATE_LIMIT_PER_HOUR is set low
    process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "2";
    const rateLimitedCreate = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[14]._id,
        checkIn: futureDate(55),
        checkOut: futureDate(57),
        adults: 1,
        guest: { name: "Rate Guest", email: "rate@example.com", phone: "01711119009" },
      },
    });
    assert.equal(rateLimitedCreate.status, 429);
  });

  it("12. Unit status grid (B11b-1): returns all 4 statuses, tenant/capacity reasons, counts, and zero PII", async () => {
    const checkIn = futureDate(60);
    const checkOut = futureDate(63);

    // Pick 4 Corner Family Suite units (maxGuests=6) + 1 Compact Urban Studio (maxGuests=3)
    const cornerCat = demoCategories.find((c) => c.slug === "corner-family-suite");
    const studioCat = demoCategories.find((c) => c.slug === "compact-urban-studio");
    const cornerUnits = demoUnits.filter((u) => String(u.category) === String(cornerCat._id));
    const studioUnits = demoUnits.filter((u) => String(u.category) === String(studioCat._id));

    const heldUnit = cornerUnits[0];
    const bookedUnit = cornerUnits[1];
    const blockedUnit = cornerUnits[2];
    const tenantUnit = cornerUnits[3];
    const availableUnit = cornerUnits[4];

    // Held (pending) booking
    const bHeld = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: heldUnit._id,
        checkIn,
        checkOut,
        adults: 2,
        guest: { name: "Secret Held Guest", email: "held-pii@example.com", phone: "01712340001" },
      },
    });
    assert.equal(bHeld.status, 201);

    // Booked (confirmed) booking
    const bBooked = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: bookedUnit._id,
        checkIn,
        checkOut,
        adults: 2,
        guest: { name: "Secret Booked Guest", email: "booked-pii@example.com", phone: "01712340002" },
      },
    });
    assert.equal(bBooked.status, 201);
    const markPaidRes = await api(`/admin/bookings/${bBooked.json.booking._id}/mark-paid`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(markPaidRes.status, 200);

    // Maintenance block
    const blkRes = await api("/admin/blocks", {
      method: "POST",
      cookie: adminCookie,
      body: { unitId: blockedUnit._id, checkIn, checkOut, reason: "Plumbing" },
    });
    assert.equal(blkRes.status, 201);

    // Disabled / non-bookable unit
    await unitSchema.updateOne(
      { _id: tenantUnit._id },
      { $set: { isBookable: false } },
    );

    // Query with guests=4 so Compact Urban Studio (maxGuests=3) is unavailable due to capacity
    const availRes = await api(`/public/availability?checkIn=${checkIn}&checkOut=${checkOut}&guests=4`);
    assert.equal(availRes.status, 200);

    const { unitStatuses, statusCounts } = availRes.json;
    assert.equal(unitStatuses.length, 48);

    const findStatus = (id) => unitStatuses.find((u) => String(u.unitId) === String(id));
    assert.equal(findStatus(heldUnit._id).status, "held");
    assert.equal(findStatus(heldUnit._id).pricing, null);
    assert.equal(findStatus(bookedUnit._id).status, "booked");
    assert.equal(findStatus(bookedUnit._id).pricing, null);
    assert.equal(findStatus(blockedUnit._id).status, "unavailable");
    assert.equal(findStatus(blockedUnit._id).reason, "maintenance_block");
    assert.equal(findStatus(blockedUnit._id).pricing, null);
    assert.equal(findStatus(tenantUnit._id).status, "unavailable");
    assert.equal(findStatus(tenantUnit._id).reason, "not_bookable");
    assert.equal(findStatus(tenantUnit._id).pricing, null);
    assert.equal(findStatus(availableUnit._id).status, "available");
    assert.ok(findStatus(availableUnit._id).pricing?.total > 0);
    assert.equal(findStatus(studioUnits[0]._id).status, "unavailable");
    assert.equal(findStatus(studioUnits[0]._id).reason, "capacity");

    // Counts per category sum to total
    for (const cat of demoCategories) {
      const counts = statusCounts[cat.slug];
      assert.ok(counts, `Missing statusCounts for ${cat.slug}`);
      assert.equal(
        counts.available + counts.held + counts.booked + counts.unavailable,
        counts.total,
      );
      assert.equal(counts.total, 12);
    }

    // Zero PII / booking IDs in unitStatuses
    const serialized = JSON.stringify(unitStatuses);
    assert.equal(serialized.includes("Secret Held Guest"), false);
    assert.equal(serialized.includes("held-pii@example.com"), false);
    assert.equal(serialized.includes(bHeld.json.booking._id), false);
    assert.equal(serialized.includes(bBooked.json.booking._id), false);
    for (const item of unitStatuses) {
      assert.equal(item.guest, undefined);
      assert.equal(item.booking, undefined);
      assert.equal(item.bookingId, undefined);
    }
  });

  it("13. Signed status token (B11b-2): validation, redirects, create response & status endpoint", async () => {
    // 13a. Unit checks for signStatusToken & verifyStatusToken
    const tok = signStatusToken("RN-ABC123");
    assert.equal(verifyStatusToken("RN-ABC123", tok), true);
    assert.equal(verifyStatusToken("rn-abc123", tok), true);
    assert.equal(verifyStatusToken("RN-OTHER", tok), false);
    assert.equal(verifyStatusToken("RN-ABC123", `${tok}tampered`), false);
    assert.equal(verifyStatusToken("RN-ABC123", "not-a-valid-token"), false);

    const expiredTok = signStatusToken("RN-ABC123", -1);
    assert.equal(verifyStatusToken("RN-ABC123", expiredTok), false);

    // 13b. createPublicBooking returns statusToken & status endpoint works with it
    const unit = demoUnits[17];
    const bRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(70),
        checkOut: futureDate(72),
        adults: 2,
        guest: { name: "Token Guest", email: "token@example.com", phone: "01711119991" },
      },
    });
    assert.equal(bRes.status, 201);
    assert.ok(bRes.json.statusToken);
    const { code } = bRes.json.booking;

    const statusOk = await api(`/public/bookings/${code}/status?token=${encodeURIComponent(bRes.json.statusToken)}`);
    assert.equal(statusOk.status, 200);
    assert.equal(statusOk.headers.get("cache-control"), "no-store");
    assert.equal(statusOk.json.booking.code, code);
    assert.ok(Array.isArray(statusOk.json.payments));

    // Missing / invalid / wrong-code token returns generic 404 matching lookup
    const missingTok = await api(`/public/bookings/${code}/status`);
    const badTok = await api(`/public/bookings/${code}/status?token=invalid.token`);
    const wrongCodeTok = await api(`/public/bookings/${code}/status?token=${encodeURIComponent(signStatusToken("RN-WRONG1"))}`);
    assert.equal(missingTok.status, 404);
    assert.equal(badTok.status, 404);
    assert.equal(wrongCodeTok.status, 404);
    assert.equal(missingTok.json.message, "Booking not found or contact details do not match");

    // 13c. Success, fail, and cancel redirects append working &token=...
    const origFetch13 = globalThis.fetch;
    try {
      let valPayload13 = { status: "VALID", tran_id: "", amount: 0, currency: "BDT", val_id: "" };
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes("gwprocess/v4/api.php")) {
          return new Response(
            JSON.stringify({ status: "SUCCESS", GatewayPageURL: "https://sandbox.sslcommerz.com/gw/t13" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (String(url).includes("validationserverAPI.php")) {
          return new Response(JSON.stringify(valPayload13), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return origFetch13(url, opts);
      };

      const payInit = await api(`/public/bookings/${code}/pay`, { method: "POST" });
      assert.equal(payInit.status, 200);

      const failRedir = await api("/payments/booking/fail", {
        method: "POST",
        body: { tran_id: payInit.json.tranId },
      });
      assert.equal(failRedir.status, 302);
      const failLoc = new URL(failRedir.headers.get("location"));
      assert.equal(failLoc.pathname, `/bookings/${code}`);
      assert.equal(failLoc.searchParams.get("payment"), "failed");
      assert.ok(failLoc.searchParams.get("token"));

      const payInit2 = await api(`/public/bookings/${code}/pay`, { method: "POST" });
      const cancelRedir = await api("/payments/booking/cancel", {
        method: "POST",
        body: { tran_id: payInit2.json.tranId },
      });
      assert.equal(cancelRedir.status, 302);
      const cancelLoc = new URL(cancelRedir.headers.get("location"));
      assert.equal(cancelLoc.pathname, `/bookings/${code}`);
      assert.equal(cancelLoc.searchParams.get("payment"), "cancelled");
      assert.ok(cancelLoc.searchParams.get("token"));

      const payInit3 = await api(`/public/bookings/${code}/pay`, { method: "POST" });
      const valId = "VAL-T13-OK";
      valPayload13 = {
        status: "VALID",
        tran_id: payInit3.json.tranId,
        val_id: valId,
        amount: payInit3.json.amount,
        currency: "BDT",
      };

      const successRedir = await api("/payments/booking/success", {
        method: "POST",
        body: {
          tran_id: payInit3.json.tranId,
          val_id: valId,
          amount: payInit3.json.amount,
          currency: "BDT",
        },
      });
      assert.equal(successRedir.status, 302);
      const successLoc = new URL(successRedir.headers.get("location"));
      assert.equal(successLoc.pathname, `/bookings/${code}`);
      assert.equal(successLoc.searchParams.get("payment"), "success");
      const redirectToken = successLoc.searchParams.get("token");
      assert.ok(redirectToken);

      const afterPayStatus = await api(`/public/bookings/${code}/status?token=${encodeURIComponent(redirectToken)}`);
      assert.equal(afterPayStatus.status, 200);
      assert.equal(afterPayStatus.json.booking.status, "confirmed");
      assert.equal(afterPayStatus.json.payments.length >= 1, true);
      const paidSummary = afterPayStatus.json.payments.find((p) => p.status === "paid");
      assert.ok(paidSummary);
      assert.deepEqual(Object.keys(paidSummary).sort(), ["amount", "paidAt", "status"]);
    } finally {
      globalThis.fetch = origFetch13;
    }
  });

  it("14. Concurrency race: expireStaleBookings vs processBookingPaymentSuccess across 20 iterations keeps UnitNight invariant", async () => {
    const unit = demoUnits[18];
    const origFetch14 = globalThis.fetch;
    let activeValResponse = { status: "VALID", tran_id: "", amount: 0, currency: "BDT", val_id: "" };

    try {
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes("gwprocess/v4/api.php")) {
          return new Response(
            JSON.stringify({ status: "SUCCESS", GatewayPageURL: "https://sandbox.sslcommerz.com/gw/race" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (String(url).includes("validationserverAPI.php")) {
          return new Response(JSON.stringify(activeValResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return origFetch14(url, opts);
      };

      for (let i = 0; i < 20; i += 1) {
        const checkIn = futureDate(80 + i * 3);
        const checkOut = futureDate(82 + i * 3);

        const bRes = await api("/public/bookings", {
          method: "POST",
          body: {
            unitId: unit._id,
            checkIn,
            checkOut,
            adults: 1,
            guest: {
              name: `Race Guest ${i}`,
              email: `race${i}@example.com`,
              phone: `017122200${String(i).padStart(2, "0")}`,
            },
          },
        });
        assert.equal(bRes.status, 201);
        const bookingId = bRes.json.booking._id;
        const code = bRes.json.booking.code;

        const payInit = await api(`/public/bookings/${code}/pay`, { method: "POST" });
        assert.equal(payInit.status, 200);

        // Push expiresAt into the past and race expiry vs payment settlement concurrently
        await bookingSchema.updateOne(
          { _id: bookingId },
          { $set: { expiresAt: new Date(Date.now() - 60_000) } },
        );

        const valId = `VAL-RACE-${i}-${Date.now()}`;
        activeValResponse = {
          status: "VALID",
          tran_id: payInit.json.tranId,
          val_id: valId,
          amount: payInit.json.amount,
          currency: "BDT",
        };

        await Promise.all([
          expireStaleBookings(),
          processBookingPaymentSuccess({
            data: {
              tran_id: payInit.json.tranId,
              val_id: valId,
              amount: payInit.json.amount,
              currency: "BDT",
            },
          }),
        ]);

        const finalBooking = await bookingSchema.findById(bookingId).lean();
        const nightCount = await unitNightSchema.countDocuments({ booking: bookingId });

        if (finalBooking.status === "confirmed") {
          assert.equal(nightCount, finalBooking.nights);
        } else {
          assert.equal(finalBooking.paymentStatus, "refund_due");
        }
      }
    } finally {
      globalThis.fetch = origFetch14;
    }
  });

  it("15. Parallel success + IPN callbacks produce exactly one confirmed statusHistory entry and one receipt email", async () => {
    const unit = demoUnits[19];
    const bRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(150),
        checkOut: futureDate(153),
        adults: 2,
        guest: { name: "Parallel Pay", email: "parallel@example.com", phone: "01713330001" },
      },
    });
    assert.equal(bRes.status, 201);
    const { _id: bookingId, code } = bRes.json.booking;

    const origFetch15 = globalThis.fetch;
    const emailMock = mock.method(bookingEmails, "sendBookingPaymentReceiptEmail", async () => true);
    try {
      let valPayload15 = null;
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes("gwprocess/v4/api.php")) {
          return new Response(
            JSON.stringify({ status: "SUCCESS", GatewayPageURL: "https://sandbox.sslcommerz.com/gw/par" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (String(url).includes("validationserverAPI.php")) {
          return new Response(JSON.stringify(valPayload15), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return origFetch15(url, opts);
      };

      const payInit = await api(`/public/bookings/${code}/pay`, { method: "POST" });
      assert.equal(payInit.status, 200);

      const valId = `VAL-PAR-${Date.now()}`;
      valPayload15 = {
        status: "VALID",
        tran_id: payInit.json.tranId,
        val_id: valId,
        amount: payInit.json.amount,
        currency: "BDT",
      };
      const payload = {
        tran_id: payInit.json.tranId,
        val_id: valId,
        amount: payInit.json.amount,
        currency: "BDT",
      };

      const [successRes, ipnRes] = await Promise.all([
        api("/payments/booking/success", { method: "POST", body: payload }),
        api("/payments/booking/ipn", { method: "POST", body: payload }),
      ]);
      assert.equal(successRes.status, 302);
      assert.equal(ipnRes.status, 200);

      // Give non-blocking microtask queue a tick for fire-and-forget email dispatch
      await new Promise((r) => setTimeout(r, 30));

      const finalBooking = await bookingSchema.findById(bookingId).lean();
      const confirmedEntries = finalBooking.statusHistory.filter((h) => h.status === "confirmed");
      assert.equal(confirmedEntries.length, 1);
      assert.equal(emailMock.mock.callCount(), 1);
    } finally {
      globalThis.fetch = origFetch15;
      emailMock.mock.restore();
    }
  });

  it("16. Orphan UnitNight self-heal: cancelled booking with leftover nights is cleaned up without touching blocks", async () => {
    const unit = demoUnits[20];
    const blockUnit = demoUnits[21];
    const checkIn = futureDate(160);
    const checkOut = futureDate(163);

    const bRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn,
        checkOut,
        adults: 1,
        guest: { name: "Orphan Guest", email: "orphan@example.com", phone: "01714440001" },
      },
    });
    assert.equal(bRes.status, 201);

    // Maintenance block on another unit must never be deleted by self-heal
    const blkRes = await api("/admin/blocks", {
      method: "POST",
      cookie: adminCookie,
      body: { unitId: blockUnit._id, checkIn, checkOut, reason: "Painting" },
    });
    assert.equal(blkRes.status, 201);

    // Simulate crash: booking marked cancelled directly without deleting UnitNight rows
    await bookingSchema.updateOne(
      { _id: bRes.json.booking._id },
      { $set: { status: "cancelled" } },
    );
    assert.equal(await unitNightSchema.countDocuments({ booking: bRes.json.booking._id }), 3);

    // Advance past 60s throttle window and verify self-heal cleans orphans + subsequent immediate call is throttled
    resetSelfHealThrottle();
    await expireStaleBookings();
    const throttledCheck = await healOrphanBookingNights();
    assert.equal(throttledCheck.throttled, true);

    // Orphans removed; unit is available in both availability and calendar; block untouched
    assert.equal(await unitNightSchema.countDocuments({ booking: bRes.json.booking._id }), 0);
    assert.equal(await unitNightSchema.countDocuments({ unit: blockUnit._id, kind: "block" }), 3);

    const avail = await api(`/public/availability?checkIn=${checkIn}&checkOut=${checkOut}&guests=1`);
    assert.equal(avail.status, 200);
    assert.ok(avail.json.units.some((u) => String(u._id) === String(unit._id)));
    const gridEntry = avail.json.unitStatuses.find((u) => String(u.unitId) === String(unit._id));
    assert.equal(gridEntry.status, "available");

    const cal = await api(`/public/units/${unit._id}/calendar?from=${checkIn}&to=${futureDate(162)}`);
    assert.equal(cal.status, 200);
    assert.ok(cal.json.days.every((d) => d.status === "available"));
  });

  it("17. Double submit of identical booking request returns HTTP 200 with the same booking code", async () => {
    const unit = demoUnits[22];
    const body = {
      unitId: unit._id,
      checkIn: futureDate(170),
      checkOut: futureDate(173),
      adults: 2,
      guest: { name: "Double Submit", email: "double@example.com", phone: "01715550001" },
    };

    const first = await api("/public/bookings", { method: "POST", body });
    assert.equal(first.status, 201);

    const second = await api("/public/bookings", { method: "POST", body });
    assert.equal(second.status, 200);
    assert.equal(second.json.booking.code, first.json.booking.code);
    assert.ok(second.json.statusToken);
  });

  it("18. Status guards: legacy pending booking approves cleanly, while approve/reject on non-pending returns 409", async () => {
    const unit = demoUnits[23];
    const unit2 = demoUnits[24];
    const checkIn = futureDate(180);
    const checkOut = futureDate(182);

    // Legacy pending booking directly in DB can still be approved by admin
    const legacyPending = await bookingSchema.create({
      property: unit2.property,
      code: `RN-OLD${Date.now().toString(36).slice(-4).toUpperCase()}`,
      unit: unit2._id,
      category: unit2.category,
      unitNumber: unit2.unitNumber,
      floor: unit2.floor,
      categoryName: "Test Suite",
      categorySlug: "test-suite",
      guest: { name: "Legacy Pending", email: "legacy@example.com", phone: "01716660002", country: "Bangladesh" },
      adults: 1,
      children: 0,
      checkIn,
      checkOut,
      nights: 2,
      rateType: "nightly",
      pricing: {
        baseNightlyRate: 1000,
        effectiveNightlyRate: 1000,
        nights: 2,
        rateType: "nightly",
        baseSubtotal: 2000,
        discountPercent: 0,
        discountAmount: 0,
        subtotal: 2000,
        cleaningFee: 0,
        serviceCharge: 0,
        taxAmount: 0,
        total: 2000,
        currency: "BDT",
      },
      status: "pending",
      paymentStatus: "unpaid",
      expiresAt: new Date(Date.now() + 3600_000),
      source: "online",
    });

    const approveLegacy = await api(`/admin/bookings/${legacyPending._id}/approve`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(approveLegacy.status, 200);
    assert.equal(approveLegacy.json.booking.status, "approved");

    // Newly created booking starts as approved; both approve and reject must return 409
    const bRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn,
        checkOut,
        adults: 1,
        guest: { name: "Guard Guest", email: "guard@example.com", phone: "01716660001" },
      },
    });
    assert.equal(bRes.status, 201);
    assert.equal(bRes.json.booking.status, "approved");
    const bookingId = bRes.json.booking._id;

    const approveNonPending = await api(`/admin/bookings/${bookingId}/approve`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(approveNonPending.status, 409);

    const rejectApproved = await api(`/admin/bookings/${bookingId}/reject`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { reason: "Should fail 409 on non-pending" },
    });
    assert.equal(rejectApproved.status, 409);

    const paidRes = await api(`/admin/bookings/${bookingId}/mark-paid`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(paidRes.status, 200);

    const rejectConfirmed = await api(`/admin/bookings/${bookingId}/reject`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { reason: "Too late" },
    });
    assert.equal(rejectConfirmed.status, 409);
  });
});
