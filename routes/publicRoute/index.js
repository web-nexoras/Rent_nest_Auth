const express = require("express");
const router = express.Router();

const { getPublicProperty } = require("../../controllers/property/propertyController");
const {
  getPublicCategories,
  getPublicCategoryBySlug,
} = require("../../controllers/categories/categoryController");
const { getBookingQuote } = require("../../controllers/bookings/quoteController");
const { publicLimiter } = require("../../middlewares/rateLimit");
const { cacheGet } = require("../../middlewares/redisCache");

router.use("/public", publicLimiter);

router.get("/public/property", cacheGet("public", 60), getPublicProperty);
router.get("/public/categories", cacheGet("public", 60), getPublicCategories);
router.get("/public/categories/:slug", cacheGet("public", 60), getPublicCategoryBySlug);
router.post("/public/quote", getBookingQuote);

module.exports = router;
