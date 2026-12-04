const nodemailer = require("nodemailer");
const { emailTemp, emailText } = require("./emailTemp.js");

const getSenderDetails = () => {
  const mailFrom = (process.env.MAIL_FROM || "").trim();
  const formattedSender = mailFrom.match(/^(?:\"([^\"]+)\"|'([^']+)'|([^<]+))\s*<([^>]+)>$/);
  const senderEmail = (
    formattedSender?.[4] ||
    process.env.SMTP_USER ||
    process.env.EMAIL_USER ||
    process.env.EMAIL_FROM ||
    process.env.SENDER_EMAIL ||
    ""
  ).trim();
  const senderName = (
    formattedSender?.[1] ||
    formattedSender?.[2] ||
    formattedSender?.[3] ||
    process.env.EMAIL_FROM_NAME ||
    "Rent Nest"
  ).trim();
  return { senderEmail, senderName };
};

const sendViaSmtp = async ({ recipient, subject, htmlContent, textContent }) => {
  const smtpUser = (process.env.SMTP_USER || process.env.EMAIL_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || process.env.EMAIL_PASS || "").trim();
  if (!smtpUser || !smtpPass) return false;

  const { senderEmail, senderName } = getSenderDetails();
  // Match authenticated SMTP user when sending via Gmail to pass SPF/DKIM alignment
  const fromAddress = smtpUser.includes("@") ? smtpUser : senderEmail;
  const port = Number(process.env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port,
    secure: port === 465,
    auth: {
      user: smtpUser,
      pass: smtpPass,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 10000,
  });

  await transporter.sendMail({
    from: `"${senderName}" <${fromAddress}>`,
    replyTo: senderEmail || fromAddress,
    to: recipient,
    subject,
    text: textContent,
    html: htmlContent,
    headers: {
      "X-Entity-Ref-ID": `rentnest-${Date.now()}`,
    },
  });

  return true;
};

const sendViaResend = async ({ recipient, subject, htmlContent, textContent }) => {
  const resendApiKey = (process.env.RESEND_API_KEY || "").trim();
  if (!resendApiKey) return false;
  const { senderName, senderEmail } = getSenderDetails();

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: `${senderName} <onboarding@resend.dev>`,
      reply_to: senderEmail || undefined,
      to: [recipient],
      subject,
      text: textContent,
      html: htmlContent,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Resend error (${response.status}): ${errorText}`);
  }

  return true;
};

const sendViaBrevo = async ({ recipient, subject, htmlContent, textContent }) => {
  const brevoApiKey = (process.env.BREVO_API_KEY || "").trim();
  const { senderEmail, senderName } = getSenderDetails();
  if (!brevoApiKey || !senderEmail) return false;

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      accept: "application/json",
      "api-key": brevoApiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      replyTo: { name: senderName, email: senderEmail },
      to: [{ email: recipient }],
      subject,
      textContent,
      htmlContent,
    }),
  });

  if (!response.ok) {
    const responseBody = await response.text();
    if (responseBody.includes("unauthorised_ips") || responseBody.includes("unrecognised IP address")) {
      console.error(
        "[Brevo IP Restriction] Brevo rejected request because IP is not whitelisted. Please disable IP restriction at: https://app.brevo.com/security/authorised_ips"
      );
    }
    throw new Error(`Brevo API error (${response.status}): ${responseBody}`);
  }

  return true;
};

const sendEmail = async ({ email, subject, otp, resetLink, title, message, details, actionUrl, actionLabel }) => {
  const notifyEmail = (process.env.NOTIFY_EMAIL || "").trim();
  const recipient = (email || notifyEmail).trim();
  if (!recipient) throw new Error("Email recipient is required");

  const htmlContent = emailTemp({ otp, resetLink, title, message, details, actionUrl, actionLabel });
  const textContent = emailText({ otp, resetLink, title, message, details, actionUrl, actionLabel });

  if (process.env.NODE_ENV === "test" && process.env.ENABLE_TEST_EMAIL !== "true") {
    return true;
  }

  let sent = false;
  let lastError = null;

  // 1. Try Resend if configured
  try {
    sent = await sendViaResend({ recipient, subject, htmlContent, textContent });
    if (sent) {
      console.log(`[Rent Nest Email] Delivered via Resend to ${recipient}`);
      if (otp) console.log(`[Rent Nest Verification OTP] Code for ${recipient}: ${otp}`);
      return true;
    }
  } catch (resendErr) {
    console.warn(`[Rent Nest Email] Resend failed: ${resendErr.message}`);
    lastError = resendErr;
  }

  // 2. Try Gmail / SMTP
  try {
    sent = await sendViaSmtp({ recipient, subject, htmlContent, textContent });
    if (sent) {
      console.log(`[Rent Nest Email] Delivered via SMTP to ${recipient}`);
      if (otp) console.log(`[Rent Nest Verification OTP] Code for ${recipient}: ${otp}`);
      return true;
    }
  } catch (smtpErr) {
    console.warn(`[Rent Nest Email] SMTP send failed: ${smtpErr.message}. Trying Brevo fallback...`);
    lastError = smtpErr;
  }

  // 3. Try Brevo as fallback
  try {
    sent = await sendViaBrevo({ recipient, subject, htmlContent, textContent });
    if (sent) {
      console.log(`[Rent Nest Email] Delivered via Brevo to ${recipient}`);
      if (otp) console.log(`[Rent Nest Verification OTP] Code for ${recipient}: ${otp}`);
      return true;
    }
  } catch (brevoErr) {
    console.error(`[Rent Nest Email] Brevo send failed: ${brevoErr.message}`);
    lastError = brevoErr;
  }

  if (otp) {
    console.log(`[Rent Nest Verification OTP fallback log] Code for ${recipient}: ${otp}`);
  }

  if (!sent) {
    throw new Error(
      lastError?.message || "Failed to deliver email: check SMTP and Brevo credentials"
    );
  }

  return true;
};

const mailSender = async ({ email, subject, otp, resetLink }) => {
  await sendEmail({ email, subject, otp, resetLink });
};

const sendNoticeEmail = async ({ email, subject, title, message, details, actionUrl, actionLabel }) => {
  try {
    await sendEmail({ email, subject, title, message, details, actionUrl, actionLabel });
    return true;
  } catch (err) {
    console.error("[Rent Nest Notice Email Error]:", err.message);
    return false;
  }
};

module.exports = {
  mailSender,
  sendNoticeEmail,
};
