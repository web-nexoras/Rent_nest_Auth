const express = require("express");
const router = express.Router();

const { getPublicProperty } = require("../../controllers/property/propertyController");
const {
  getPublicCategories,
  getPublicCategoryBySlug,
} = require("../../controllers/categories/categoryController");
const { getBookingQuote } = require("../../controllers/bookings/quoteController");
const {
  checkAvailability,
  getPublicUnitCalendar,
  createPublicBooking,
  lookupPublicBooking,
  cancelPublicBooking,
} = require("../../controllers/bookings/publicBookingController");
const { getPublicBookingInvoice } = require("../../controllers/bookings/invoiceController");
const {
  initBookingSslPayment,
} = require("../../controllers/payments/sslcommerz/bookingPaymentController");
const { submitContactMessage } = require("../../controllers/public/contactController");
const { publicLimiter } = require("../../middlewares/rateLimit");
const { cacheGet } = require("../../middlewares/redisCache");

router.use("/public", publicLimiter);

router.get("/public/property", cacheGet("public", 60), getPublicProperty);
router.get("/public/categories", cacheGet("public", 60), getPublicCategories);
router.get("/public/categories/:slug", cacheGet("public", 60), getPublicCategoryBySlug);

// Live availability, booking lifecycle, invoice, payment init & contact endpoints (no response cache)
router.get("/public/availability", checkAvailability);
router.get("/public/units/:id/calendar", getPublicUnitCalendar);
router.post("/public/quote", getBookingQuote);
router.post("/public/bookings", createPublicBooking);
router.post("/public/bookings/lookup", lookupPublicBooking);
router.post("/public/bookings/:code/cancel", cancelPublicBooking);
router.post("/public/bookings/:code/pay", initBookingSslPayment);
router.get("/public/bookings/:code/invoice", getPublicBookingInvoice);
router.post("/public/contact", submitContactMessage);

module.exports = router;
