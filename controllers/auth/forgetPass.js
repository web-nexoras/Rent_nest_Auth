const authSchema = require("../../models/authSchema");
const {
  isValidEmail,
  generateResetToken,
  hashToken,
} = require("../../helpers/auth/authUtils");
const { mailSender } = require("../../helpers/email/mailService");
const { asyncHandler } = require("../../middlewares/asyncHandler");

const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body || {};

  if (!email || typeof email !== "string") {
    return res.status(400).json({
      success: false,
      message: "Email is required",
    });
  }

  const trimmedEmail = email.trim();
  if (!isValidEmail(trimmedEmail)) {
    return res.status(400).json({
      success: false,
      message: "Invalid email",
    });
  }

  const user = await authSchema.findOne({
    email: trimmedEmail.toLowerCase(),
  });

  // Return generic success response to prevent email enumeration
  if (!user) {
    return res.status(200).json({
      success: true,
      message:
        "If an account with this email exists, a reset link has been sent",
    });
  }

  const resetToken = generateResetToken();

  user.resetPasswordToken = hashToken(resetToken);
  user.resetPasswordExpiry = new Date(Date.now() + 15 * 60 * 1000);

  await user.save({
    validateBeforeSave: false,
  });

  const clientBaseUrl = (process.env.CLIENT_URL || "http://localhost:3000")
    .split(",")[0]
    .trim()
    .replace(/\/+$/, "");
  const resetLink = `${clientBaseUrl}/reset-password/${resetToken}`;

  try {
    await mailSender({
      email: user.email,
      subject: "Rent Nest - Password Reset",
      resetLink,
    });
  } catch (mailError) {
    user.resetPasswordToken = null;
    user.resetPasswordExpiry = null;

    await user.save({
      validateBeforeSave: false,
    });

    console.error("Password reset email failed:", mailError);

    return res.status(500).json({
      success: false,
      message: "Failed to send reset email",
    });
  }

  return res.status(200).json({
    success: true,
    message: "If an account with this email exists, a reset link has been sent",
  });
});

module.exports = {
  forgotPassword,
};
