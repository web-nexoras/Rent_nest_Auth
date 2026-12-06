const { describe, it, before, after, beforeEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SEC = "test-jwt-secret-key-for-be4-tests";
process.env.SSL_IS_LIVE = "false";
process.env.SSL_STORE_ID = "test_store";
process.env.SSL_STORE_PASSWORD = "test_password";
process.env.PUBLIC_RATE_LIMIT_PER_MIN = "500";
process.env.BOOKING_CREATE_LIMIT_PER_HOUR = "500";
process.env.GUEST_LOOKUP_LIMIT_PER_15MIN = "500";
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;
delete process.env.BREVO_API_KEY;
delete process.env.RESEND_API_KEY;

const { app } = require("../server");
const { resetTestBookingData } = require("./helpers/testFixtures");
const { expireStaleBookings } = require("../helpers/booking/expireBookings");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");
const { processBookingPaymentSuccess } = require("../helpers/sslcommerz/bookingPaymentService");
const mailService = require("../helpers/email/mailService");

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
  return { status: res.status, headers: res.headers, json, text };
};

async function createConfirmedBooking({ unitId, checkIn, checkOut, guest }) {
  const createRes = await api("/admin/bookings", {
    method: "POST",
    cookie: adminCookie,
    body: {
      unitId: String(unitId),
      checkIn,
      checkOut,
      adults: 2,
      children: 0,
      markPaid: true,
      guest: guest || {
        name: "Ext Guest",
        email: "ext.guest@test.local",
        phone: "01711000111",
        country: "Bangladesh",
      },
    },
  });
  assert.equal(createRes.status, 201);
  return createRes.json.booking;
}

