const express = require("express");
const router = express.Router();

const { getAdminBookings } = require("../../controllers/bookings/getAdminBookings");
const { getAdminBookingStats } = require("../../controllers/bookings/getAdminBookingStats");
const { getAttentionBookings } = require("../../controllers/bookings/getAttentionBookings");
const { getAdminBookingById } = require("../../controllers/bookings/getAdminBookingById");
const { getAdminBookingInvoice } = require("../../controllers/bookings/getAdminBookingInvoice");
const { getAdminBookingPayments } = require("../../controllers/bookings/getAdminBookingPayments");
const { approveBooking } = require("../../controllers/bookings/approveBooking");
const { rejectBooking } = require("../../controllers/bookings/rejectBooking");
const { adminCancelBooking } = require("../../controllers/bookings/adminCancelBooking");
const { deleteAdminBooking } = require("../../controllers/bookings/deleteAdminBooking");
const { checkInBooking } = require("../../controllers/bookings/checkInBooking");
const { checkOutBooking } = require("../../controllers/bookings/checkOutBooking");
const { markBookingPaid } = require("../../controllers/bookings/markBookingPaid");
const { adminExtendBooking } = require("../../controllers/bookings/adminExtendBooking");
const { createAdminBooking } = require("../../controllers/bookings/createAdminBooking");
const { createMaintenanceBlock } = require("../../controllers/bookings/createMaintenanceBlock");
const { removeMaintenanceBlock } = require("../../controllers/bookings/removeMaintenanceBlock");
const { getAdminCalendar } = require("../../controllers/bookings/getAdminCalendar");
const { getContactMessages } = require("../../controllers/contact/getContactMessages");
const { updateContactMessage } = require("../../controllers/contact/updateContactMessage");
const { getAccountStay } = require("../../controllers/account/getAccountStay");
const { authMiddleware } = require("../../middlewares/authMiddleware");
const { checkActive } = require("../../middlewares/checkActive");
const { adminOnly } = require("../../middlewares/adminOnly");

const requireAdmin = [authMiddleware, checkActive, adminOnly];

// Customer account stay summary
router.get("/account/stay", authMiddleware, checkActive, getAccountStay);

// Bookings management (keep /stats and /attention before /:id)
router.get("/admin/bookings", ...requireAdmin, getAdminBookings);
router.get("/admin/bookings/stats", ...requireAdmin, getAdminBookingStats);
router.get("/admin/bookings/attention", ...requireAdmin, getAttentionBookings);
router.get("/bookings/attention", ...requireAdmin, getAttentionBookings);
router.get("/admin/booking-payments", ...requireAdmin, getAdminBookingPayments);
router.post("/admin/bookings", ...requireAdmin, createAdminBooking);
router.get("/admin/bookings/:id", ...requireAdmin, getAdminBookingById);
router.delete("/admin/bookings/:id", ...requireAdmin, deleteAdminBooking);
router.get("/admin/bookings/:id/invoice", ...requireAdmin, getAdminBookingInvoice);
router.patch("/admin/bookings/:id/approve", ...requireAdmin, approveBooking);
router.patch("/admin/bookings/:id/reject", ...requireAdmin, rejectBooking);
router.patch("/admin/bookings/:id/cancel", ...requireAdmin, adminCancelBooking);
router.patch("/admin/bookings/:id/check-in", ...requireAdmin, checkInBooking);
router.patch("/admin/bookings/:id/check-out", ...requireAdmin, checkOutBooking);
router.patch("/admin/bookings/:id/mark-paid", ...requireAdmin, markBookingPaid);
router.post("/admin/bookings/:id/extend", ...requireAdmin, adminExtendBooking);
router.post("/bookings/:id/extend", ...requireAdmin, adminExtendBooking);

// Maintenance blocks & building calendar
router.post("/admin/blocks", ...requireAdmin, createMaintenanceBlock);
router.delete("/admin/blocks", ...requireAdmin, removeMaintenanceBlock);
router.delete("/admin/blocks/:id", ...requireAdmin, removeMaintenanceBlock);
router.get("/admin/calendar", ...requireAdmin, getAdminCalendar);

// Contact messages
router.get("/admin/contact-messages", ...requireAdmin, getContactMessages);
router.patch("/admin/contact-messages/:id", ...requireAdmin, updateContactMessage);

module.exports = router;
