const express = require("express");
const router = express.Router();

const {
  getAdminProperty,
  updateProperty,
} = require("../../controllers/property/propertyController");
const { authMiddleware } = require("../../middlewares/authMiddleware");
const { checkActive } = require("../../middlewares/checkActive");
const { adminOnly } = require("../../middlewares/adminOnly");
const { cacheGet, clearCacheOnSuccess } = require("../../middlewares/redisCache");

const clearPropertyCache = clearCacheOnSuccess("public", "property", "admin");

router.use("/admin/property", authMiddleware, checkActive, adminOnly);

router.get("/admin/property", cacheGet("property", 30), getAdminProperty);
router.patch("/admin/property", clearPropertyCache, updateProperty);

module.exports = router;
