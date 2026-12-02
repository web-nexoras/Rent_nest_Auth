const express = require("express");
const router = express.Router();

const { getAdminProperty } = require("../../controllers/property/getAdminProperty");
const { updateProperty } = require("../../controllers/property/updateProperty");
const { authMiddleware } = require("../../middlewares/authMiddleware");
const { checkActive } = require("../../middlewares/checkActive");
const { adminOnly } = require("../../middlewares/adminOnly");
const { cacheGet, clearCacheOnSuccess } = require("../../middlewares/redisCache");

const clearPropertyCache = clearCacheOnSuccess("public", "property", "admin");

router.use("/admin/property", authMiddleware, checkActive, adminOnly);

router.get("/admin/property", cacheGet("property", 30), getAdminProperty);
router.patch("/admin/property", clearPropertyCache, updateProperty);

module.exports = router;
