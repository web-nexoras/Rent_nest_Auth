const contactMessageSchema = require("../../models/contactMessageSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { isStrictGuestEmail, isValidGuestPhone } = require("../../helpers/booking/guestValidation");

// POST /api/v1/public/contact
const submitContactMessage = asyncHandler(async (req, res) => {
  const { name, email, phone = "", subject, message } = req.body || {};

  const cleanName = typeof name === "string" ? name.trim() : "";
  const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const cleanPhone = typeof phone === "string" ? phone.trim() : "";
  const cleanSubject = typeof subject === "string" ? subject.trim() : "";
  const cleanMessage = typeof message === "string" ? message.trim() : "";

  if (!cleanName || cleanName.length < 2) {
    return res.status(400).json({ success: false, message: "Name is required" });
  }
  if (!cleanEmail || !isStrictGuestEmail(cleanEmail)) {
    return res.status(400).json({
      success: false,
      message: "Please enter a valid real email address (fake or disposable emails are not accepted)",
    });
  }
  if (cleanPhone && !isValidGuestPhone(cleanPhone)) {
    return res.status(400).json({ success: false, message: "Valid phone number is required" });
  }
  if (!cleanSubject || cleanSubject.length < 3) {
    return res.status(400).json({ success: false, message: "Subject is required" });
  }
  if (!cleanMessage || cleanMessage.length < 5) {
    return res.status(400).json({ success: false, message: "Message must be at least 5 characters" });
  }

  const property = await getOrInitProperty();
  const doc = await contactMessageSchema.create({
    property: property._id,
    name: cleanName,
    email: cleanEmail,
    phone: cleanPhone,
    subject: cleanSubject,
    message: cleanMessage,
    status: "new",
  });

  return res.status(201).json({
    success: true,
    message: "Thank you for contacting us. Our team will respond shortly.",
    contactMessage: {
      _id: doc._id,
      status: doc.status,
      createdAt: doc.createdAt,
    },
  });
});

module.exports = { submitContactMessage };
