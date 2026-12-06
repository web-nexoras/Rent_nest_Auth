const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-be-r3-tests";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "500";
process.env.NOTIFY_EMAIL = "ops-alerts@example.com";
delete process.env.AUTO_COMPLETE_ENABLED;

const sentNotices = [];
const mailService = require("../helpers/email/mailService");
mailService.sendNoticeEmail = async (payload) => {
  sentNotices.push(payload);
  return true;
};

const { app } = require("../server");
const { seedTestPropertyAndUnits, resetTestBookingData } = require("./helpers/testFixtures");
const { calculateBookingPricing } = require("../helpers/booking/pricing");
const { addDays, getTodayInTimezone, getZonedDateTimeUtcMs } = require("../helpers/booking/dates");
const { getAccountStaySummary, computeStayDetails } = require("../helpers/booking/stayService");
const { runCheckOutReminders } = require("../helpers/booking/checkOutReminderService");
const { runAutoCompleteAndAlerts, isAutoCompleteEnabled } = require("../helpers/booking/bookingLifecycleCronService");
const bookingEmails = require("../helpers/email/bookingEmails");
const { invalidateCache } = require("../middlewares/redisCache");

const authSchema = require("../models/authSchema");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const bookingPaymentSchema = require("../models/bookingPaymentSchema");
const maintenanceSchema = require("../models/maintenanceSchema");

let mongoServer;
let server;
let baseUrl;
let adminCookie;
let userACookie;
let userA;
let userB;
let demoUnits = [];
let demoCategories = [];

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

