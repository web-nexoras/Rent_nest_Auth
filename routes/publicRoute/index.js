const express = require("express");
const router = express.Router();

const { getPublicProperty } = require("../../controllers/property/getPublicProperty");
const { getPublicCategories } = require("../../controllers/categories/getPublicCategories");
const { getPublicCategoryBySlug } = require("../../controllers/categories/getPublicCategoryBySlug");
const { getBookingQuote } = require("../../controllers/bookings/getBookingQuote");
const { checkAvailability } = require("../../controllers/bookings/checkAvailability");
const { getPublicUnitCalendar } = require("../../controllers/bookings/getPublicUnitCalendar");
const { createPublicBooking } = require("../../controllers/bookings/createPublicBooking");
const { lookupPublicBooking } = require("../../controllers/bookings/lookupPublicBooking");
const { getPublicBookingStatus } = require("../../controllers/bookings/getPublicBookingStatus");
const { cancelPublicBooking } = require("../../controllers/bookings/cancelPublicBooking");
const { getPublicBookingInvoice } = require("../../controllers/bookings/getPublicBookingInvoice");
const { quoteBookingExtension } = require("../../controllers/bookings/quoteBookingExtension");
const { requestBookingExtension } = require("../../controllers/bookings/requestBookingExtension");
const { initBookingSslPayment } = require("../../controllers/payments/sslcommerz/initBookingSslPayment");
const { completeCustomBookingPayment } = require("../../controllers/payments/completeCustomBookingPayment");
const { initBookingExtensionSslPayment } = require("../../controllers/payments/sslcommerz/initBookingExtensionSslPayment");
const { submitContactMessage } = require("../../controllers/contact/submitContactMessage");
const { getMyBookings } = require("../../controllers/bookings/getMyBookings");
const { authMiddleware } = require("../../middlewares/authMiddleware");
const { checkActive } = require("../../middlewares/checkActive");
const {
  publicLimiter,
  bookingCreateLimiter,
  contactLimiter,
  guestLookupLimiter,
} = require("../../middlewares/rateLimit");
const { cacheGet } = require("../../middlewares/redisCache");

router.use("/public", publicLimiter);

router.get("/public/property", cacheGet("public", 60), getPublicProperty);
router.get("/public/categories", cacheGet("public", 60), getPublicCategories);
router.get("/public/categories/:slug", cacheGet("public", 60), getPublicCategoryBySlug);

// Live availability, booking lifecycle, invoice, payment init & contact endpoints (no response cache)
router.get("/public/availability", checkAvailability);
router.get("/public/units/:id/calendar", getPublicUnitCalendar);
router.post("/public/quote", getBookingQuote);
router.post("/public/bookings", bookingCreateLimiter, createPublicBooking);
router.post("/public/bookings/lookup", guestLookupLimiter, lookupPublicBooking);
router.get("/public/bookings/:code/status", guestLookupLimiter, getPublicBookingStatus);
router.post("/public/bookings/:code/cancel", guestLookupLimiter, cancelPublicBooking);
router.post("/public/bookings/:code/pay", guestLookupLimiter, initBookingSslPayment);
router.post("/public/bookings/:code/pay-direct", guestLookupLimiter, completeCustomBookingPayment);
router.post("/public/bookings/:code/extend/quote", guestLookupLimiter, quoteBookingExtension);
router.post("/public/bookings/:code/extend", guestLookupLimiter, requestBookingExtension);
router.post(
  "/public/bookings/:code/extensions/:extensionId/pay",
  guestLookupLimiter,
  initBookingExtensionSslPayment,
);
router.get("/public/bookings/:code/invoice", guestLookupLimiter, getPublicBookingInvoice);
router.get("/public/my-bookings", authMiddleware, checkActive, getMyBookings);
router.post("/public/contact", contactLimiter, submitContactMessage);

module.exports = router;
