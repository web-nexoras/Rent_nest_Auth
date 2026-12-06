const mailService = require("./mailService");
const { signStatusToken } = require("../booking/statusToken");

const getClientBaseUrl = () => {
  const first = (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim();
  return first || "http://localhost:3000";
};

const buildBookingEmailUrl = (code, extraParams = {}) => {
  const clientUrl = getClientBaseUrl();
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(extraParams)) {
    if (v !== undefined && v !== null) search.set(k, String(v));
  }
  try {
    search.set("token", signStatusToken(code));
  } catch (err) {
    console.error("Failed to sign booking email token:", err.message);
  }
  const qs = search.toString();
  return `${clientUrl}/bookings/${encodeURIComponent(code)}${qs ? `?${qs}` : ""}`;
};

const getAdminNotifyEmail = (property) =>
  (
    process.env.NOTIFY_EMAIL ||
    property?.contact?.email ||
    process.env.SMTP_USER ||
    process.env.EMAIL_USER ||
    ""
  ).trim();

const formatMoney = (amount, currency = "BDT") =>
  `${Number(amount || 0).toLocaleString()} ${currency}`;

const sendBookingSubmittedEmails = async ({ booking, unit, category, property }) => {
  const lookupUrl = buildBookingEmailUrl(booking.code);

  if (booking.guest?.email) {
    await mailService.sendNoticeEmail({
      email: booking.guest.email,
      subject: `Booking Request Received — ${booking.code}`,
      title: "Booking Request Received",
      message: `Hello ${booking.guest.name}, we received your stay request at ${property?.name || "Rent Nest"}. Our team will review and notify you shortly.`,
      details: {
        "Booking Code": booking.code,
        Unit: unit?.unitNumber || "",
        Category: category?.name || "",
        "Check-In": booking.checkIn,
        "Check-Out": booking.checkOut,
        Nights: String(booking.nights),
        "Estimated Total": formatMoney(booking.pricing?.total, booking.pricing?.currency),
        Status: "Pending Approval",
      },
      actionUrl: lookupUrl,
      actionLabel: "Track Booking",
    });
  }

  const adminEmail = getAdminNotifyEmail(property);
  if (adminEmail) {
    await mailService.sendNoticeEmail({
      email: adminEmail,
      subject: `New Booking Request: ${booking.code} (${unit?.unitNumber || "Unit"})`,
      title: "New Guest Booking Request",
      message: `${booking.guest.name} (${booking.guest.phone}) requested ${unit?.unitNumber || "a unit"} from ${booking.checkIn} to ${booking.checkOut}.`,
      details: {
        "Booking Code": booking.code,
        Guest: `${booking.guest.name} (${booking.guest.email})`,
        Phone: booking.guest.phone,
        Unit: unit?.unitNumber || "",
        Dates: `${booking.checkIn} -> ${booking.checkOut} (${booking.nights} nights)`,
        Total: formatMoney(booking.pricing?.total, booking.pricing?.currency),
      },
    });
  }
};

const sendBookingApprovedEmail = async ({ booking, unit, category, property }) => {
  if (!booking.guest?.email) return;
  const paymentLink = buildBookingEmailUrl(booking.code, { pay: 1 });

  await mailService.sendNoticeEmail({
    email: booking.guest.email,
    subject: `Booking Approved — Pay Now (${booking.code})`,
    title: "Your Booking Is Approved!",
    message: `Good news ${booking.guest.name}! Your booking ${booking.code} at ${property?.name || "Rent Nest"} is approved. Please complete payment before your hold expires to confirm your stay.`,
    details: {
      "Booking Code": booking.code,
      Unit: unit?.unitNumber || "",
      Category: category?.name || "",
      "Check-In": booking.checkIn,
      "Check-Out": booking.checkOut,
      "Total Due": formatMoney(booking.pricing?.total, booking.pricing?.currency),
      "Hold Expires": booking.expiresAt ? new Date(booking.expiresAt).toUTCString() : "N/A",
    },
    actionUrl: paymentLink,
    actionLabel: "Complete Payment",
  });
};

const sendBookingRejectedEmail = async ({ booking, unit, reason = "" }) => {
  if (!booking.guest?.email) return;
  await mailService.sendNoticeEmail({
    email: booking.guest.email,
    subject: `Booking Update — ${booking.code} Declined`,
    title: "Booking Request Declined",
    message: `Hello ${booking.guest.name}, unfortunately your booking request ${booking.code} could not be approved.`,
    details: {
      "Booking Code": booking.code,
      Unit: unit?.unitNumber || "",
      Dates: `${booking.checkIn} to ${booking.checkOut}`,
      Reason: reason || booking.rejectReason || "Dates or unit unavailable",
    },
  });
};