describe("BE-R3 Stay Dashboard, Booking Maintenance, Checkout Email & Overdue Alerts", () => {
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
      maintenanceSchema.syncIndexes(),
      authSchema.syncIndexes(),
    ]);

    const seeded = await seedTestPropertyAndUnits();
    demoCategories = seeded.categories;
    demoUnits = await unitSchema.find({}).sort({ floorLevel: 1, unitNumber: 1 }).lean();

    const admin = await authSchema.create({
      name: "Admin R3",
      email: "admin-r3@example.com",
      phone: "01744000001",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    userA = await authSchema.create({
      name: "Guest Alpha",
      email: "alpha@example.com",
      phone: "01744000002",
      password: "password123",
      role: "tenant",
      approvalStatus: "approved",
      isVerified: true,
      isActive: true,
    });
    userB = await authSchema.create({
      name: "Guest Beta",
      email: "beta@example.com",
      phone: "01744000003",
      password: "password123",
      role: "tenant",
      approvalStatus: "approved",
      isVerified: true,
      isActive: true,
    });

    adminCookie = `accTkn=${jwt.sign({ _id: admin._id }, process.env.JWT_SEC, { expiresIn: "1h" })}`;
    userACookie = `accTkn=${jwt.sign({ _id: userA._id }, process.env.JWT_SEC, { expiresIn: "1h" })}`;

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
        resolve();
      });
    });
  });

  after(async () => {
    delete process.env.AUTO_COMPLETE_ENABLED;
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    sentNotices.length = 0;
    delete process.env.AUTO_COMPLETE_ENABLED;
    await propertySchema.updateOne(
      {},
      { $set: { paymentHoldMinutes: 30, timezone: "Asia/Dhaka", checkInTime: "14:00", checkOutTime: "11:00" } },
    );
    await maintenanceSchema.deleteMany({});
    await resetTestBookingData();
    await invalidateCache("*");
  });

  it("1. stayState transitions (upcoming -> in_stay -> checkout_due -> overdue -> completed) & features gate with controllable clock", async () => {
    const property = await propertySchema.findOne({}).lean();
    const cat = demoCategories[0];
    const checkInDate = futureDate(5);
    const checkOutDate = futureDate(7);

    const booking = await bookingSchema.create({
      property: property._id,
      user: userA._id,
      code: "RN-STATE-1",
      unit: demoUnits[0]._id,
      unitNumber: demoUnits[0].unitNumber,
      floor: demoUnits[0].floor,
      category: cat._id,
      categoryName: cat.name,
      guest: { name: userA.name, email: userA.email, phone: userA.phone },
      adults: 2,
      checkIn: checkInDate,
      checkOut: checkOutDate,
      nights: 2,
      rateType: "nightly",
      pricing: calculateBookingPricing({ category: cat, unit: demoUnits[0], property, nights: 2 }),
      status: "confirmed",
      paymentStatus: "paid",
    });

    const checkInMs = getZonedDateTimeUtcMs({ dateStr: checkInDate, timeStr: "14:00", timezone: "Asia/Dhaka" });
    const checkOutMs = getZonedDateTimeUtcMs({ dateStr: checkOutDate, timeStr: "11:00", timezone: "Asia/Dhaka" });

    // Before check-in -> upcoming, features=false
    const s1 = await getAccountStaySummary({ userId: userA._id, email: userA.email, now: new Date(checkInMs - 60000) });
    assert.equal(s1.upcoming.length, 1);
    assert.equal(s1.upcoming[0].stayState, "upcoming");
    assert.equal(s1.features.maintenance, false);
    assert.equal(s1.features.notices, false);
    assert.ok(s1.upcoming[0].checkIn.endsWith("Z"));

    // During stay -> in_stay, features=true
    const s2 = await getAccountStaySummary({ userId: userA._id, email: userA.email, now: new Date(checkInMs + 3600000) });
    assert.equal(s2.current.length, 1);
    assert.equal(s2.current[0].stayState, "in_stay");
    assert.equal(s2.features.maintenance, true);

    // Within 2h before checkout -> checkout_due, features=true
    const s3 = await getAccountStaySummary({ userId: userA._id, email: userA.email, now: new Date(checkOutMs - 30 * 60000) });
    assert.equal(s3.current[0].stayState, "checkout_due");
    assert.equal(s3.features.maintenance, true);

    // Past checkout -> overdue, features=false
    const s4 = await getAccountStaySummary({ userId: userA._id, email: userA.email, now: new Date(checkOutMs + 45 * 60000) });
    assert.equal(s4.current[0].stayState, "overdue");
    assert.equal(s4.current[0].overdue, true);
    assert.equal(s4.current[0].overdueMinutes, 45);
    assert.equal(s4.features.maintenance, false);

    // Completed -> completed in past group
    await bookingSchema.updateOne({ _id: booking._id }, { $set: { status: "completed" } });
    const completedDoc = await bookingSchema.findById(booking._id).lean();
    assert.equal(computeStayDetails({ booking: completedDoc, property, now: new Date(checkOutMs + 45 * 60000) }).stayState, "completed");
  });

  it("2. privacy & paymentHoldMinutes: GET /account/stay never leaks other guests and booking uses paymentHoldMinutes", async () => {
    const propRes = await api("/admin/property", {
      method: "PATCH",
      cookie: adminCookie,
      body: { paymentHoldMinutes: 45 },
    });
    assert.equal(propRes.status, 200);

    const pubProp = await api("/public/property");
    assert.equal(pubProp.json.property.paymentHoldMinutes, 45);

    const beforeCreate = Date.now();
    const bookRes = await api("/public/bookings", {
      method: "POST",
      cookie: userACookie,
      body: {
        unitId: String(demoUnits[1]._id),
        checkIn: futureDate(10),
        checkOut: futureDate(12),
        guests: 1,
        guest: { name: userA.name, email: userA.email, phone: userA.phone },
      },
    });
    assert.equal(bookRes.status, 201);
    const diffMins = (new Date(bookRes.json.booking.expiresAt).getTime() - beforeCreate) / 60000;
    assert.ok(diffMins >= 44 && diffMins <= 46, `Expected ~45m hold, got ${diffMins}`);

    // Create a booking for userB
    await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: String(demoUnits[2]._id),
        checkIn: futureDate(10),
        checkOut: futureDate(12),
        guests: 1,
        guest: { name: userB.name, email: userB.email, phone: userB.phone },
      },
    });

    const stayA = await api("/account/stay", { cookie: userACookie });
    assert.equal(stayA.status, 200);
    const serialized = JSON.stringify(stayA.json);
    assert.equal(serialized.includes(userB.email), false);
    assert.equal(serialized.includes(userB.name), false);
    assert.equal(stayA.json.upcoming.length, 1);
  });

  it("3. maintenance blocked without active stay and auto-attaches booking & unit when stay covers now", async () => {
    // Future booking only -> blocked (403)
    const property = await propertySchema.findOne({}).lean();
    const cat = demoCategories[0];
    await bookingSchema.create({
      property: property._id,
      user: userA._id,
      code: "RN-MNT-FUT",
      unit: demoUnits[3]._id,
      unitNumber: demoUnits[3].unitNumber,
      floor: demoUnits[3].floor,
      category: cat._id,
      categoryName: cat.name,
      guest: { name: userA.name, email: userA.email, phone: userA.phone },
      adults: 1,
      checkIn: futureDate(3),
      checkOut: futureDate(5),
      nights: 2,
      rateType: "nightly",
      pricing: calculateBookingPricing({ category: cat, unit: demoUnits[3], property, nights: 2 }),
      status: "confirmed",
      paymentStatus: "paid",
    });

    const blocked = await api("/maintenance/create", {
      method: "POST",
      cookie: userACookie,
      body: { category: "plumbing", description: "Need tap check" },
    });
    assert.equal(blocked.status, 403);

    // Active confirmed stay covering now (yesterday -> tomorrow) -> succeeds and auto-attaches booking & unit
    const stayBooking = await bookingSchema.create({
      property: property._id,
      user: userA._id,
      code: "RN-MNT-ACT",
      unit: demoUnits[4]._id,
      unitNumber: demoUnits[4].unitNumber,
      floor: demoUnits[4].floor,
      category: cat._id,
      categoryName: cat.name,
      guest: { name: userA.name, email: userA.email, phone: userA.phone },
      adults: 1,
      checkIn: futureDate(-1),
      checkOut: futureDate(2),
      nights: 3,
      rateType: "nightly",
      pricing: calculateBookingPricing({ category: cat, unit: demoUnits[4], property, nights: 3 }),
      status: "confirmed",
      paymentStatus: "paid",
    });

    const ok = await api("/maintenance/create", {
      method: "POST",
      cookie: userACookie,
      body: { category: "plumbing", description: "Leaking sink", unit: String(demoUnits[10]._id) },
    });
    assert.equal(ok.status, 201);
    assert.equal(String(ok.json.maintenanceRequest.unit), String(demoUnits[4]._id));
    assert.equal(String(ok.json.maintenanceRequest.booking), String(stayBooking._id));

    const adminList = await api("/maintenance/getall", { cookie: adminCookie });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.json.maintenanceRequests[0].bookingCode, "RN-MNT-ACT");
    assert.equal(adminList.json.maintenanceRequests[0].unitNumber, demoUnits[4].unitNumber);
    assert.equal(adminList.json.maintenanceRequests[0].guestName, userA.name);
  });

  it("4. checkout email sent once at checkout datetime, overdue alerts admin once, AUTO_COMPLETE_ENABLED defaults false, and attention returns overdue/refundDue/unpaidNearExpiry", async () => {
    assert.equal(isAutoCompleteEnabled(), false);

    const property = await propertySchema.findOne({}).lean();
    const cat = demoCategories[0];
    const checkIn = futureDate(1);
    const checkOut = futureDate(3);

    const confBooking = await bookingSchema.create({
      property: property._id,
      code: "RN-CHK-CONF",
      unit: demoUnits[6]._id,
      unitNumber: demoUnits[6].unitNumber,
      floor: demoUnits[6].floor,
      category: cat._id,
      categoryName: cat.name,
      guest: { name: "Checkout Guest", email: "chk-guest@example.com", phone: "01755000011" },
      adults: 2,
      checkIn,
      checkOut,
      nights: 2,
      rateType: "nightly",
      pricing: calculateBookingPricing({ category: cat, unit: demoUnits[6], property, nights: 2 }),
      status: "confirmed",
      paymentStatus: "paid",
    });

    const deadlineMs = getZonedDateTimeUtcMs({ dateStr: checkOut, timeStr: "11:00", timezone: "Asia/Dhaka" });

    // Before checkout -> no checkout email
    await runCheckOutReminders({ now: new Date(deadlineMs - 60000) });
    assert.equal(sentNotices.length, 0);

    // At checkout datetime -> sent once with "your check-out time is now"
    await runCheckOutReminders({ now: new Date(deadlineMs) });
    assert.equal(sentNotices.length, 1);
    assert.match(sentNotices[0].message, /your check-out time is now/i);

    // Second pass -> NOT sent again
    await runCheckOutReminders({ now: new Date(deadlineMs + 60000) });
    assert.equal(sentNotices.length, 1);
    const afterChk = await bookingSchema.findById(confBooking._id).lean();
    assert.ok(afterChk.alerts.checkoutEmailAt);

    // Overdue pass past grace (5h after checkout): admin emailed once, booking stays confirmed (auto-complete default FALSE)
    await runAutoCompleteAndAlerts({ now: new Date(deadlineMs + 5 * 60 * 60000) });
    const overdueEmails = sentNotices.filter((n) => n.email === "ops-alerts@example.com" && /Overstay|Overdue/i.test(n.title + n.subject));
    assert.equal(overdueEmails.length, 1);
    const afterOverdue = await bookingSchema.findById(confBooking._id).lean();
    assert.equal(afterOverdue.status, "confirmed");
    assert.ok(afterOverdue.alerts.overdueAt);

    // Second overdue pass -> still 1 admin overdue email
    await runAutoCompleteAndAlerts({ now: new Date(deadlineMs + 6 * 60 * 60000) });
    const overdueEmails2 = sentNotices.filter((n) => n.email === "ops-alerts@example.com" && /Overstay|Overdue/i.test(n.title + n.subject));
    assert.equal(overdueEmails2.length, 1);

    // Also test GET /bookings/attention with an unpaid near-expiry booking & past booking
    await bookingSchema.create({
      property: property._id,
      code: "RN-PAST-OVR",
      unit: demoUnits[7]._id,
      unitNumber: demoUnits[7].unitNumber,
      floor: demoUnits[7].floor,
      category: cat._id,
      categoryName: cat.name,
      guest: { name: "Past Overdue", email: "pastovr@example.com", phone: "01755000012" },
      adults: 1,
      checkIn: futureDate(-3),
      checkOut: futureDate(-1),
      nights: 2,
      rateType: "nightly",
      pricing: calculateBookingPricing({ category: cat, unit: demoUnits[7], property, nights: 2 }),
      status: "checked_in",
      paymentStatus: "paid",
    });

    await bookingSchema.create({
      property: property._id,
      code: "RN-NEAR-EXP",
      unit: demoUnits[8]._id,
      unitNumber: demoUnits[8].unitNumber,
      floor: demoUnits[8].floor,
      category: cat._id,
      categoryName: cat.name,
      guest: { name: "Near Expiry", email: "nearexp@example.com", phone: "01755000013" },
      adults: 1,
      checkIn: futureDate(10),
      checkOut: futureDate(12),
      nights: 2,
      rateType: "nightly",
      pricing: calculateBookingPricing({ category: cat, unit: demoUnits[8], property, nights: 2 }),
      status: "approved",
      paymentStatus: "unpaid",
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });

    const attRes = await api("/bookings/attention", { cookie: adminCookie });
    assert.equal(attRes.status, 200);
    assert.ok(attRes.json.overdue.some((b) => b.code === "RN-PAST-OVR" && b.overdue === true && b.overdueMinutes > 0));
    assert.ok(attRes.json.unpaidNearExpiry.some((b) => b.code === "RN-NEAR-EXP"));

    const adminBookingsRes = await api("/admin/bookings?status=checked_in", { cookie: adminCookie });
    assert.equal(adminBookingsRes.status, 200);
    const row = adminBookingsRes.json.bookings.find((b) => b.code === "RN-PAST-OVR");
    assert.equal(row.overdue, true);
    assert.ok(row.overdueMinutes > 0);
  });

  it("5. booking confirmation email contains all required stay, floor, guest, key-collection, and dashboard link details", async () => {
    const property = await propertySchema.findOne({}).lean();
    const unit = demoUnits[0];
    const cat = demoCategories[0];
    const booking = {
      code: "RN-CONF-EM",
      unitNumber: unit.unitNumber,
      floor: unit.floor,
      categoryName: cat.name,
      checkIn: "2026-12-20",
      checkOut: "2026-12-22",
      nights: 2,
      adults: 2,
      children: 1,
      guest: { name: "Email Guest", email: "email-guest@example.com", phone: "01755000099" },
      pricing: { total: 9500, currency: "BDT" },
    };

    await bookingEmails.sendBookingPaymentReceiptEmail({
      booking,
      unit,
      category: cat,
      payment: { amount: 9500, method: "SSLCommerz", tranId: "TXN-R3-1" },
      property,
    });

    assert.equal(sentNotices.length, 1);
    const notice = sentNotices[0];
    assert.equal(notice.details["Booking Code"], "RN-CONF-EM");
    assert.equal(notice.details.Unit, unit.unitNumber);
    assert.equal(notice.details.Floor, unit.floor);
    assert.equal(notice.details.Category, cat.name);
    assert.equal(notice.details["Check-In"], "2026-12-20 14:00");
    assert.equal(notice.details["Check-Out"], "2026-12-22 11:00");
    assert.equal(notice.details.Guests, "3");
    assert.match(notice.message, /Collect your keys from the manager at check-in/);
    assert.match(notice.actionUrl, /\/account\/bookings\/RN-CONF-EM/);
  });
});
