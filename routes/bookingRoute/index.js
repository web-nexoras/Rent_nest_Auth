const express = require("express");
const router = express.Router();

const {
  getAdminBookings,
  getAdminBookingStats,
  getAdminBookingById,
  approveBooking,
  rejectBooking,
  adminCancelBooking,
  checkInBooking,
  checkOutBooking,
  markBookingPaid,
  createAdminBooking,
  createMaintenanceBlock,
  removeMaintenanceBlock,
  getAdminCalendar,
  getContactMessages,
  updateContactMessage,
} = require("../../controllers/bookings/adminBookingController");
const { getAdminBookingInvoice } = require("../../controllers/bookings/invoiceController");
const { authMiddleware } = require("../../middlewares/authMiddleware");
const { checkActive } = require("../../middlewares/checkActive");
const { adminOnly } = require("../../middlewares/adminOnly");

const requireAdmin = [authMiddleware, checkActive, adminOnly];

// Bookings management (keep /stats before /:id)
router.get("/admin/bookings", ...requireAdmin, getAdminBookings);
router.get("/admin/bookings/stats", ...requireAdmin, getAdminBookingStats);
router.post("/admin/bookings", ...requireAdmin, createAdminBooking);
router.get("/admin/bookings/:id", ...requireAdmin, getAdminBookingById);
router.get("/admin/bookings/:id/invoice", ...requireAdmin, getAdminBookingInvoice);
router.patch("/admin/bookings/:id/approve", ...requireAdmin, approveBooking);
router.patch("/admin/bookings/:id/reject", ...requireAdmin, rejectBooking);
router.patch("/admin/bookings/:id/cancel", ...requireAdmin, adminCancelBooking);
router.patch("/admin/bookings/:id/check-in", ...requireAdmin, checkInBooking);
router.patch("/admin/bookings/:id/check-out", ...requireAdmin, checkOutBooking);
router.patch("/admin/bookings/:id/mark-paid", ...requireAdmin, markBookingPaid);

// Maintenance blocks & building calendar
router.post("/admin/blocks", ...requireAdmin, createMaintenanceBlock);
router.delete("/admin/blocks", ...requireAdmin, removeMaintenanceBlock);
router.delete("/admin/blocks/:id", ...requireAdmin, removeMaintenanceBlock);
router.get("/admin/calendar", ...requireAdmin, getAdminCalendar);

// Contact messages
router.get("/admin/contact-messages", ...requireAdmin, getContactMessages);
router.patch("/admin/contact-messages/:id", ...requireAdmin, updateContactMessage);

module.exports = router;
