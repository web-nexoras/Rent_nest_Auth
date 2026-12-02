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
} = require("../../controllers/bookings/publicBookingController");
const { publicLimiter } = require("../../middlewares/rateLimit");
const { cacheGet } = require("../../middlewares/redisCache");

router.use("/public", publicLimiter);

router.get("/public/property", cacheGet("public", 60), getPublicProperty);
router.get("/public/categories", cacheGet("public", 60), getPublicCategories);
router.get("/public/categories/:slug", cacheGet("public", 60), getPublicCategoryBySlug);

// Live availability & booking endpoints (no response cache)
router.get("/public/availability", checkAvailability);
router.get("/public/units/:id/calendar", getPublicUnitCalendar);
router.post("/public/quote", getBookingQuote);
router.post("/public/bookings", createPublicBooking);

module.exports = router;