const sendBookingPaymentReceiptEmail = async ({
  booking,
  unit,
  category,
  payment,
  property,
}) => {
  if (!booking.guest?.email) return;
  const clientUrl = getClientBaseUrl();
  const dashboardBookingUrl = `${clientUrl}/account/bookings/${encodeURIComponent(booking.code)}`;
  const checkInTime = property?.checkInTime || "14:00";
  const checkOutTime = property?.checkOutTime || "11:00";
  const totalGuests = Number(booking.adults || 1) + Number(booking.children || 0);
  const floorLabel = unit?.floor || booking.floor || "N/A";
  const unitLabel = unit?.unitNumber || booking.unitNumber || "";

  await mailService.sendNoticeEmail({
    email: booking.guest.email,
    subject: `Booking Confirmed & Receipt — ${booking.code}`,
    title: "Booking Confirmed & Payment Receipt",
    message: `Thank you ${booking.guest.name}! Your payment has been verified and your reservation ${booking.code} is confirmed. Collect your keys from the manager at check-in.`,
    details: {
      "Booking Code": booking.code,
      "Invoice / Receipt": `INV-${booking.code}`,
      Unit: unitLabel,
      Floor: floorLabel,
      Category: category?.name || booking.categoryName || "",
      "Check-In": `${booking.checkIn} ${checkInTime}`,
      "Check-Out": `${booking.checkOut} ${checkOutTime}`,
      Nights: String(booking.nights),
      Guests: String(totalGuests),
      "Amount Paid": formatMoney(payment?.amount ?? booking.pricing?.total, booking.pricing?.currency),
      "Payment Method": payment?.method || "SSLCommerz",
      "Transaction ID": payment?.tranId || "Confirmed",
      "Check-In Note": "Collect your keys from the manager at check-in",
      Status: "Confirmed & Paid",
    },
    actionUrl: dashboardBookingUrl,
    actionLabel: "View Booking in Dashboard",
    property,
  });
};

const sendBookingCheckOutReminderEmail = async ({ booking, unit, property }) => {
  if (!booking.guest?.email) return false;
  const bookingUrl = buildBookingEmailUrl(booking.code);
  return mailService.sendNoticeEmail({
    email: booking.guest.email,
    subject: `Check-out time is now — ${booking.code}`,
    title: "Your Check-Out Time Is Now",
    message: `Hello ${booking.guest.name}, your check-out time is now for reservation ${booking.code} at ${property?.name || "Rent Nest"}. Please check out of your unit and contact the manager if you need any assistance.`,
    details: {
      "Booking Code": booking.code,
      Unit: unit?.unitNumber || booking.unitNumber || "",
      "Check-Out Date": booking.checkOut,
      "Check-Out Time": property?.checkOutTime || "11:00",
    },
    actionUrl: bookingUrl,
    actionLabel: "View Booking Details",
    property,
  });
};

const sendBookingCancelledOrExpiredEmail = async ({ booking, unit, kind = "cancelled" }) => {
  if (!booking.guest?.email) return;
  const isExpired = kind === "expired";
  await mailService.sendNoticeEmail({
    email: booking.guest.email,
    subject: isExpired
      ? `Booking Hold Expired — ${booking.code}`
      : `Booking Cancelled — ${booking.code}`,
    title: isExpired ? "Booking Hold Expired" : "Booking Cancelled",
    message: isExpired
      ? `Hello ${booking.guest.name}, the temporary hold for booking ${booking.code} has expired and the dates have been released.`
      : `Hello ${booking.guest.name}, your booking ${booking.code} has been cancelled and the dates have been released.`,
    details: {
      "Booking Code": booking.code,
      Unit: unit?.unitNumber || "",
      Dates: `${booking.checkIn} to ${booking.checkOut}`,
      Status: isExpired ? "Expired" : "Cancelled",
      "Payment Status": booking.paymentStatus === "refund_due" ? "Refund Due" : booking.paymentStatus,
      Reason: !isExpired && booking.cancelReason ? booking.cancelReason : undefined,
    },
  });
};

const sendAdminBookingAlertEmail = async ({
  booking,
  unit,
  property,
  adminEmail,
  subject,
  title,
  message,
  statusLabel,
}) => {
  const recipient = (adminEmail || getAdminNotifyEmail(property)).trim();
  if (!recipient) return false;
  return mailService.sendNoticeEmail({
    email: recipient,
    subject,
    title,
    message,
    details: {
      "Booking Code": booking.code,
      Unit: unit?.unitNumber || booking.unitNumber || "",
      Guest: `${booking.guest?.name || "Guest"} (${booking.guest?.phone || booking.guest?.email || "N/A"})`,
      "Check-In": booking.checkIn,
      "Check-Out": booking.checkOut,
      "Check-Out Time": property?.checkOutTime || "11:00",
      Status: statusLabel,
    },
  });
};

const sendBookingOverstayAlertEmail = ({ booking, unit, property, adminEmail }) =>
  sendAdminBookingAlertEmail({
    booking,
    unit,
    property,
    adminEmail,
    subject: `Overstay Alert: ${booking.code} (${unit?.unitNumber || booking.unitNumber || "Unit"})`,
    title: "Guest Overstay Alert",
    message: `Booking ${booking.code} is still checked in past its scheduled check-out (${booking.checkOut} ${property?.checkOutTime || "11:00"}).`,
    statusLabel: "Checked In (Past Check-Out)",
  });

