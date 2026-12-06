const { describe, it, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-be123-tests";
process.env.SSL_IS_LIVE = "false";
process.env.SSL_STORE_ID = "test_store";
process.env.SSL_STORE_PASSWORD = "test_password";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "500";
process.env.CONTACT_LIMIT_PER_HOUR = "500";
process.env.GUEST_LOOKUP_LIMIT_PER_15MIN = "500";
process.env.MAX_ACTIVE_HOLDS_PER_CONTACT = "5";
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;
delete process.env.BREVO_API_KEY;
delete process.env.RESEND_API_KEY;

const { app } = require("../server");
const { seedTestPropertyAndUnits, resetTestBookingData } = require("./helpers/testFixtures");
const { calculateBookingPricing, assertPricingMonotonic } = require("../helpers/booking/pricing");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");
const {
  isLongTermRentalEnabled,
  invalidateLongTermRentalCache,
} = require("../helpers/property/propertyService");
const { runAutoCompleteAndAlerts, getCheckOutDeadlineUtcMs } = require("../helpers/booking/bookingLifecycleCronService");
const { expireTenantLeases } = require("../helpers/tenants/expireTenantLeases");
const { sendMonthlyRentReminders } = require("../helpers/reminders/rentReminderService");
const { backfillBookingSnapshots } = require("../scripts/backfillBookingSnapshots");
const { fixCategoryPricing } = require("../scripts/fixCategoryPricing");
const bookingEmails = require("../helpers/email/bookingEmails");
const { invalidateCache } = require("../middlewares/redisCache");

const authSchema = require("../models/authSchema");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const paymentSchema = require("../models/paymentSchema");
const bookingPaymentSchema = require("../models/bookingPaymentSchema");
const rentReminderSchema = require("../models/rentReminderSchema");

let mongoServer;
let server;
let baseUrl;
let adminUser;
let tenantUser;
let adminCookie;
let tenantCookie;
let demoUnits = [];
let demoCategories = [];
let demoProperty;

const futureDate = (daysAhead) => addDays(getTodayInTimezone("Asia/Dhaka"), daysAhead);

const api = async (path, { method = "GET", body, cookie, headers = {} } = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    redirect: "manual",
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
    // non-json response
  }
  return { status: res.status, headers: res.headers, json, text };
};

