const express = require("express");
const router = express.Router();

const {
  getAdminDashboardStats,
} = require("../../controllers/dashboard/admin/dashboardStats");
const { adminOnly } = require("../../middlewares/adminOnly");
const { cacheGet } = require("../../middlewares/redisCache");

router.get("/", adminOnly, cacheGet("admin", 20), getAdminDashboardStats);

module.exports = router;