describe("BE-4 Extend Stay Integration Tests", () => {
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

    await resetTestBookingData();
    demoUnits = await unitSchema.find({}).sort({ floorLevel: 1, unitNumber: 1 }).lean();

    const admin = await authSchema.create({
      name: "BE4 Admin",
      email: "be4.admin@rentnest.test",
      phone: "01799000111",
      password: "password123",
      role: "admin",
      isVerified: true,
      isActive: true,
    });
    const token = jwt.sign({ _id: admin._id }, process.env.JWT_SEC, { expiresIn: "1h" });
    adminCookie = `accTkn=${token}`;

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
    demoUnits = await unitSchema.find({}).sort({ floorLevel: 1, unitNumber: 1 }).lean();
  });

  it("1. happy path with payment: quote -> request -> SSL init & confirm updates checkOut, total, history, and emails", async () => {
    const unit = demoUnits[0];
    const checkIn = futureDate(2);
    const checkOut = futureDate(4);
    const newCheckOut = futureDate(6);

    const booking = await createConfirmedBooking({ unitId: unit._id, checkIn, checkOut });
    const oldTotal = booking.pricing.total;

    const quoteRes = await api(`/public/bookings/${booking.code}/extend/quote`, {
      method: "POST",
      body: { email: booking.guest.email, newCheckOut },
    });
    assert.equal(quoteRes.status, 200);
    assert.equal(quoteRes.json.quote.extraNights, 2);
    assert.equal(quoteRes.json.quote.newNights, 4);
    assert.equal(quoteRes.json.quote.alreadyPaid, oldTotal);
    assert.ok(quoteRes.json.quote.amountDue > 0);
    assert.equal(
      quoteRes.json.quote.newTotal - quoteRes.json.quote.alreadyPaid,
      quoteRes.json.quote.amountDue,
    );

    const sentEmails = [];
    const emailMock = mock.method(mailService, "sendNoticeEmail", async (opts) => {
      sentEmails.push(opts.subject);
      return true;
    });

    const realFetch = globalThis.fetch;
    const fetchMock = mock.method(globalThis, "fetch", async (url, opts) => {
      const urlStr = String(url);
      if (urlStr.includes("sslcommerz.com") && urlStr.includes("gwprocess")) {
        return new Response(
          JSON.stringify({ status: "SUCCESS", GatewayPageURL: "https://sandbox.sslcommerz.com/ext-pay" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (urlStr.includes("sslcommerz.com") && urlStr.includes("validator")) {
        const u = new URL(urlStr);
        return new Response(
          JSON.stringify({
            status: "VALID",
            tran_id: u.searchParams.get("val_id") ? undefined : undefined,
            currency: "BDT",
            amount: String(quoteRes.json.quote.amountDue),
            val_id: u.searchParams.get("val_id") || "VAL-EXT-1",
            bank_tran_id: "BANK-EXT-1",
            card_type: "VISA",
            card_issuer: "TEST",
            store_amount: String(quoteRes.json.quote.amountDue),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return realFetch(url, opts);
    });

    try {
      const extRes = await api(`/public/bookings/${booking.code}/extend`, {
        method: "POST",
        body: { email: booking.guest.email, newCheckOut },
      });
      assert.equal(extRes.status, 201);
      const { extensionId, amountDue, newTotal } = extRes.json;
      assert.equal(amountDue, quoteRes.json.quote.amountDue);

      // Booking checkOut is NOT mutated until payment is confirmed
      const beforePay = await bookingSchema.findById(booking._id).lean();
      assert.equal(beforePay.checkOut, checkOut);
      assert.equal(beforePay.nights, 2);

      const payInit = await api(`/public/bookings/${booking.code}/extensions/${extensionId}/pay`, {
        method: "POST",
        body: { email: booking.guest.email },
      });
      assert.equal(payInit.status, 200);
      assert.equal(payInit.json.amount, amountDue);

      const { tranId, paymentId } = payInit.json;

      // Update validator mock to echo exact tranId
      fetchMock.mock.restore();
      const valMock = mock.method(globalThis, "fetch", async (url, opts) => {
        const urlStr = String(url);
        if (urlStr.includes("sslcommerz.com") && urlStr.includes("validator")) {
          return new Response(
            JSON.stringify({
              status: "VALID",
              tran_id: tranId,
              currency: "BDT",
              amount: String(amountDue),
              val_id: "VAL-EXT-1",
              bank_tran_id: "BANK-EXT-1",
              card_type: "VISA",
              card_issuer: "TEST",
              store_amount: String(amountDue),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return realFetch(url, opts);
      });

      const callbackRes = await api("/payments/booking/success", {
        method: "POST",
        body: {
          tran_id: tranId,
          val_id: "VAL-EXT-1",
          amount: String(amountDue),
          currency: "BDT",
          value_a: String(paymentId),
          value_b: booking.code,
          value_c: extensionId,
        },
      });
      valMock.mock.restore();
      assert.equal(callbackRes.status, 302);
      assert.match(callbackRes.headers.get("location"), /payment=success/);

      const afterPay = await bookingSchema.findById(booking._id).lean();
      assert.equal(afterPay.checkOut, newCheckOut);
      assert.equal(afterPay.nights, 4);
      assert.equal(afterPay.pricing.total, newTotal);
      assert.equal(afterPay.extensions.length, 1);
      assert.equal(afterPay.extensions[0].status, "confirmed");
      assert.ok(
        afterPay.statusHistory.some((h) => h.note.includes(checkOut) && h.note.includes(newCheckOut)),
      );

      const nightsCount = await unitNightSchema.countDocuments({ booking: booking._id });
      assert.equal(nightsCount, 4);

      assert.ok(sentEmails.some((s) => /Extension Requested/i.test(s)));
      assert.ok(sentEmails.some((s) => /Stay Extended/i.test(s) || /Extension Confirmed/i.test(s)));
    } finally {
      emailMock.mock.restore();
      fetchMock.mock.restore();
    }
  });

  it("2. conflict with next booking returns 409 and holds nothing", async () => {
    const unit = demoUnits[0];
    const b1 = await createConfirmedBooking({
      unitId: unit._id,
      checkIn: futureDate(2),
      checkOut: futureDate(4),
    });
    await createConfirmedBooking({
      unitId: unit._id,
      checkIn: futureDate(5),
      checkOut: futureDate(7),
      guest: { name: "Next Guest", email: "next@test.local", phone: "01711000222", country: "BD" },
    });

    const extRes = await api(`/public/bookings/${b1.code}/extend`, {
      method: "POST",
      body: { email: b1.guest.email, newCheckOut: futureDate(6) },
    });
    assert.equal(extRes.status, 409);

    // Ensure no extra night was leaked for date(4) and b1 has no extensions stored
    const b1Fresh = await bookingSchema.findById(b1._id).lean();
    assert.equal(b1Fresh.extensions.length, 0);
    const d4Night = await unitNightSchema.findOne({ unit: unit._id, date: futureDate(4) }).lean();
    assert.equal(d4Night, null);
  });

  it("3. two parallel extension attempts into the same nights: exactly one wins, one gets 409", async () => {
    const unit = demoUnits[0];
    const b1 = await createConfirmedBooking({
      unitId: unit._id,
      checkIn: futureDate(2),
      checkOut: futureDate(4),
    });
    const targetOut = futureDate(6);

    const [r1, r2] = await Promise.all([
      api(`/public/bookings/${b1.code}/extend`, {
        method: "POST",
        body: { email: b1.guest.email, newCheckOut: targetOut },
      }),
      api(`/public/bookings/${b1.code}/extend`, {
        method: "POST",
        body: { email: b1.guest.email, newCheckOut: targetOut },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    const b1Fresh = await bookingSchema.findById(b1._id).lean();
    assert.equal(b1Fresh.extensions.length, 1);
    const totalUnitNights = await unitNightSchema.countDocuments({ booking: b1._id });
    assert.equal(totalUnitNights, 4);
  });

  it("4. expiry releases ONLY extension nights and keeps confirmed booking nights untouched", async () => {
    const unit = demoUnits[0];
    const b1 = await createConfirmedBooking({
      unitId: unit._id,
      checkIn: futureDate(2),
      checkOut: futureDate(4),
    });

    const extRes = await api(`/public/bookings/${b1.code}/extend`, {
      method: "POST",
      body: { email: b1.guest.email, newCheckOut: futureDate(6) },
    });
    assert.equal(extRes.status, 201);
    const extId = extRes.json.extensionId;

    // Force extension expiresAt in the past
    await bookingSchema.updateOne(
      { _id: b1._id, "extensions._id": extId },
      { $set: { "extensions.$.expiresAt": new Date(Date.now() - 60_000) } },
    );

    const expRes = await expireStaleBookings();
    assert.ok(expRes.expiredExtensionsCount >= 1);

    const refreshed = await bookingSchema.findById(b1._id).lean();
    assert.equal(refreshed.status, "confirmed");
    assert.equal(refreshed.checkOut, futureDate(4));
    assert.equal(refreshed.extensions[0].status, "expired");

    const remainingNights = await unitNightSchema.find({ booking: b1._id }).lean();
    assert.equal(remainingNights.length, 2);
    assert.deepEqual(
      remainingNights.map((n) => n.date).sort(),
      [futureDate(2), futureDate(3)].sort(),
    );
  });

  it("5. parallel success callback + IPN confirm extension exactly once", async () => {
    const unit = demoUnits[0];
    const b1 = await createConfirmedBooking({
      unitId: unit._id,
      checkIn: futureDate(2),
      checkOut: futureDate(4),
    });

    const extRes = await api(`/public/bookings/${b1.code}/extend`, {
      method: "POST",
      body: { email: b1.guest.email, newCheckOut: futureDate(6) },
    });
    assert.equal(extRes.status, 201);
    const { extensionId, amountDue } = extRes.json;

    const payment = await bookingPaymentSchema.create({
      property: b1.property,
      booking: b1._id,
      extensionId,
      tranId: `RNE-PAR-${Date.now()}`,
      amount: amountDue,
      currency: "BDT",
      method: "SSLCommerz",
      status: "initiated",
    });

    const realFetch = globalThis.fetch;
    const valMock = mock.method(globalThis, "fetch", async (url, opts) => {
      if (String(url).includes("sslcommerz.com")) {
        return new Response(
          JSON.stringify({
            status: "VALID",
            tran_id: payment.tranId,
            currency: "BDT",
            amount: String(amountDue),
            val_id: "VAL-PAR-1",
            bank_tran_id: "BANK-PAR-1",
            store_amount: String(amountDue),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return realFetch(url, opts);
    });

    try {
      const payload = {
        tran_id: payment.tranId,
        val_id: "VAL-PAR-1",
        amount: String(amountDue),
        currency: "BDT",
        value_a: String(payment._id),
        value_b: b1.code,
        value_c: extensionId,
      };
      const [resA, resB] = await Promise.all([
        processBookingPaymentSuccess({ data: payload }),
        processBookingPaymentSuccess({ data: payload }),
      ]);
      assert.equal(resA.ok, true);
      assert.equal(resB.ok, true);
      assert.equal(
        [resA.alreadyProcessed, resB.alreadyProcessed].filter((v) => !v).length,
        1,
      );

      const finalDoc = await bookingSchema.findById(b1._id).lean();
      assert.equal(finalDoc.nights, 4);
      assert.equal(finalDoc.extensions[0].status, "confirmed");
      assert.equal(await unitNightSchema.countDocuments({ booking: b1._id }), 4);
    } finally {
      valMock.mock.restore();
    }
  });

  it("6. amountDue is never negative and newTotal >= alreadyPaid even if new tier lowers total", async () => {
    const unit = demoUnits[0];
    // Stay 6 nights (nightly rate) -> paid; extend by 1 night -> hits 7-night weekly discount or high manual payment
    const b1 = await createConfirmedBooking({
      unitId: unit._id,
      checkIn: futureDate(2),
      checkOut: futureDate(8),
    });

    // Simulate an alreadyPaid payment larger than recomputed 7-night total
    const inflatedPaid = b1.pricing.total + 5000;
    await bookingSchema.updateOne(
      { _id: b1._id },
      { $set: { "pricing.total": inflatedPaid } },
    );
    await bookingPaymentSchema.updateOne(
      { booking: b1._id, status: "paid" },
      { $set: { amount: inflatedPaid } },
    );

    const quoteRes = await api(`/public/bookings/${b1.code}/extend/quote`, {
      method: "POST",
      body: { email: b1.guest.email, newCheckOut: futureDate(9) },
    });
    assert.equal(quoteRes.status, 200);
    assert.equal(quoteRes.json.quote.alreadyPaid, inflatedPaid);
    assert.equal(quoteRes.json.quote.newTotal, inflatedPaid);
    assert.equal(quoteRes.json.quote.amountDue, 0);
  });

  it("7. rejects extending cancelled, pending, completed bookings, or after check-out date", async () => {
    const unit = demoUnits[0];
    const b = await createConfirmedBooking({
      unitId: unit._id,
      checkIn: futureDate(2),
      checkOut: futureDate(4),
    });

    for (const st of ["pending", "cancelled", "completed"]) {
      await bookingSchema.updateOne({ _id: b._id }, { $set: { status: st } });
      const res = await api(`/public/bookings/${b.code}/extend/quote`, {
        method: "POST",
        body: { email: b.guest.email, newCheckOut: futureDate(5) },
      });
      assert.equal(res.status, 409);
    }

    // Checked_in past checkout date (checkOut = yesterday)
    await bookingSchema.updateOne(
      { _id: b._id },
      {
        $set: {
          status: "checked_in",
          checkIn: addDays(getTodayInTimezone("Asia/Dhaka"), -3),
          checkOut: addDays(getTodayInTimezone("Asia/Dhaka"), -1),
        },
      },
    );
    const pastRes = await api(`/public/bookings/${b.code}/extend`, {
      method: "POST",
      body: { email: b.guest.email, newCheckOut: futureDate(2) },
    });
    assert.equal(pastRes.status, 409);
  });

  it("8. admin extension with markPaid & invoice totals add up (original + extensions)", async () => {
    const unit = demoUnits[1];
    const checkIn = futureDate(2);
    const checkOut = futureDate(4);
    const booking = await createConfirmedBooking({ unitId: unit._id, checkIn, checkOut });
    const originalTotal = booking.pricing.total;

    const extRes = await api(`/bookings/${booking._id}/extend`, {
      method: "POST",
      cookie: adminCookie,
      body: {
        newCheckOut: futureDate(6),
        markPaid: { method: "Cash", reference: "DESK-EXT-42" },
      },
    });
    assert.equal(extRes.status, 200);
    assert.equal(extRes.json.extension.status, "confirmed");
    assert.equal(extRes.json.extension.paymentMethod, "Cash");
    assert.equal(extRes.json.extension.paymentReference, "DESK-EXT-42");

    // Invoice & lookup list extensions and totals add up cleanly
    const [invRes, lookupRes] = await Promise.all([
      api(`/public/bookings/${booking.code}/invoice?email=${encodeURIComponent(booking.guest.email)}`),
      api("/public/bookings/lookup", {
        method: "POST",
        body: { code: booking.code, email: booking.guest.email },
      }),
    ]);

    assert.equal(invRes.status, 200);
    assert.equal(invRes.json.invoice.extensions.length, 1);
    assert.equal(invRes.json.invoice.totals.originalTotal, originalTotal);
    assert.equal(
      invRes.json.invoice.totals.originalTotal + invRes.json.invoice.totals.extensionsTotal,
      invRes.json.invoice.pricing.total,
    );

    assert.equal(lookupRes.status, 200);
    assert.equal(lookupRes.json.booking.extensions.length, 1);
    assert.equal(lookupRes.json.booking.checkOut, futureDate(6));
  });
});
