const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-be5-tests";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "500";
process.env.GUEST_LOOKUP_LIMIT_PER_15MIN = "500";
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;
delete process.env.BREVO_API_KEY;
delete process.env.RESEND_API_KEY;

const { app } = require("../server");
const { resetTestBookingData } = require("./helpers/testFixtures");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");
const { anonymizeOldGuests } = require("../scripts/anonymizeOldGuests");

const authSchema = require("../models/authSchema");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const bookingPaymentSchema = require("../models/bookingPaymentSchema");
const guestNoteSchema = require("../models/guestNoteSchema");
const auditLogSchema = require("../models/auditLogSchema");

let mongoServer;
let server;
let baseUrl;
let adminCookie;
let tenantCookie;
let demoUnits = [];
let demoCategories = [];
let demoProperty;

const futureDate = (daysAhead) => addDays(getTodayInTimezone("Asia/Dhaka"), daysAhead);

const api = async (path, { method = "GET", body, cookie } = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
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
  return { status: res.status, json, text };
};

async function insertBooking({
  code,
  unit,
  category,
  guest,
  checkIn,
  checkOut,
  nights,
  status = "completed",
  paymentStatus = "paid",
  total = 5000,
  createdAt = new Date(),
  completedAt = null,
}) {
  return bookingSchema.create({
    property: demoProperty._id,
    code,
    unit: unit._id,
    unitNumber: unit.unitNumber,
    floor: unit.floor,
    category: category._id,
    categoryName: category.name,
    categorySlug: category.slug,
    guest,
    adults: 2,
    children: 0,
    checkIn,
    checkOut,
    nights,
    rateType: "nightly",
    pricing: {
      currency: "BDT",
      baseNightlyRate: 2500,
      nightlyPremium: 0,
      effectiveNightlyRate: 2500,
      nights,
      rateType: "nightly",
      baseSubtotal: total,
      discountAmount: 0,
      subtotal: total,
      cleaningFee: 0,
      serviceChargePercent: 0,
      serviceCharge: 0,
      taxPercent: 0,
      tax: 0,
      total,
    },
    status,
    paymentStatus,
    completedAt,
    createdAt,
  });
}

