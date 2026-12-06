const { describe, it, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const nodemailer = require("nodemailer");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-be-p-tests";
process.env.SSL_IS_LIVE = "false";
process.env.SSL_STORE_ID = "test_store";
process.env.SSL_STORE_PASSWORD = "test_password";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;
delete process.env.BREVO_API_KEY;
delete process.env.RESEND_API_KEY;

const { app, startServer } = require("../server");
const { setupProperty } = require("../scripts/setupProperty");
const { listFakeData } = require("../scripts/listFakeData");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");
const { invalidatePropertyCache } = require("../helpers/property/propertyService");
const { emailTemp, emailText } = require("../helpers/email/emailTemp");
const { sendNoticeEmail } = require("../helpers/email/mailService");
const { invalidateCache } = require("../middlewares/redisCache");

const authSchema = require("../models/authSchema");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const bookingPaymentSchema = require("../models/bookingPaymentSchema");

let mongoServer;
let httpServer;
let baseUrl;
let adminCookie;
let tmpDir;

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

describe("BE-P Production Readiness Verification", () => {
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

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rentnest-bep-"));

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
    if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await Promise.all([
      propertySchema.deleteMany({}),
      categorySchema.deleteMany({}),
      unitSchema.deleteMany({}),
      bookingSchema.deleteMany({}),
      unitNightSchema.deleteMany({}),
      bookingPaymentSchema.deleteMany({}),
      authSchema.deleteMany({}),
    ]);

    const admin = await authSchema.create({
      name: "Prod Admin",
      email: "owner@sunrise-estates.org",
      phone: "01811000001",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    const token = jwt.sign({ _id: admin._id, role: "admin" }, process.env.JWT_SEC, { expiresIn: "1d" });
    adminCookie = `accTkn=${token}`;

    invalidatePropertyCache();
    await invalidateCache("*");
    delete process.env.BREVO_API_KEY;
    delete process.env.RESEND_API_KEY;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
  });

  afterEach(() => {
    mock.restoreAll();
    delete process.env.ENABLE_TEST_EMAIL;
    delete process.env.MAIL_PROVIDER_ORDER;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.BREVO_API_KEY;
    delete process.env.RESEND_API_KEY;
  });

  it("1. Server boot creates NO Property, Category, Unit, or User documents automatically", async () => {
    await authSchema.deleteMany({});
    // Disconnect and start from an empty in-memory DB via startServer() + dbConfig()
    await mongoose.disconnect();
    const prevDbUrl = process.env.DB_URL;
    process.env.DB_URL = mongoServer.getUri();

    const fakeServerHandle = { close() {} };
    const listenMock = mock.method(app, "listen", (_port, cb) => {
      if (typeof cb === "function") cb();
      return fakeServerHandle;
    });

    const createdTimers = [];
    const origSetInterval = global.setInterval;
    global.setInterval = (...args) => {
      const id = origSetInterval(...args);
      createdTimers.push(id);
      return id;
    };

    try {
      await startServer();
      assert.equal(listenMock.mock.callCount(), 1);
      assert.equal(mongoose.connection.readyState, 1);
      assert.equal(await propertySchema.countDocuments({}), 0);
      assert.equal(await categorySchema.countDocuments({}), 0);
      assert.equal(await unitSchema.countDocuments({}), 0);
      assert.equal(await authSchema.countDocuments({}), 0);
    } finally {
      if (prevDbUrl === undefined) delete process.env.DB_URL;
      else process.env.DB_URL = prevDbUrl;
      global.setInterval = origSetInterval;
      for (const t of createdTimers) clearInterval(t);
      const cron = require("node-cron");
      if (typeof cron.getTasks === "function") {
        for (const task of cron.getTasks().values()) {
          task.stop();
        }
      }
    }
  });

  it("2. setupProperty dry-run, apply, idempotency, pricing validation, and protected unit guard", async () => {
    const setupFile = path.join(tmpDir, "owner-setup.json");
    const setupPayload = {
      property: {
        name: "Sunrise Tower",
        slug: "sunrise-tower",
        currency: "BDT",
        timezone: "Asia/Dhaka",
        approvalMode: "instant",
        payments: {
          onlineEnabled: false,
          offlineInstructions: "Pay via bank transfer to Account #98765.",
        },
        contact: {
          email: "hello@sunrise-tower.com",
          phone: "+8801900000111",
          whatsapp: "+8801900000222",
          address: "42 Park Avenue",
          city: "Chattogram",
          country: "Bangladesh",
        },
      },
      categories: [
        {
          name: "Deluxe Studio",
          slug: "deluxe-studio",
          tier: "comfort",
          sizeSqft: 750,
          bedrooms: 1,
          bathrooms: 1,
          maxGuests: 2,
          nightlyRate: 3000,
          weeklyDiscountPercent: 5,
          fortnightDiscountPercent: 8,
          monthlyRate: 81000,
        },
      ],
      units: [
        {
          unitNumber: "S-101",
          floor: "Floor 1",
          floorLevel: 1,
          category: "deluxe-studio",
          view: "Harbor View",
          nightlyPremium: 0,
        },
        {
          unitNumber: "S-102",
          floor: "Floor 1",
          floorLevel: 1,
          category: "deluxe-studio",
          view: "City View",
          nightlyPremium: 200,
        },
      ],
    };
    fs.writeFileSync(setupFile, JSON.stringify(setupPayload, null, 2));

    // Dry-run: zero DB writes
    const dryRes = await setupProperty({ filePath: setupFile, apply: false });
    assert.equal(dryRes.apply, false);
    assert.equal(dryRes.categories.created, 1);
    assert.equal(dryRes.units.created, 2);
    assert.equal(await propertySchema.countDocuments({}), 0);
    assert.equal(await categorySchema.countDocuments({}), 0);
    assert.equal(await unitSchema.countDocuments({}), 0);

    // Apply: creates property, categories, units
    const applyRes1 = await setupProperty({ filePath: setupFile, apply: true });
    assert.equal(applyRes1.apply, true);
    assert.equal(applyRes1.property.action, "create");
    assert.equal(applyRes1.categories.created, 1);
    assert.equal(applyRes1.units.created, 2);
    assert.equal(await propertySchema.countDocuments({}), 1);
    assert.equal(await categorySchema.countDocuments({}), 1);
    assert.equal(await unitSchema.countDocuments({}), 2);

    // Idempotent second apply
    const applyRes2 = await setupProperty({ filePath: setupFile, apply: true });
    assert.equal(applyRes2.property.action, "update");
    assert.equal(applyRes2.categories.created, 0);
    assert.equal(applyRes2.categories.updated, 1);
    assert.equal(applyRes2.units.created, 0);
    assert.equal(applyRes2.units.updated, 2);
    assert.equal(await unitSchema.countDocuments({}), 2);

    // Protect unit with existing booking unless --force is passed
    const s101 = await unitSchema.findOne({ unitNumber: "S-101" });
    const propDoc = await propertySchema.findOne({});
    const catDoc = await categorySchema.findOne({});
    await bookingSchema.create({
      property: propDoc._id,
      code: "RN-PROT01",
      unit: s101._id,
      unitNumber: s101.unitNumber,
      category: catDoc._id,
      categoryName: catDoc.name,
      guest: { name: "Protected Guest", email: "protected@sunrise-tower.com", phone: "01911223344" },
      adults: 1,
      checkIn: futureDate(5),
      checkOut: futureDate(7),
      nights: 2,
      rateType: "nightly",
      pricing: {
        baseNightlyRate: 1000,
        effectiveNightlyRate: 1000,
        rateType: "nightly",
        baseSubtotal: 2000,
        subtotal: 2000,
        nights: 2,
        total: 2000,
      },
      status: "confirmed",
    });

    setupPayload.units[0].nightlyPremium = 500;
    setupPayload.units[1].nightlyPremium = 350;
    fs.writeFileSync(setupFile, JSON.stringify(setupPayload, null, 2));

    const protectedRun = await setupProperty({ filePath: setupFile, apply: true, force: false });
    assert.equal(protectedRun.units.updated, 1);
    assert.equal(protectedRun.units.skippedProtected.length, 1);
    assert.equal(protectedRun.units.skippedProtected[0].unitNumber, "S-101");
    assert.equal((await unitSchema.findOne({ unitNumber: "S-101" }).lean()).nightlyPremium, 0);
    assert.equal((await unitSchema.findOne({ unitNumber: "S-102" }).lean()).nightlyPremium, 350);

    const forceRun = await setupProperty({ filePath: setupFile, apply: true, force: true });
    assert.equal(forceRun.units.updated, 2);
    assert.equal((await unitSchema.findOne({ unitNumber: "S-101" }).lean()).nightlyPremium, 500);

    // Reject invalid / non-monotonic setup without touching DB
    const badFile = path.join(tmpDir, "bad-setup.json");
    const badPayload = JSON.parse(JSON.stringify(setupPayload));
    badPayload.categories[0].monthlyRate = 10000; // violates monotonic guard
    fs.writeFileSync(badFile, JSON.stringify(badPayload));
    await assert.rejects(() => setupProperty({ filePath: badFile, apply: true }), /Non-monotonic pricing/);
  });

  it("3. Email templates read DB property contact (omitting empties) with zero Dhaka/Banani literals", async () => {
    await propertySchema.create({
      name: "Harbor Suites",
      slug: "harbor-suites",
      contact: {
        email: "support@harborsuites.com",
        phone: "01955551111",
        whatsapp: "",
        address: "88 Ocean Drive",
        city: "Khulna",
        country: "Bangladesh",
      },
    });
    invalidatePropertyCache();

    process.env.ENABLE_TEST_EMAIL = "true";
    process.env.MAIL_PROVIDER_ORDER = "smtp";
    delete process.env.BREVO_API_KEY;
    delete process.env.RESEND_API_KEY;
    process.env.SMTP_USER = "mailer@harborsuites.com";
    process.env.SMTP_PASS = "secret";

    const sentMails = [];
    mock.method(nodemailer, "createTransport", () => ({
      sendMail: async (opts) => {
        sentMails.push(opts);
        return { messageId: "ok-1" };
      },
    }));

    const ok = await sendNoticeEmail({
      email: "guest@realdomain.org",
      subject: "Contact Check",
      title: "Welcome",
      message: "Hello from Harbor Suites",
    });
    assert.equal(ok, true);
    assert.equal(sentMails.length, 1);

    const html = sentMails[0].html;
    const text = sentMails[0].text;
    for (const rendered of [html, text]) {
      assert.match(rendered, /Harbor Suites/);
      assert.match(rendered, /88 Ocean Drive, Khulna, Bangladesh/);
      assert.match(rendered, /01955551111/);
      assert.match(rendered, /support@harborsuites\.com/);
      assert.equal(/Dhaka|Banani|01894277518|webnexoras/i.test(rendered), false);
    }

    // Direct template call with empty contact omits empty lines cleanly
    const bareHtml = emailTemp({ otp: "1234", property: { name: "Plain Co", contact: {} } });
    const bareText = emailText({ otp: "1234", property: { name: "Plain Co", contact: {} } });
    assert.equal(/WhatsApp|Phone:|Dhaka|Banani|01894277518/i.test(bareHtml), false);
    assert.equal(/WhatsApp|Phone:|Dhaka|Banani|01894277518/i.test(bareText), false);
  });

  it("4. /pay returns 409 with offlineInstructions when onlineEnabled=false, and no sandbox-checkout route exists", async () => {
    const property = await propertySchema.create({
      name: "Real Property",
      slug: "real-property",
      approvalMode: "instant",
      payments: {
        onlineEnabled: false,
        offlineInstructions: "Transfer deposit to Bank Account 123-456-789 and notify front desk.",
      },
    });
    const category = await categorySchema.create({
      property: property._id,
      name: "Standard Suite",
      slug: "standard-suite",
      tier: "comfort",
      sizeSqft: 900,
      bedrooms: 2,
      maxGuests: 3,
      nightlyRate: 2000,
      weeklyDiscountPercent: 5,
      fortnightDiscountPercent: 8,
      monthlyRate: 54000,
    });
    const unit = await unitSchema.create({
      unitNumber: "R-101",
      property: property._id,
      category: category._id,
      floor: "Floor 1",
      floorLevel: 1,
      isBookable: true,
    });

    const pubProp = await api("/public/property");
    assert.equal(pubProp.status, 200);
    assert.equal(pubProp.json.demoMode, undefined);
    assert.deepEqual(pubProp.json.property.payments, {
      onlineEnabled: false,
      offlineInstructions: "Transfer deposit to Bank Account 123-456-789 and notify front desk.",
    });

    const bRes = await api("/public/bookings", {
      method: "POST",
      body: {
        unitId: unit._id,
        checkIn: futureDate(5),
        checkOut: futureDate(7),
        adults: 2,
        guest: { name: "Offline Guest", email: "guest@realdomain.org", phone: "01711223344" },
      },
    });
    assert.equal(bRes.status, 201);

    const payRes = await api(`/public/bookings/${bRes.json.booking.code}/pay`, { method: "POST" });
    assert.equal(payRes.status, 409);
    assert.match(payRes.json.message, /123-456-789/);
    assert.equal(
      payRes.json.offlineInstructions,
      "Transfer deposit to Bank Account 123-456-789 and notify front desk.",
    );

    // No route renders sandbox checkout HTML
    const r1 = await api("/payments/booking/sandbox-checkout");
    const r2 = await api("/payments/ssl/sandbox-checkout");
    const r3 = await api("/payment/ssl/sandbox-checkout", { cookie: adminCookie });
    assert.equal(r1.status, 404);
    assert.equal(r2.status, 404);
    assert.equal(r3.status, 404);
  });

  it("5. listFakeData reports test-domain records and extra units/categories read-only without deleting", async () => {
    const property = await propertySchema.create({ name: "Live Property", slug: "live-property" });
    const realCat = await categorySchema.create({
      property: property._id,
      name: "Live Cat",
      slug: "live-cat",
      tier: "comfort",
      sizeSqft: 900,
      bedrooms: 2,
      maxGuests: 3,
      nightlyRate: 2000,
      monthlyRate: 60000,
    });
    const extraCat = await categorySchema.create({
      property: property._id,
      name: "Extra Cat",
      slug: "extra-cat",
      tier: "economy",
      sizeSqft: 500,
      bedrooms: 1,
      maxGuests: 2,
      nightlyRate: 1000,
      monthlyRate: 30000,
    });
    const u1 = await unitSchema.create({
      unitNumber: "L-101",
      property: property._id,
      category: realCat._id,
    });
    await unitSchema.create({
      unitNumber: "EXTRA-999",
      property: property._id,
      category: extraCat._id,
    });

    await bookingSchema.create({
      property: property._id,
      code: "RN-FAKE01",
      unit: u1._id,
      category: realCat._id,
      guest: { name: "Fake", email: "fakeuser@example.com", phone: "01711000099" },
      adults: 1,
      checkIn: futureDate(10),
      checkOut: futureDate(12),
      nights: 2,
      rateType: "nightly",
      pricing: {
        baseNightlyRate: 2000,
        effectiveNightlyRate: 2000,
        nights: 2,
        rateType: "nightly",
        baseSubtotal: 4000,
        subtotal: 4000,
        total: 4000,
      },
    });
    await authSchema.create({
      name: "Test User",
      email: "tester@rentnest.demo",
      phone: "01799000099",
      password: "password123",
      role: "tenant",
    });

    const setupFile = path.join(tmpDir, "live-setup.json");
    fs.writeFileSync(
      setupFile,
      JSON.stringify({
        categories: [{ slug: "live-cat" }],
        units: [{ unitNumber: "L-101" }],
      }),
    );

    const report = await listFakeData({ setupFilePath: setupFile });
    assert.equal(report.readOnly, true);
    assert.equal(report.counts.flaggedBookings, 1);
    assert.equal(report.counts.flaggedUsers, 1);
    assert.equal(report.counts.extraCategories, 1);
    assert.equal(report.counts.extraUnits, 1);
    assert.equal(report.extraCategories[0].slug, "extra-cat");
    assert.equal(report.extraUnits[0].unitNumber, "EXTRA-999");

    // Verify nothing was deleted
    assert.equal(await bookingSchema.countDocuments({}), 1);
    assert.equal(await unitSchema.countDocuments({}), 2);
  });

  it("6. Source code grep: DEMO_MODE, AUTO_SEED, demo tokens, and Banani do not appear in production code", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const productionEntries = [
      "server.js",
      "package.json",
      ".env.example",
      "configs",
      "controllers",
      "cron",
      "helpers",
      "middlewares",
      "models",
      "routes",
      "scripts",
    ];

    const files = [];
    const walk = (entryPath) => {
      const stat = fs.statSync(entryPath);
      if (stat.isFile()) {
        if (!entryPath.endsWith("listFakeData.js")) {
          files.push(entryPath);
        }
        return;
      }
      for (const child of fs.readdirSync(entryPath)) {
        walk(path.join(entryPath, child));
      }
    };
    for (const rel of productionEntries) {
      const full = path.join(repoRoot, rel);
      if (fs.existsSync(full)) walk(full);
    }

    const forbidden = [
      /\bDEMO_MODE\b/,
      /\bAUTO_SEED\b/,
      /\bisDemoModeEnabled\b/,
      /\bsignDemoToken\b/,
      /\bseedDemoData\b/,
      /\bsandbox-checkout\b/,
      /\bBanani\b/i,
    ];

    const hits = [];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        if (pattern.test(content)) {
          hits.push(`${path.relative(repoRoot, file)} matched ${pattern}`);
        }
      }
    }

    assert.deepEqual(hits, []);
  });
});