describe("BE-1, BE-2, and BE-3 Integration Tests", () => {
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
      paymentSchema.syncIndexes(),
      rentReminderSchema.syncIndexes(),
      authSchema.syncIndexes(),
    ]);

    const seeded = await seedTestPropertyAndUnits();
    demoProperty = seeded.property;
    demoCategories = seeded.categories;
    demoUnits = await unitSchema.find({}).sort({ floorLevel: 1, unitNumber: 1 }).lean();

    adminUser = await authSchema.create({
      name: "BE Admin",
      email: "be.admin@rentnest.demo",
      phone: "01711000001",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    tenantUser = await authSchema.create({
      name: "BE Tenant",
      email: "be.tenant@rentnest.demo",
      phone: "01711000002",
      password: "password123",
      role: "tenant",
      approvalStatus: "approved",
      isVerified: true,
      isActive: true,
    });

    const adminToken = jwt.sign({ _id: adminUser._id, role: "admin" }, process.env.JWT_SEC, {
      expiresIn: "1d",
    });
    const tenantToken = jwt.sign({ _id: tenantUser._id, role: "tenant" }, process.env.JWT_SEC, {
      expiresIn: "1d",
    });
    adminCookie = `accTkn=${adminToken}`;
    tenantCookie = `accTkn=${tenantToken}`;

    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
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
    process.env.NOTIFY_EMAIL = "ops.admin@rentnest.demo";
    process.env.AUTO_COMPLETE_ENABLED = "true";
    process.env.AUTO_COMPLETE_GRACE_HOURS = "2";
    await propertySchema.updateOne(
      {},
      {
        $set: {
          approvalMode: "instant",
          paymentHoldMinutes: 30,
          pendingHoldHours: 24,
          approvedHoldHours: 12,
          minNights: 1,
          maxNights: 90,
          weeklyThresholdNights: 7,
          fortnightThresholdNights: 15,
          monthlyThresholdNights: 30,
          cleaningFee: 500,
          serviceChargePercent: 5,
          taxPercent: 5,
          "modules.longTermRental": true,
        },
      },
    );
    await categorySchema.updateMany({}, { $set: { minNights: null } });
    await unitSchema.updateMany(
      {},
      { $set: { assignedTenant: null, assignedMonth: null, status: "vacant", isBookable: true } },
    );
    await authSchema.updateMany(
      { role: "tenant" },
      { $set: { assignedUnit: null, leaseExpiresAt: null, approvalStatus: "approved", isActive: true } },
    );
    await paymentSchema.deleteMany({});
    await rentReminderSchema.deleteMany({});
    await resetTestBookingData();
    invalidateLongTermRentalCache();
    await invalidateCache("*");
  });

  afterEach(() => {
    mock.restoreAll();
  });

  // === BE-1 TESTS ===
  it("BE-1.1 Exact pricing tiers at 6, 7, 14, 15, 29, and 30 nights with fortnightDiscountPercent", async () => {
    const property = await propertySchema.findOne({}).lean();
    const corner = demoCategories.find((c) => c.slug === "corner-family-suite"); // 2500/night, 7% weekly, 10% fortnight, 65300 monthly

    const calc = (n) => calculateBookingPricing({ category: corner, unit: null, property, nights: n });

    const q6 = calc(6);
    assert.equal(q6.rateType, "nightly");
    assert.equal(q6.subtotal, 15000);
    assert.equal(q6.total, 15000 + 500 + Math.round(15500 * 0.05) * 2);

    const q7 = calc(7);
    assert.equal(q7.rateType, "weekly");
    assert.equal(q7.weeklyDiscountPercent, 7);
    assert.equal(q7.subtotal, 16275); // 17500 - 1225
    assert.equal(q7.total, 16275 + 500 + Math.round(16775 * 0.05) * 2);

    const q14 = calc(14);
    assert.equal(q14.rateType, "weekly");
    assert.equal(q14.subtotal, 32550); // 35000 - 2450
    assert.equal(q14.total, 32550 + 500 + Math.round(33050 * 0.05) * 2);

    const q15 = calc(15);
    assert.equal(q15.rateType, "fortnightly");
    assert.equal(q15.fortnightDiscountPercent, 10);
    assert.equal(q15.subtotal, 33750); // 37500 - 3750
    assert.equal(q15.total, 33750 + 500 + Math.round(34250 * 0.05) * 2);

    const q29 = calc(29);
    assert.equal(q29.rateType, "fortnightly");
    assert.equal(q29.subtotal, 65250); // 72500 - 7250
    assert.equal(q29.total, 65250 + 500 + Math.round(65750 * 0.05) * 2);

    const q30 = calc(30);
    assert.equal(q30.rateType, "monthly");
    assert.equal(q30.subtotal, corner.monthlyRate);
    assert.ok(q30.total >= q29.total);
  });

  it("BE-1.2 Monotonic guard accepts all seeded categories, rejects nightly 2500 + monthlyRate 28000, and property threshold order is validated", async () => {
    const property = await propertySchema.findOne({}).lean();
    for (const cat of demoCategories) {
      assert.doesNotThrow(() => assertPricingMonotonic(cat, property));
    }

    assert.throws(
      () =>
        assertPricingMonotonic(
          {
            name: "Broken Pricing",
            nightlyRate: 2500,
            weeklyDiscountPercent: 7,
            fortnightDiscountPercent: 10,
            monthlyRate: 28000,
          },
          property,
        ),
      (err) => err.statusCode === 400 && /28000|cost|less than/i.test(err.message),
    );

    const badCreate = await api("/admin/categories", {
      method: "POST",
      cookie: adminCookie,
      body: {
        name: "Broken Tier",
        slug: "broken-tier",
        tier: "comfort",
        sizeSqft: 1000,
        bedrooms: 2,
        maxGuests: 4,
        nightlyRate: 2500,
        weeklyDiscountPercent: 7,
        fortnightDiscountPercent: 10,
        monthlyRate: 28000,
      },
    });
    assert.equal(badCreate.status, 400);

    const badThresh = await api("/admin/property", {
      method: "PATCH",
      cookie: adminCookie,
      body: {
        weeklyThresholdNights: 15,
        fortnightThresholdNights: 10,
        monthlyThresholdNights: 30,
      },
    });
    assert.equal(badThresh.status, 400);
  });

  it("BE-1.3 fixCategoryPricing repairs broken monthlyRate in --apply mode without touching Unit.rentAmount", async () => {
    const targetCat = demoCategories.find((c) => c.slug === "corner-family-suite");
    const targetUnit = demoUnits.find((u) => String(u.category) === String(targetCat._id));
    const originalUnitRent = targetUnit.rentAmount;

    await categorySchema.updateOne({ _id: targetCat._id }, { $set: { monthlyRate: 28000 } });

    const dry = await fixCategoryPricing({ apply: false });
    assert.equal(dry.failingCount, 1);
    assert.equal(dry.updatedCount, 0);

    const applied = await fixCategoryPricing({ apply: true });
    assert.equal(applied.failingCount, 1);
    assert.equal(applied.updatedCount, 1);

    const fixedCat = await categorySchema.findById(targetCat._id).lean();
    assert.ok(fixedCat.monthlyRate > 28000);
    assert.doesNotThrow(() => assertPricingMonotonic(fixedCat, demoProperty));

    const unchangedUnit = await unitSchema.findById(targetUnit._id).lean();
    assert.equal(unchangedUnit.rentAmount, originalUnitRent);
  });

  it("BE-1.4 Snapshots are written on public booking, admin booking, and maintenance block, and backfillBookingSnapshots is idempotent", async () => {
    const unit1 = demoUnits[0];
    const unit2 = demoUnits[1];
    const unit3 = demoUnits[2];

    const pubRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit1._id,
        checkIn: futureDate(5),
        checkOut: futureDate(7),
        adults: 2,
        guest: { name: "Snap Guest", email: "snap@example.com", phone: "01711112222" },
      },
    });
    assert.equal(pubRes.status, 201);
    const pubBooking = await bookingSchema.findById(pubRes.json.booking._id).lean();
    assert.equal(pubBooking.unitNumber, unit1.unitNumber);
    assert.equal(pubBooking.floor, unit1.floor);
    assert.ok(pubBooking.categoryName);
    assert.ok(pubBooking.categorySlug);
    const pubNights = await unitNightSchema.find({ booking: pubBooking._id }).lean();
    assert.equal(pubNights.length, 2);
    for (const n of pubNights) assert.equal(n.unitNumber, unit1.unitNumber);

    const admRes = await api("/admin/bookings", {
      method: "POST",
      cookie: adminCookie,
      body: {
        unitId: unit2._id,
        checkIn: futureDate(5),
        checkOut: futureDate(7),
        adults: 2,
        guest: { name: "Admin Snap", email: "adm.snap@example.com", phone: "01711112223" },
      },
    });
    assert.equal(admRes.status, 201);
    const admBooking = await bookingSchema.findById(admRes.json.booking._id).lean();
    assert.equal(admBooking.unitNumber, unit2.unitNumber);
    const admNight = await unitNightSchema.findOne({ booking: admBooking._id }).lean();
    assert.equal(admNight.unitNumber, unit2.unitNumber);

    const blkRes = await api("/admin/blocks", {
      method: "POST",
      cookie: adminCookie,
      body: { unitId: unit3._id, checkIn: futureDate(5), checkOut: futureDate(7), reason: "AC service" },
    });
    assert.equal(blkRes.status, 201);
    const blkNight = await unitNightSchema.findOne({ unit: unit3._id, kind: "block" }).lean();
    assert.equal(blkNight.unitNumber, unit3.unitNumber);

    // Clear snapshots to test backfill dry-run + --apply + idempotency
    await bookingSchema.updateMany(
      { _id: { $in: [pubBooking._id, admBooking._id] } },
      { $set: { unitNumber: "", floor: "", categoryName: "", categorySlug: "" } },
    );
    await unitNightSchema.updateMany({}, { $set: { unitNumber: "" } });

    const dryBackfill = await backfillBookingSnapshots({ apply: false });
    assert.equal(dryBackfill.bookingsNeedingUpdate, 2);
    assert.equal(dryBackfill.unitNightsNeedingUpdate, 6);
    assert.equal(dryBackfill.bookingsUpdated, 0);

    const run1 = await backfillBookingSnapshots({ apply: true });
    assert.equal(run1.bookingsUpdated, 2);
    assert.equal(run1.unitNightsUpdated, 6);

    const run2 = await backfillBookingSnapshots({ apply: true });
    assert.equal(run2.bookingsNeedingUpdate, 0);
    assert.equal(run2.unitNightsNeedingUpdate, 0);
    assert.equal(run2.bookingsUpdated, 0);
    assert.equal(run2.unitNightsUpdated, 0);
  });

  it("BE-1.5 Category.minNights is exposed publicly and enforced in quote, booking creation, and availability", async () => {
    const cornerCat = demoCategories.find((c) => c.slug === "corner-family-suite");
    const cornerUnit = demoUnits.find((u) => String(u.category) === String(cornerCat._id));

    const patchCat = await api(`/admin/categories/${cornerCat._id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { minNights: 4 },
    });
    assert.equal(patchCat.status, 200);

    const pubCats = await api("/public/categories");
    assert.equal(pubCats.status, 200);
    const exposedCorner = pubCats.json.categories.find((c) => c._id === String(cornerCat._id));
    assert.equal(exposedCorner.minNights, 4);

    // 2-night quote & create must be rejected (400)
    const shortQuote = await api("/public/quote", {
      method: "POST",
      body: { unitId: cornerUnit._id, checkIn: futureDate(10), checkOut: futureDate(12), adults: 2 },
    });
    assert.equal(shortQuote.status, 400);

    const shortCreate = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: cornerUnit._id,
        checkIn: futureDate(10),
        checkOut: futureDate(12),
        adults: 2,
        guest: { name: "Short Guest", email: "short@example.com", phone: "01711113333" },
      },
    });
    assert.equal(shortCreate.status, 400);

    // 2-night availability marks Corner units unavailable with reason "min_stay" and includes minNights
    const avail = await api(
      `/public/availability?checkIn=${futureDate(10)}&checkOut=${futureDate(12)}&guests=2`,
    );
    assert.equal(avail.status, 200);
    const statusRow = avail.json.unitStatuses.find((u) => u.unitNumber === cornerUnit.unitNumber);
    assert.equal(statusRow.status, "unavailable");
    assert.equal(statusRow.reason, "min_stay");
    assert.equal(statusRow.minNights, 4);

    // 4-night booking succeeds
    const validCreate = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: cornerUnit._id,
        checkIn: futureDate(10),
        checkOut: futureDate(14),
        adults: 2,
        guest: { name: "Valid Min Guest", email: "min4@example.com", phone: "01711113334" },
      },
    });
    assert.equal(validCreate.status, 201);
  });

  // === BE-2 TESTS ===
  it("BE-2.1 Instant mode uses Property.paymentHoldMinutes while manual mode keeps pendingHoldHours", async () => {
    await api("/admin/property", {
      method: "PATCH",
      cookie: adminCookie,
      body: { approvalMode: "instant", paymentHoldMinutes: 45 },
    });

    const pubProp = await api("/public/property");
    assert.equal(pubProp.status, 200);
    assert.equal(pubProp.json.property.paymentHoldMinutes, 45);

    const bInstant = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[4]._id,
        checkIn: futureDate(20),
        checkOut: futureDate(22),
        adults: 1,
        guest: { name: "Hold Min Guest", email: "holdmin@example.com", phone: "01711114441" },
      },
    });
    assert.equal(bInstant.status, 201);
    const instantDiffMin =
      (new Date(bInstant.json.booking.expiresAt).getTime() -
        new Date(bInstant.json.booking.createdAt).getTime()) /
      60000;
    assert.ok(instantDiffMin >= 44.5 && instantDiffMin <= 45.5);

    await api("/admin/property", {
      method: "PATCH",
      cookie: adminCookie,
      body: { approvalMode: "manual", pendingHoldHours: 24, approvedHoldHours: 12 },
    });

    const bManual = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: demoUnits[5]._id,
        checkIn: futureDate(20),
        checkOut: futureDate(22),
        adults: 1,
        guest: { name: "Hold Hour Guest", email: "holdhr@example.com", phone: "01711114442" },
      },
    });
    assert.equal(bManual.status, 201);
    assert.equal(bManual.json.booking.status, "pending");
    const manualDiffHours =
      (new Date(bManual.json.booking.expiresAt).getTime() -
        new Date(bManual.json.booking.createdAt).getTime()) /
      3600000;
    assert.ok(manualDiffHours >= 23.9 && manualDiffHours <= 24.1);
  });

  it("BE-2.2 Controllable clock: overstay alerts sent once, auto-complete waits for grace and preserves UnitNights, confirmed bookings get no-show alert without status change", async () => {
    const overstayMock = mock.method(bookingEmails, "sendBookingOverstayAlertEmail", async () => true);
    const noShowMock = mock.method(bookingEmails, "sendBookingNoShowAlertEmail", async () => true);

    const property = await propertySchema.findOne({}).lean();
    const cat = demoCategories[0];
    const checkInDate = futureDate(30);
    const checkOutDate = futureDate(32);

    const bCheckedIn = await bookingSchema.create({
      property: property._id,
      code: "RN-OVR1",
      unit: demoUnits[6]._id,
      category: cat._id,
      unitNumber: demoUnits[6].unitNumber,
      floor: demoUnits[6].floor,
      categoryName: cat.name,
      categorySlug: cat.slug,
      guest: { name: "Overstay Guest", email: "over@example.com", phone: "01711115551" },
      adults: 1,
      checkIn: checkInDate,
      checkOut: checkOutDate,
      nights: 2,
      rateType: "nightly",
      pricing: calculateBookingPricing({ category: cat, unit: demoUnits[6], property, nights: 2 }),
      status: "checked_in",
      paymentStatus: "paid",
    });

    await unitNightSchema.insertMany([
      {
        property: property._id,
        unit: demoUnits[6]._id,
        unitNumber: demoUnits[6].unitNumber,
        date: checkInDate,
        booking: bCheckedIn._id,
        kind: "booking",
      },
      {
        property: property._id,
        unit: demoUnits[6]._id,
        unitNumber: demoUnits[6].unitNumber,
        date: futureDate(31),
        booking: bCheckedIn._id,
        kind: "booking",
      },
    ]);

    const bConfirmedNoShow = await bookingSchema.create({
      property: property._id,
      code: "RN-NOSH1",
      unit: demoUnits[7]._id,
      category: cat._id,
      unitNumber: demoUnits[7].unitNumber,
      floor: demoUnits[7].floor,
      categoryName: cat.name,
      categorySlug: cat.slug,
      guest: { name: "NoShow Guest", email: "noshow@example.com", phone: "01711115552" },
      adults: 1,
      checkIn: checkInDate,
      checkOut: checkOutDate,
      nights: 2,
      rateType: "nightly",
      pricing: calculateBookingPricing({ category: cat, unit: demoUnits[7], property, nights: 2 }),
      status: "confirmed",
      paymentStatus: "paid",
    });

    const deadlineMs = getCheckOutDeadlineUtcMs({
      checkOut: checkOutDate,
      checkOutTime: property.checkOutTime,
      timezone: property.timezone,
    });

    // t0 = 5 mins BEFORE checkout -> nothing triggers
    await runAutoCompleteAndAlerts({ now: new Date(deadlineMs - 5 * 60000) });
    assert.equal(overstayMock.mock.callCount(), 0);
    assert.equal(noShowMock.mock.callCount(), 0);

    // t1 = 30 mins AFTER checkout (inside 2h grace) -> overstay alert sent once, NOT auto-completed, NOT no-show yet
    await runAutoCompleteAndAlerts({ now: new Date(deadlineMs + 30 * 60000) });
    assert.equal(overstayMock.mock.callCount(), 1);
    assert.equal(noShowMock.mock.callCount(), 0);
    let refreshedCheckedIn = await bookingSchema.findById(bCheckedIn._id).lean();
    assert.equal(refreshedCheckedIn.status, "checked_in");
    assert.ok(refreshedCheckedIn.alerts.overstayAt);

    // t2 = 15 mins later (still inside grace) -> overstay alert NOT sent again
    await runAutoCompleteAndAlerts({ now: new Date(deadlineMs + 45 * 60000) });
    assert.equal(overstayMock.mock.callCount(), 1);

    // t3 = 2h + 5m after checkout (past grace) with AUTO_COMPLETE_ENABLED=false -> still stays checked_in, no-show alerted once
    process.env.AUTO_COMPLETE_ENABLED = "false";
    await runAutoCompleteAndAlerts({ now: new Date(deadlineMs + 125 * 60000) });
    refreshedCheckedIn = await bookingSchema.findById(bCheckedIn._id).lean();
    assert.equal(refreshedCheckedIn.status, "checked_in");
    assert.equal(noShowMock.mock.callCount(), 1);

    // Re-enable AUTO_COMPLETE_ENABLED -> checked_in becomes completed, UnitNight rows preserved, confirmed stays confirmed & noShow alerted still once
    process.env.AUTO_COMPLETE_ENABLED = "true";
    await runAutoCompleteAndAlerts({ now: new Date(deadlineMs + 130 * 60000) });
    assert.equal(overstayMock.mock.callCount(), 1);
    assert.equal(noShowMock.mock.callCount(), 1);

    refreshedCheckedIn = await bookingSchema.findById(bCheckedIn._id).lean();
    assert.equal(refreshedCheckedIn.status, "completed");
    assert.equal(refreshedCheckedIn.statusHistory.at(-1).actor, "system");
    const preservedNights = await unitNightSchema.countDocuments({ booking: bCheckedIn._id });
    assert.equal(preservedNights, 2);

    const refreshedConfirmed = await bookingSchema.findById(bConfirmedNoShow._id).lean();
    assert.equal(refreshedConfirmed.status, "confirmed");
    assert.ok(refreshedConfirmed.alerts.noShowAt);
  });

  it("BE-2.3 GET /admin/bookings/attention requires admin and returns overstay, noShow, and refundDue", async () => {
    const unauth = await api("/admin/bookings/attention");
    assert.equal(unauth.status, 401);
    const nonAdmin = await api("/admin/bookings/attention", { cookie: tenantCookie });
    assert.equal(nonAdmin.status, 403);

    const property = await propertySchema.findOne({}).lean();
    const cat = demoCategories[0];
    const now = new Date();
    const pastCheckOut = addDays(getTodayInTimezone(property.timezone, now), -1);
    const pastCheckIn = addDays(pastCheckOut, -2);

    await bookingSchema.create([
      {
        property: property._id,
        code: "RN-ATT-OVR",
        unit: demoUnits[8]._id,
        category: cat._id,
        guest: { name: "Att Ovr", email: "ao@example.com", phone: "01711116661" },
        adults: 1,
        checkIn: pastCheckIn,
        checkOut: pastCheckOut,
        nights: 2,
        rateType: "nightly",
        pricing: calculateBookingPricing({ category: cat, unit: demoUnits[8], property, nights: 2 }),
        status: "checked_in",
        paymentStatus: "paid",
      },
      {
        property: property._id,
        code: "RN-ATT-NS",
        unit: demoUnits[9]._id,
        category: cat._id,
        guest: { name: "Att NS", email: "ans@example.com", phone: "01711116662" },
        adults: 1,
        checkIn: pastCheckIn,
        checkOut: pastCheckOut,
        nights: 2,
        rateType: "nightly",
        pricing: calculateBookingPricing({ category: cat, unit: demoUnits[9], property, nights: 2 }),
        status: "confirmed",
        paymentStatus: "paid",
      },
      {
        property: property._id,
        code: "RN-ATT-REF",
        unit: demoUnits[10]._id,
        category: cat._id,
        guest: { name: "Att Ref", email: "ar@example.com", phone: "01711116663" },
        adults: 1,
        checkIn: futureDate(40),
        checkOut: futureDate(42),
        nights: 2,
        rateType: "nightly",
        pricing: calculateBookingPricing({ category: cat, unit: demoUnits[10], property, nights: 2 }),
        status: "cancelled",
        paymentStatus: "refund_due",
      },
    ]);

    const res = await api("/admin/bookings/attention", { cookie: adminCookie });
    assert.equal(res.status, 200);
    assert.equal(res.json.counts.overstay, 1);
    assert.equal(res.json.counts.noShow, 1);
    assert.equal(res.json.counts.refundDue, 1);
    assert.equal(res.json.overstay[0].code, "RN-ATT-OVR");
    assert.equal(res.json.noShow[0].code, "RN-ATT-NS");
    assert.equal(res.json.refundDue[0].code, "RN-ATT-REF");
  });

  // === BE-3 TESTS ===
  it("BE-3 Property.modules.longTermRental defaults true, toggles off cleanly, blocks writes with 403, keeps reads/callbacks/guest booking working, and skips crons", async () => {
    // Default true and exposed in /public/property
    const propBefore = await api("/public/property");
    assert.equal(propBefore.status, 200);
    assert.equal(propBefore.json.property.modules.longTermRental, true);
    assert.equal(await isLongTermRentalEnabled(), true);

    // Assign a unit and create a pending rent payment BEFORE disabling module
    const leaseUnit = demoUnits[11];
    const assignBefore = await api(`/unit/assign-tenant/${leaseUnit._id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { tenantId: tenantUser._id },
    });
    assert.equal(assignBefore.status, 200);

    const month = getTodayInTimezone("Asia/Dhaka").slice(0, 7);
    const inFlightPay = await paymentSchema.create({
      tenant: tenantUser._id,
      unit: leaseUnit._id,
      amount: leaseUnit.rentAmount,
      month,
      transactionId: "RN-INFLIGHT-001",
      paymentMethod: "SSLCommerz",
      status: "pending",
    });

    // Reject non-boolean modules.longTermRental
    const invalidModule = await api("/admin/property", {
      method: "PATCH",
      cookie: adminCookie,
      body: { modules: { longTermRental: "no" } },
    });
    assert.equal(invalidModule.status, 400);

    // Disable longTermRental via admin endpoint -> cache immediately reflects false
    const disableRes = await api("/admin/property", {
      method: "PATCH",
      cookie: adminCookie,
      body: { modules: { longTermRental: false } },
    });
    assert.equal(disableRes.status, 200);
    assert.equal(await isLongTermRentalEnabled(), false);

    const propAfter = await api("/public/property");
    assert.equal(propAfter.status, 200);
    assert.equal(propAfter.json.property.modules.longTermRental, false);

    // 403 on write operations
    const assignOff = await api(`/unit/assign-tenant/${demoUnits[12]._id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { tenantId: tenantUser._id },
    });
    assert.equal(assignOff.status, 403);
    assert.equal(assignOff.json.message, "Long-term rental module is disabled");

    const unassignOff = await api(`/unit/unassign-tenant/${leaseUnit._id}`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(unassignOff.status, 403);
    assert.equal(unassignOff.json.message, "Long-term rental module is disabled");

    const createLeaseOff = await api("/admin/tenants/create", {
      method: "POST",
      cookie: adminCookie,
      body: {
        name: "Disabled Tenant",
        email: "disabled.lease@example.com",
        phone: "01711117777",
        password: "password123",
      },
    });
    assert.equal(createLeaseOff.status, 403);
    assert.equal(createLeaseOff.json.message, "Long-term rental module is disabled");

    const editLeaseOff = await api(`/admin/tenants/${tenantUser._id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { name: "Updated Name" },
    });
    assert.equal(editLeaseOff.status, 403);

    const submitPayOff = await api("/payment/submit", {
      method: "POST",
      cookie: tenantCookie,
      body: { month, paymentMethod: "bKash", transactionId: "TXN999" },
    });
    assert.equal(submitPayOff.status, 403);
    assert.equal(submitPayOff.json.message, "Long-term rental module is disabled");

    const sslInitOff = await api("/payment/ssl/init", {
      method: "POST",
      cookie: tenantCookie,
      body: { month },
    });
    assert.equal(sslInitOff.status, 403);
    assert.equal(sslInitOff.json.message, "Long-term rental module is disabled");

    // Admin read endpoints stay readable
    const readTenants = await api("/admin/tenants", { cookie: adminCookie });
    assert.equal(readTenants.status, 200);
    const readPayments = await api("/payment/all-payments", { cookie: adminCookie });
    assert.equal(readPayments.status, 200);
    const readReport = await api("/payment/monthly-report", { cookie: adminCookie });
    assert.equal(readReport.status, 200);

    // Crons skip their work
    const leaseCron = await expireTenantLeases();
    assert.equal(leaseCron.skipped, true);
    const reminderCron = await sendMonthlyRentReminders({ forceManual: true, month });
    assert.equal(reminderCron.skipped, true);

    // In-flight rent callback/IPN still settles cleanly
    const origFetch = global.fetch;
    try {
      global.fetch = async (url, opts) => {
        if (String(url).includes("validationserverAPI.php")) {
          return new Response(
            JSON.stringify({
              status: "VALID",
              tran_id: inFlightPay.transactionId,
              amount: String(inFlightPay.amount),
              currency: "BDT",
              val_id: "VAL-INFLIGHT-1",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return origFetch(url, opts);
      };

      const ipnRes = await api("/payments/ssl/ipn", {
        method: "POST",
        body: {
          status: "VALID",
          tran_id: inFlightPay.transactionId,
          val_id: "VAL-INFLIGHT-1",
          amount: inFlightPay.amount,
          currency: "BDT",
        },
      });
      assert.equal(ipnRes.status, 200);
      assert.equal(ipnRes.json.status, "verified");
    } finally {
      global.fetch = origFetch;
    }

    // Guest booking + GET /public/my-bookings + signup/signin keep working
    const guestBook = await api("/public/bookings", {
      method: "POST",
      cookie: tenantCookie,
      body: {
        unitId: demoUnits[14]._id,
        checkIn: futureDate(50),
        checkOut: futureDate(52),
        adults: 1,
        guest: { name: "BE Tenant", email: "be.tenant@rentnest.demo", phone: "01711000002" },
      },
    });
    assert.equal(guestBook.status, 201);

    const myBookings = await api("/public/my-bookings", { cookie: tenantCookie });
    assert.equal(myBookings.status, 200);
    assert.ok(myBookings.json.bookings.length >= 1);

    const signinOk = await api("/auth/signin", {
      method: "POST",
      body: { email: "be.tenant@rentnest.demo", password: "password123" },
    });
    assert.equal(signinOk.status, 200);
  });
});
