const mongoose = require("mongoose");

const statusHistorySchema = new mongoose.Schema(
  {
    status: { type: String, required: true },
    note: { type: String, default: "" },
    actor: { type: String, default: "system" },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const bookingExtensionSchema = new mongoose.Schema({
  fromDate: {
    type: String,
    required: true,
    match: /^\d{4}-\d{2}-\d{2}$/,
  },
  toDate: {
    type: String,
    required: true,
    match: /^\d{4}-\d{2}-\d{2}$/,
  },
  nights: {
    type: Number,
    required: true,
    min: 1,
  },
  amountDue: {
    type: Number,
    required: true,
    min: 0,
  },
  newTotal: {
    type: Number,
    required: true,
    min: 0,
  },
  rateType: {
    type: String,
    enum: ["nightly", "weekly", "fortnightly", "monthly"],
    default: "nightly",
  },
  status: {
    type: String,
    enum: ["pending_payment", "confirmed", "expired", "cancelled"],
    default: "pending_payment",
  },
  expiresAt: {
    type: Date,
    default: null,
  },
  createdBy: {
    type: String,
    enum: ["guest", "admin"],
    default: "guest",
  },
  paymentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "BookingPayment",
    default: null,
  },
  paymentMethod: {
    type: String,
    trim: true,
    default: "",
  },
  paymentReference: {
    type: String,
    trim: true,
    default: "",
  },
  refundDue: {
    type: Boolean,
    default: false,
  },
  confirmedAt: { type: Date, default: null },
  expiredAt: { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});

const bookingSchema = new mongoose.Schema(
  {
    property: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Property",
      required: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    unit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Unit",
      required: true,
      index: true,
    },
    unitNumber: {
      type: String,
      trim: true,
      default: "",
    },
    floor: {
      type: String,
      trim: true,
      default: "",
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      required: true,
      index: true,
    },
    categoryName: {
      type: String,
      trim: true,
      default: "",
    },
    categorySlug: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    guest: {
      name: { type: String, required: true, trim: true },
      email: { type: String, trim: true, lowercase: true, default: null },
      phone: { type: String, trim: true, default: null },
      country: { type: String, trim: true, default: null },
    },
    adults: {
      type: Number,
      required: true,
      min: 1,
    },
    children: {
      type: Number,
      min: 0,
      default: 0,
    },
    checkIn: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    checkOut: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    nights: {
      type: Number,
      required: true,
      min: 1,
    },
    rateType: {
      type: String,
      enum: ["nightly", "weekly", "fortnightly", "monthly"],
      required: true,
    },
    pricing: {
      currency: { type: String, default: "BDT" },
      baseNightlyRate: { type: Number, required: true, min: 0 },
      nightlyPremium: { type: Number, default: 0, min: 0 },
      effectiveNightlyRate: { type: Number, required: true, min: 0 },
      nights: { type: Number, required: true, min: 1 },
      rateType: { type: String, enum: ["nightly", "weekly", "fortnightly", "monthly"], required: true },
      baseSubtotal: { type: Number, required: true, min: 0 },
      discountAmount: { type: Number, default: 0, min: 0 },
      weeklyDiscountPercent: { type: Number, default: 0, min: 0 },
      fortnightDiscountPercent: { type: Number, default: 0, min: 0 },
      subtotal: { type: Number, required: true, min: 0 },
      cleaningFee: { type: Number, default: 0, min: 0 },
      serviceChargePercent: { type: Number, default: 0, min: 0 },
      serviceCharge: { type: Number, default: 0, min: 0 },
      taxPercent: { type: Number, default: 0, min: 0 },
      tax: { type: Number, default: 0, min: 0 },
      total: { type: Number, required: true, min: 0 },
    },
    status: {
      type: String,
      enum: [
        "pending",
        "approved",
        "confirmed",
        "checked_in",
        "completed",
        "rejected",
        "cancelled",
        "expired",
      ],
      default: "pending",
    },
    paymentStatus: {
      type: String,
      enum: ["unpaid", "pending", "paid", "failed", "refund_due", "refunded"],
      default: "unpaid",
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    approvedAt: { type: Date, default: null },
    confirmedAt: { type: Date, default: null },
    checkedInAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    checkOutReminderSentAt: { type: Date, default: null, select: false },
    checkOutReminderClaimedAt: { type: Date, default: null, select: false },
    alerts: {
      overstayAt: { type: Date, default: null },
      noShowAt: { type: Date, default: null },
      checkoutEmailAt: { type: Date, default: null },
      overdueAt: { type: Date, default: null },
    },
    rejectedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    expiredAt: { type: Date, default: null },
    rejectReason: { type: String, trim: true, default: "" },
    cancelReason: { type: String, trim: true, default: "" },
    adminNotes: { type: String, trim: true, default: "" },
    source: {
      type: String,
      enum: ["online", "admin_manual"],
      default: "online",
    },
    statusHistory: {
      type: [statusHistorySchema],
      default: [],
    },
    extensions: {
      type: [bookingExtensionSchema],
      default: [],
    },
  },
  { timestamps: true },
);

bookingSchema.index({ status: 1, expiresAt: 1 });
bookingSchema.index({ "extensions.status": 1, "extensions.expiresAt": 1 });
bookingSchema.index({ unit: 1, checkIn: 1, checkOut: 1 });
bookingSchema.index({ unitNumber: 1, checkIn: 1 });

module.exports = mongoose.model("Booking", bookingSchema);
