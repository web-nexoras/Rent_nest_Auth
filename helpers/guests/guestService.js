const bookingSchema = require("../../models/bookingSchema");
const guestNoteSchema = require("../../models/guestNoteSchema");
const auditLogSchema = require("../../models/auditLogSchema");
const { getTodayInTimezone } = require("../booking/dates");

const ACTIVE_BOOKING_STATUSES = new Set(["pending", "approved", "confirmed", "checked_in"]);
const FINAL_BOOKING_STATUSES = new Set(["completed", "cancelled", "rejected", "expired"]);

const normalizePhoneLast10 = (phone = "") => {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  return digits.length > 10 ? digits.slice(-10) : digits;
};

/**
 * Derive canonical guest identity key: lowercase email, falling back to last 10 digits of phone.
 */
const getGuestIdentityKey = (guest = {}) => {
  const email = typeof guest?.email === "string" ? guest.email.trim().toLowerCase() : "";
  if (email) return email;
  const phoneKey = normalizePhoneLast10(guest?.phone || "");
  return phoneKey || "";
};

const normalizeGuestKeyParam = (rawKey = "") => {
  const clean = decodeURIComponent(String(rawKey || "")).trim();
  if (!clean) return "";
  if (clean.includes("@")) return clean.toLowerCase();
  const digits = normalizePhoneLast10(clean);
  return digits || clean.toLowerCase();
};

/**
 * Build guest directory & per-guest history from Booking documents.
 */
const aggregateGuestsFromBookings = async ({ search = "", timezone = "Asia/Dhaka" } = {}) => {
  const today = getTodayInTimezone(timezone);
  const bookings = await bookingSchema
    .find({
      $or: [
        { "guest.email": { $nin: [null, ""] } },
        { "guest.phone": { $nin: [null, ""] } },
      ],
    })
    .populate("unit", "unitNumber floor")
    .populate("category", "name slug")
    .sort({ createdAt: -1 })
    .lean();

  const map = new Map();

  for (const b of bookings) {
    const key = getGuestIdentityKey(b.guest);
    if (!key) continue;

    if (!map.has(key)) {
      map.set(key, {
        key,
        name: b.guest?.name || "Guest",
        email: b.guest?.email || null,
        phone: b.guest?.phone || null,
        completedStays: 0,
        totalNights: 0,
        totalPaid: 0,
        firstStay: null,
        lastStay: null,
        upcomingCount: 0,
        activeCount: 0,
        totalBookings: 0,
        latestActivityAt: b.createdAt ? new Date(b.createdAt) : new Date(0),
        bookings: [],
      });
    }

    const entry = map.get(key);
    entry.totalBookings += 1;
    if (!entry.email && b.guest?.email) entry.email = b.guest.email;
    if (!entry.phone && b.guest?.phone) entry.phone = b.guest.phone;

    const activityDate = b.completedAt || b.updatedAt || b.createdAt;
    if (activityDate && new Date(activityDate) > entry.latestActivityAt) {
      entry.latestActivityAt = new Date(activityDate);
    }

    if (b.status === "completed") {
      entry.completedStays += 1;
      entry.totalNights += Number(b.nights || 0);
    } else if (b.status === "checked_in") {
      entry.totalNights += Number(b.nights || 0);
    }

    if (b.paymentStatus === "paid") {
      entry.totalPaid += Number(b.pricing?.total || 0);
    }

    if (["confirmed", "checked_in", "completed"].includes(b.status) && b.checkIn) {
      if (!entry.firstStay || b.checkIn < entry.firstStay) entry.firstStay = b.checkIn;
      if (!entry.lastStay || b.checkIn > entry.lastStay) entry.lastStay = b.checkIn;
    }

    if (["pending", "approved", "confirmed"].includes(b.status) && b.checkIn >= today) {
      entry.upcomingCount += 1;
    }

    if (ACTIVE_BOOKING_STATUSES.has(b.status)) {
      entry.activeCount += 1;
    }

    entry.bookings.push({
      id: b._id,
      _id: b._id,
      code: b.code,
      unitNumber: b.unitNumber || b.unit?.unitNumber || "",
      floor: b.floor || b.unit?.floor || "",
      categoryName: b.categoryName || b.category?.name || "",
      checkIn: b.checkIn,
      checkOut: b.checkOut,
      nights: b.nights,
      status: b.status,
      total: Number(b.pricing?.total || 0),
      paymentStatus: b.paymentStatus,
      rateType: b.rateType,
      createdAt: b.createdAt,
    });
  }

  let list = Array.from(map.values());
  const notes = list.length
    ? await guestNoteSchema.find({ key: { $in: list.map((g) => g.key) } }).lean()
    : [];
  const noteByKey = new Map(notes.map((n) => [n.key, n]));

  list = list.map((item) => {
    const nDoc = noteByKey.get(item.key);
    return {
      ...item,
      note: nDoc?.note || "",
      noteUpdatedAt: nDoc?.updatedAt || null,
    };
  });

  if (search && String(search).trim()) {
    const q = String(search).trim().toLowerCase();
    list = list.filter(
      (g) =>
        g.key.includes(q) ||
        (g.name && g.name.toLowerCase().includes(q)) ||
        (g.email && g.email.toLowerCase().includes(q)) ||
        (g.phone && g.phone.toLowerCase().includes(q)),
    );
  }

  list.sort((a, b) => {
    const aLast = a.lastStay || "";
    const bLast = b.lastStay || "";
    if (bLast !== aLast) return bLast.localeCompare(aLast);
    return b.latestActivityAt - a.latestActivityAt;
  });

  return list;
};

