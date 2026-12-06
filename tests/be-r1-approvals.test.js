const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-be-r1-tests";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "500";
process.env.AUTH_RATE_LIMIT_PER_MIN = "500";
process.env.MAX_ACTIVE_HOLDS_PER_CONTACT = "5";

let capturedOtp = null;
const mailService = require("../helpers/email/mailService");
mailService.mailSender = async (opts) => {
  if (opts?.otp) capturedOtp = opts.otp;
  return true;
};

const { app } = require("../server");
const { seedTestPropertyAndUnits, resetTestBookingData } = require("./helpers/testFixtures");
const { approveAllVerifiedUsers } = require("../scripts/approveAllVerifiedUsers");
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
let demoUnits = [];

const futureDate = (daysAhead) => addDays(getTodayInTimezone("Asia/Dhaka"), daysAhead);

const api = async (path, { method = "GET", body, cookie } = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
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
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return { status: res.status, json, setCookies };
};

describe("BE-R1 No Approvals Anywhere", () => {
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
    capturedOtp = null;
    await propertySchema.updateOne({}, { $set: { approvalMode: "manual", paymentHoldMinutes: 30 } });
    await resetTestBookingData();
    await authSchema.deleteMany({ email: { $ne: "stay-owner@test.local" } });
    await invalidateCache("*");
  });

  it("1. signup + verify OTP activates account immediately (approvalStatus=approved) and allows my-bookings + booking creation with no admin action", async () => {
    const signupRes = await api("/auth/signup", {
      method: "POST",
      body: {
        name: "R1 New Guest",
        email: "r1guest@example.com",
        phone: "01755551111",
        password: "password123",
      },
    });
    assert.equal(signupRes.status, 201);
    assert.ok(capturedOtp, "OTP should be captured during signup");

    const verifyRes = await api("/auth/verify-otp", {
      method: "POST",
      body: { email: "r1guest@example.com", otp: capturedOtp },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.json.user.approvalStatus, "approved");

    const accCookieHeader = verifyRes.setCookies.find((c) => c.startsWith("accTkn="));
    assert.ok(accCookieHeader, "verify-otp must set accTkn cookie");
    const userCookie = accCookieHeader.split(";")[0];

    const myBookings = await api("/public/my-bookings", { cookie: userCookie });
    assert.equal(myBookings.status, 200);
    assert.equal(myBookings.json.success, true);

    const createBooking = await api("/public/bookings", {
      method: "POST",
      cookie: userCookie,
      body: {
        unitId: String(demoUnits[0]._id),
        checkIn: futureDate(10),
        checkOut: futureDate(12),
        guests: 1,
        guest: { name: "R1 New Guest", email: "r1guest@example.com", phone: "01755551111" },
      },
    });
    assert.equal(createBooking.status, 201);
    assert.equal(createBooking.json.booking.status, "approved");
    assert.ok(createBooking.json.booking.expiresAt, "instant booking hold must set expiresAt even when DB approvalMode=manual");
  });

  it("2. approve endpoint returns 409 on non-pending bookings", async () => {
    const admin = await authSchema.create({
      name: "Admin One",
      email: "admin-r1@example.com",
      phone: "01711000001",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    const jwt = require("jsonwebtoken");
    const adminCookie = `accTkn=${jwt.sign({ _id: admin._id }, process.env.JWT_SEC, { expiresIn: "1h" })}`;

    const created = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: String(demoUnits[1]._id),
        checkIn: futureDate(20),
        checkOut: futureDate(22),
        guests: 1,
        guest: { name: "Instant Guest", email: "instant@example.com", phone: "01755552222" },
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.booking.status, "approved");

    const approveRes = await api(`/admin/bookings/${created.json.booking._id}/approve`, {
      method: "PATCH",
      cookie: adminCookie,
    });
    assert.equal(approveRes.status, 409);
  });

  it("3. approveAllVerifiedUsers dry-run and --apply migrate only verified non-rejected users", async () => {
    await authSchema.create([
      {
        name: "Pending Verified",
        email: "pv@example.com",
        phone: "01711000010",
        password: "password123",
        isVerified: true,
        approvalStatus: "pending",
      },
      {
        name: "Rejected Verified",
        email: "rv@example.com",
        phone: "01711000011",
        password: "password123",
        isVerified: true,
        approvalStatus: "rejected",
      },
      {
        name: "Pending Unverified",
        email: "pu@example.com",
        phone: "01711000012",
        password: "password123",
        isVerified: false,
        approvalStatus: "pending",
      },
    ]);

    const dry = await approveAllVerifiedUsers({ apply: false });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.toApproveCount, 1);
    assert.equal(dry.approvedCount, 0);

    const stillPending = await authSchema.findOne({ email: "pv@example.com" }).lean();
    assert.equal(stillPending.approvalStatus, "pending");

    const applied = await approveAllVerifiedUsers({ apply: true });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.approvedCount, 1);

    const pvAfter = await authSchema.findOne({ email: "pv@example.com" }).lean();
    const rvAfter = await authSchema.findOne({ email: "rv@example.com" }).lean();
    const puAfter = await authSchema.findOne({ email: "pu@example.com" }).lean();
    assert.equal(pvAfter.approvalStatus, "approved");
    assert.equal(rvAfter.approvalStatus, "rejected");
    assert.equal(puAfter.approvalStatus, "pending");
  });

  it("4. deactivated user (isActive=false) is blocked with 403", async () => {
    const jwt = require("jsonwebtoken");
    const disabled = await authSchema.create({
      name: "Disabled User",
      email: "disabled@example.com",
      phone: "01711000099",
      password: "password123",
      role: "tenant",
      approvalStatus: "approved",
      isVerified: true,
      isActive: false,
    });
    const cookie = `accTkn=${jwt.sign({ _id: disabled._id }, process.env.JWT_SEC, { expiresIn: "1h" })}`;

    const profileRes = await api("/auth/get-profile", { cookie });
    assert.equal(profileRes.status, 403);
    const myBookingsRes = await api("/public/my-bookings", { cookie });
    assert.equal(myBookingsRes.status, 403);
  });
});