const sendBookingNoShowAlertEmail = ({ booking, unit, property, adminEmail }) =>
  sendAdminBookingAlertEmail({
    booking,
    unit,
    property,
    adminEmail,
    subject: `No-Show Alert: ${booking.code} (${unit?.unitNumber || booking.unitNumber || "Unit"})`,
    title: "Confirmed Booking No-Show Alert",
    message: `Booking ${booking.code} remained confirmed without check-in past check-out time and grace period.`,
    statusLabel: "Confirmed (No Check-In Recorded)",
  });

const sendBookingExtensionRequestedEmail = async ({
  booking,
  extension,
  unit,
  property,
}) => {
  const unitLabel = unit?.unitNumber || booking.unitNumber || "";
  const currency = booking.pricing?.currency || property?.currency || "BDT";
  const bookingUrl = buildBookingEmailUrl(booking.code);

  if (booking.guest?.email) {
    await mailService.sendNoticeEmail({
      email: booking.guest.email,
      subject: `Extension Requested — ${booking.code}`,
      title: "Stay Extension Pending Payment",
      message: `Hello ${booking.guest.name}, we are holding Unit ${unitLabel} from ${extension.fromDate} to ${extension.toDate} (${extension.nights} extra night(s)). Complete payment before your hold expires to confirm the extension.`,
      details: {
        "Booking Code": booking.code,
        Unit: unitLabel,
        "Extended Dates": `${extension.fromDate} -> ${extension.toDate}`,
        "Extra Nights": String(extension.nights),
        "Amount Due": formatMoney(extension.amountDue, currency),
        "New Total": formatMoney(extension.newTotal, currency),
        "Hold Expires": extension.expiresAt
          ? new Date(extension.expiresAt).toUTCString()
          : "N/A",
      },
      actionUrl: bookingUrl,
      actionLabel: "Pay & Confirm Extension",
    });
  }

  const adminEmail = getAdminNotifyEmail(property);
  if (adminEmail) {
    await mailService.sendNoticeEmail({
      email: adminEmail,
      subject: `Extension Requested: ${booking.code} (${unitLabel || "Unit"})`,
      title: "Guest Requested Stay Extension",
      message: `${booking.guest.name} requested to extend ${booking.code} (${unitLabel}) to ${extension.toDate}.`,
      details: {
        "Booking Code": booking.code,
        Guest: `${booking.guest.name} (${booking.guest.phone})`,
        Unit: unitLabel,
        "Extended Dates": `${extension.fromDate} -> ${extension.toDate}`,
        "Amount Due": formatMoney(extension.amountDue, currency),
      },
    });
  }
};

const sendBookingExtensionConfirmedEmail = async ({
  booking,
  extension,
  unit,
  payment,
  property,
}) => {
  const unitLabel = unit?.unitNumber || booking.unitNumber || "";
  const currency = booking.pricing?.currency || property?.currency || "BDT";
  const bookingUrl = buildBookingEmailUrl(booking.code);

  if (booking.guest?.email) {
    await mailService.sendNoticeEmail({
      email: booking.guest.email,
      subject: `Stay Extended & Confirmed — ${booking.code}`,
      title: "Stay Extension Confirmed",
      message: `Hello ${booking.guest.name}! Your extension for ${booking.code} (${unitLabel}) has been confirmed. Your updated check-out date is ${booking.checkOut}.`,
      details: {
        "Booking Code": booking.code,
        Unit: unitLabel,
        "Check-In": booking.checkIn,
        "Updated Check-Out": booking.checkOut,
        "Total Nights": String(booking.nights),
        "Extension Amount": formatMoney(extension?.amountDue ?? payment?.amount ?? 0, currency),
        "Updated Total": formatMoney(booking.pricing?.total, currency),
        "Transaction ID": payment?.tranId || extension?.paymentMethod || "Confirmed",
      },
      actionUrl: bookingUrl,
      actionLabel: "View Updated Booking",
    });
  }

  const adminEmail = getAdminNotifyEmail(property);
  if (adminEmail) {
    await mailService.sendNoticeEmail({
      email: adminEmail,
      subject: `Extension Confirmed: ${booking.code} (${unitLabel || "Unit"})`,
      title: "Stay Extension Confirmed",
      message: `Booking ${booking.code} (${unitLabel}) has been extended through ${booking.checkOut}.`,
      details: {
        "Booking Code": booking.code,
        Guest: `${booking.guest.name} (${booking.guest.phone})`,
        Unit: unitLabel,
        "Updated Check-Out": booking.checkOut,
        "Updated Total": formatMoney(booking.pricing?.total, currency),
      },
    });
  }
};

module.exports = {
  sendBookingSubmittedEmails,
  sendBookingApprovedEmail,
  sendBookingRejectedEmail,
  sendBookingPaymentReceiptEmail,
  sendBookingCheckOutReminderEmail,
  sendBookingCancelledOrExpiredEmail,
  sendBookingOverstayAlertEmail,
  sendBookingNoShowAlertEmail,
  sendBookingExtensionRequestedEmail,
  sendBookingExtensionConfirmedEmail,
};