/**
 * Find all Booking documents matching a guest key (email or fallback phone last 10 digits).
 */
const findBookingsByGuestKey = async (rawKey) => {
  const key = normalizeGuestKeyParam(rawKey);
  if (!key) return { key: "", bookings: [] };

  const all = await bookingSchema
    .find({
      $or: [
        { "guest.email": { $nin: [null, ""] } },
        { "guest.phone": { $nin: [null, ""] } },
      ],
    })
    .populate("unit", "unitNumber floor")
    .populate("category", "name slug")
    .sort({ checkIn: -1, createdAt: -1 })
    .lean();

  const matched = all.filter((b) => getGuestIdentityKey(b.guest) === key);
  return { key, bookings: matched };
};

/**
 * Anonymizes all final-status bookings for a guest key, deletes their GuestNote,
 * and writes an AuditLog entry. Throws 409 if any booking is active.
 */
const anonymizeGuestByKey = async ({
  key: rawKey,
  actorId = null,
  actorEmail = "admin",
  dryRun = false,
}) => {
  const { key, bookings } = await findBookingsByGuestKey(rawKey);
  if (!key || bookings.length === 0) {
    const err = new Error("Guest not found");
    err.statusCode = 404;
    throw err;
  }

  const activeBookings = bookings.filter((b) => ACTIVE_BOOKING_STATUSES.has(b.status));
  if (activeBookings.length > 0) {
    const err = new Error(
      `Cannot anonymize guest while ${activeBookings.length} active booking(s) exist (${activeBookings.map((b) => b.code).join(", ")})`,
    );
    err.statusCode = 409;
    throw err;
  }

  const finalBookings = bookings.filter((b) => FINAL_BOOKING_STATUSES.has(b.status));
  if (dryRun) {
    return {
      key,
      dryRun: true,
      matchedCount: finalBookings.length,
      bookingIds: finalBookings.map((b) => b._id),
    };
  }

  const now = new Date();
  let modifiedCount = 0;
  if (finalBookings.length > 0) {
    const updateRes = await bookingSchema.updateMany(
      {
        _id: { $in: finalBookings.map((b) => b._id) },
        status: { $in: Array.from(FINAL_BOOKING_STATUSES) },
      },
      {
        $set: {
          "guest.name": "Deleted guest",
          "guest.email": null,
          "guest.phone": null,
          "guest.country": null,
        },
      },
    );
    modifiedCount = updateRes.modifiedCount || finalBookings.length;
  }

  await guestNoteSchema.deleteOne({ key });

  const auditEntry = await auditLogSchema.create({
    action: "guest_anonymized",
    targetKey: key,
    actorId,
    actorEmail,
    count: modifiedCount,
    details: {
      bookingCodes: finalBookings.map((b) => b.code),
    },
    at: now,
  });

  return {
    key,
    dryRun: false,
    anonymizedCount: modifiedCount,
    auditId: auditEntry._id,
    at: now,
  };
};

module.exports = {
  ACTIVE_BOOKING_STATUSES,
  FINAL_BOOKING_STATUSES,
  normalizePhoneLast10,
  getGuestIdentityKey,
  normalizeGuestKeyParam,
  aggregateGuestsFromBookings,
  findBookingsByGuestKey,
  anonymizeGuestByKey,
};