describe("BE-5 Guest History, Privacy, and Retention Integration Tests", () => {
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
      guestNoteSchema.syncIndexes(),
      auditLogSchema.syncIndexes(),
      authSchema.syncIndexes(),
    ]);

    const seeded = await resetTestBookingData();
    demoProperty = seeded.property;
    demoCategories = seeded.categories;
    demoUnits = await unitSchema.find({}).sort({ floorLevel: 1, unitNumber: 1 }).lean();

    const admin = await authSchema.create({
      name: "BE5 Admin",
      email: "be5.admin@rentnest.test",
      phone: "01799000222",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    const tenant = await authSchema.create({
      name: "BE5 Tenant",
      email: "be5.tenant@rentnest.test",
      phone: "01799000333",
      password: "password123",
      role: "tenant",
      approvalStatus: "approved",
      isVerified: true,
      isActive: true,
    });

    adminCookie = `accTkn=${jwt.sign({ _id: admin._id }, process.env.JWT_SEC, { expiresIn: "1h" })}`;
    tenantCookie = `accTkn=${jwt.sign({ _id: tenant._id }, process.env.JWT_SEC, { expiresIn: "1h" })}`;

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
    const seeded = await resetTestBookingData();
    demoProperty = seeded.property;
    demoCategories = seeded.categories;
    demoUnits = await unitSchema.find({}).sort({ floorLevel: 1, unitNumber: 1 }).lean();
  });

  it("1. requires admin authentication (401/403) on guest endpoints", async () => {
    const unauth = await api("/guests");
    assert.equal(unauth.status, 401);

    const nonAdmin = await api("/guests", { cookie: tenantCookie });
    assert.equal(nonAdmin.status, 403);
  });

  it("2. aggregates by lowercase email and phone-last-10 fallback, orders history, and saves notes", async () => {
    const unit = demoUnits[0];
    const cat = demoCategories[0];

    await insertBooking({
      code: "RN-G001",
      unit,
      category: cat,
      guest: { name: "Alice Old", email: "Alice@Example.com", phone: "01711112222", country: "BD" },
      checkIn: "2026-01-10",
      checkOut: "2026-01-12",
      nights: 2,
      status: "completed",
      paymentStatus: "paid",
      total: 5000,
      createdAt: new Date("2026-01-05T00:00:00Z"),
    });
    await insertBooking({
      code: "RN-G002",
      unit,
      category: cat,
      guest: { name: "Alice Latest", email: "alice@example.com", phone: "01711112222", country: "BD" },
      checkIn: futureDate(5),
      checkOut: futureDate(8),
      nights: 3,
      status: "confirmed",
      paymentStatus: "paid",
      total: 7500,
      createdAt: new Date("2026-02-05T00:00:00Z"),
    });

    // Phone fallback guest (no email, +880 prefix vs local format share last 10 digits)
    await insertBooking({
      code: "RN-P001",
      unit: demoUnits[1],
      category: cat,
      guest: { name: "Phone Guest A", email: null, phone: "+8801812345678", country: "BD" },
      checkIn: "2026-02-01",
      checkOut: "2026-02-04",
      nights: 3,
      status: "completed",
      paymentStatus: "paid",
      total: 6000,
    });

    const listRes = await api("/guests", { cookie: adminCookie });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.guests.length, 2);

    const alice = listRes.json.guests.find((g) => g.key === "alice@example.com");
    assert.ok(alice);
    assert.equal(alice.name, "Alice Latest");
    assert.equal(alice.completedStays, 1);
    assert.equal(alice.totalNights, 2);
    assert.equal(alice.totalPaid, 12500);
    assert.equal(alice.upcomingCount, 1);
    assert.equal(alice.firstStay, "2026-01-10");
    assert.equal(alice.lastStay, futureDate(5));

    const phoneGuest = listRes.json.guests.find((g) => g.key === "1812345678");
    assert.ok(phoneGuest);
    assert.equal(phoneGuest.completedStays, 1);

    const searchRes = await api("/guests?search=Phone", { cookie: adminCookie });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.json.guests.length, 1);

    const noteRes = await api(`/guests/${encodeURIComponent("alice@example.com")}/note`, {
      method: "PUT",
      cookie: adminCookie,
      body: { note: "Prefers high floor quiet corner" },
    });
    assert.equal(noteRes.status, 200);

    const histRes = await api(`/guests/${encodeURIComponent("alice@example.com")}/history`, {
      cookie: adminCookie,
    });
    assert.equal(histRes.status, 200);
    assert.equal(histRes.json.guest.note, "Prefers high floor quiet corner");
    assert.equal(histRes.json.bookings.length, 2);
    assert.equal(histRes.json.bookings[0].code, "RN-G002");
    assert.equal(histRes.json.bookings[1].code, "RN-G001");
    assert.equal(histRes.json.bookings[0].unitNumber, unit.unitNumber);
    assert.equal(histRes.json.bookings[0].categoryName, cat.name);
  });

  it("3. anonymize blocked with 409 while active booking exists; succeeds otherwise, keeps amounts, writes audit & deletes note", async () => {
    const unit = demoUnits[0];
    const cat = demoCategories[0];

    await insertBooking({
      code: "RN-AN01",
      unit,
      category: cat,
      guest: { name: "Anon Target", email: "anon@example.com", phone: "01733334444", country: "BD" },
      checkIn: "2025-11-01",
      checkOut: "2025-11-03",
      nights: 2,
      status: "completed",
      paymentStatus: "paid",
      total: 4800,
    });
    const activeDoc = await insertBooking({
      code: "RN-AN02",
      unit,
      category: cat,
      guest: { name: "Anon Target", email: "anon@example.com", phone: "01733334444", country: "BD" },
      checkIn: futureDate(4),
      checkOut: futureDate(6),
      nights: 2,
      status: "confirmed",
      paymentStatus: "paid",
      total: 5200,
    });

    await api(`/guests/${encodeURIComponent("anon@example.com")}/note`, {
      method: "PUT",
      cookie: adminCookie,
      body: { note: "Remove me on anonymize" },
    });

    // Blocked while confirmed booking exists
    const blockedRes = await api(`/guests/${encodeURIComponent("anon@example.com")}/anonymize`, {
      method: "POST",
      cookie: adminCookie,
    });
    assert.equal(blockedRes.status, 409);

    // Move second booking to cancelled -> now all bookings are final
    await bookingSchema.updateOne({ _id: activeDoc._id }, { $set: { status: "cancelled" } });

    const okRes = await api(`/guests/${encodeURIComponent("anon@example.com")}/anonymize`, {
      method: "POST",
      cookie: adminCookie,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.result.anonymizedCount, 2);

    const rows = await bookingSchema.find({ code: { $in: ["RN-AN01", "RN-AN02"] } }).lean();
    assert.equal(rows.length, 2);
    for (const r of rows) {
      assert.equal(r.guest.name, "Deleted guest");
      assert.equal(r.guest.email, null);
      assert.equal(r.guest.phone, null);
      assert.ok(r.pricing.total > 0);
      assert.ok(r.checkIn && r.checkOut);
    }

    const noteAfter = await guestNoteSchema.findOne({ key: "anon@example.com" }).lean();
    assert.equal(noteAfter, null);

    const audit = await auditLogSchema.findOne({ action: "guest_anonymized", targetKey: "anon@example.com" }).lean();
    assert.ok(audit);
    assert.equal(audit.count, 2);
    assert.equal(audit.actorEmail, "be5.admin@rentnest.test");
  });

  it("4. retention script anonymizeOldGuests: dry-run leaves data intact, --apply anonymizes old inactive guests only", async () => {
    const unit = demoUnits[0];
    const cat = demoCategories[0];
    const threeYearsAgo = new Date();
    threeYearsAgo.setUTCFullYear(threeYearsAgo.getUTCFullYear() - 3);

    await insertBooking({
      code: "RN-OLD1",
      unit,
      category: cat,
      guest: { name: "Very Old Guest", email: "old.guest@example.com", phone: "01755556666", country: "BD" },
      checkIn: "2022-05-01",
      checkOut: "2022-05-05",
      nights: 4,
      status: "completed",
      paymentStatus: "paid",
      total: 9000,
      createdAt: threeYearsAgo,
      completedAt: threeYearsAgo,
    });
    await insertBooking({
      code: "RN-NEW1",
      unit,
      category: cat,
      guest: { name: "Recent Guest", email: "recent.guest@example.com", phone: "01755557777", country: "BD" },
      checkIn: futureDate(1),
      checkOut: futureDate(3),
      nights: 2,
      status: "completed",
      paymentStatus: "paid",
      total: 5000,
      createdAt: new Date(),
      completedAt: new Date(),
    });

    const dry = await anonymizeOldGuests({ olderThanYears: 2, apply: false });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.candidateCount, 1);

    const oldStillNamed = await bookingSchema.findOne({ code: "RN-OLD1" }).lean();
    assert.equal(oldStillNamed.guest.name, "Very Old Guest");

    const applied = await anonymizeOldGuests({ olderThanYears: 2, apply: true });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.anonymizedGuests, 1);

    const oldAnon = await bookingSchema.findOne({ code: "RN-OLD1" }).lean();
    assert.equal(oldAnon.guest.name, "Deleted guest");
    assert.equal(oldAnon.guest.email, null);

    const recentIntact = await bookingSchema.findOne({ code: "RN-NEW1" }).lean();
    assert.equal(recentIntact.guest.name, "Recent Guest");
  });

  it("5. public privacy scan: public endpoints never leak guest name, email, or phone", async () => {
    const unit = demoUnits[0];
    const cat = demoCategories[0];
    const sentinel = {
      name: "Sentinel Secret Name",
      email: "sentinel.secret@privacy.test",
      phone: "01788990011",
    };

    const createRes = await api("/admin/bookings", {
      method: "POST",
      cookie: adminCookie,
      body: {
        unitId: String(unit._id),
        checkIn: futureDate(2),
        checkOut: futureDate(5),
        adults: 2,
        children: 0,
        markPaid: true,
        guest: { ...sentinel, country: "Bangladesh" },
      },
    });
    assert.equal(createRes.status, 201);
    const code = createRes.json.booking.code;

    const endpointsToScan = [
      api("/public/property"),
      api("/public/categories"),
      api(`/public/categories/${cat.slug}`),
      api(`/public/availability?checkIn=${futureDate(2)}&checkOut=${futureDate(5)}&guests=2`),
      api(`/public/units/${unit._id}/calendar`),
      api("/public/quote", {
        method: "POST",
        body: { unitId: String(demoUnits[1]._id), checkIn: futureDate(2), checkOut: futureDate(4), adults: 2 },
      }),
      // Unverified lookup/status/invoice must reject without leaking PII
      api("/public/bookings/lookup", {
        method: "POST",
        body: { code, email: "wrong@privacy.test" },
      }),
      api(`/public/bookings/${code}/status?token=invalid.token`),
      api(`/public/bookings/${code}/invoice?email=wrong@privacy.test`),
    ];

    const responses = await Promise.all(endpointsToScan);
    for (const res of responses) {
      assert.ok(!res.text.includes(sentinel.name), `Public response leaked guest name: ${res.text.slice(0, 200)}`);
      assert.ok(!res.text.includes(sentinel.email), `Public response leaked guest email: ${res.text.slice(0, 200)}`);
      assert.ok(!res.text.includes(sentinel.phone), `Public response leaked guest phone: ${res.text.slice(0, 200)}`);
    }
  });
});
