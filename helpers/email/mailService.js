const nodemailer = require("nodemailer");
const { emailTemp, emailText } = require("./emailTemp.js");
const { getCachedPropertyContact } = require("../property/propertyService");

const VALID_PROVIDERS = ["resend", "brevo", "smtp"];
const DEFAULT_PROVIDER_ORDER = "resend,brevo,smtp";
const FETCH_TIMEOUT_MS = 8000;
const SMTP_TIMEOUT_MS = 4000;

const warnedUnknownOrders = new Set();

const sanitizeLogReason = (value) => {
  let msg = String(value || "Unknown error").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  const secrets = [
    process.env.BREVO_API_KEY,
    process.env.RESEND_API_KEY,
    process.env.SMTP_PASS,
    process.env.EMAIL_PASS,
  ];
  for (const secret of secrets) {
    if (secret && secret.trim()) {
      msg = msg.split(secret.trim()).join("[REDACTED]");
    }
  }
  return msg.length > 240 ? `${msg.slice(0, 237)}...` : msg;
};

const parseProviderOrder = (rawOrder, warnOnUnknown = false) => {
  const source = typeof rawOrder === "string" && rawOrder.trim() ? rawOrder : DEFAULT_PROVIDER_ORDER;
  const tokens = source
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

  const providers = [];
  const unknown = [];

  for (const name of tokens) {
    if (VALID_PROVIDERS.includes(name)) {
      if (!providers.includes(name)) providers.push(name);
    } else if (!unknown.includes(name)) {
      unknown.push(name);
    }
  }

  if (warnOnUnknown && unknown.length > 0) {
    const warnKey = `${source}=>${unknown.join(",")}`;
    if (!warnedUnknownOrders.has(warnKey)) {
      warnedUnknownOrders.add(warnKey);
      console.warn(
        `[Rent Nest Email] Ignoring unknown provider(s) in MAIL_PROVIDER_ORDER: ${unknown.join(", ")}`,
      );
    }
  }

  return providers;
};

// Parse configured MAIL_PROVIDER_ORDER once at startup to surface unknown names immediately
parseProviderOrder(process.env.MAIL_PROVIDER_ORDER, true);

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

const fetchWithTimeout = async (url, options, providerName) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(new Error(`${providerName} request timed out after ${FETCH_TIMEOUT_MS}ms`));
  }, FETCH_TIMEOUT_MS);
  if (typeof timeoutId.unref === "function") timeoutId.unref();

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === "AbortError" || controller.signal.aborted) {
      const reason = controller.signal.reason;
      if (reason instanceof Error) throw reason;
      throw new Error(`${providerName} request timed out after ${FETCH_TIMEOUT_MS}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
};

const extractApiErrorDetail = async (response) => {
  try {
    const raw = await response.text();
    if (!raw) return `HTTP ${response.status}`;
    if (raw.includes("unauthorised_ips") || raw.includes("unrecognised IP address")) {
      return `HTTP ${response.status} (unauthorised IP - check Brevo authorised IPs)`;
    }
    try {
      const parsed = JSON.parse(raw);
      return sanitizeLogReason(parsed?.message || parsed?.error || parsed?.code || raw);
    } catch {
      return sanitizeLogReason(raw);
    }
  } catch {
    return `HTTP ${response.status}`;
  }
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
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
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

  const response = await fetchWithTimeout(
    "https://api.resend.com/emails",
    {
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
    },
    "resend",
  );

  if (!response.ok) {
    const detail = await extractApiErrorDetail(response);
    throw new Error(`Resend error (${response.status}): ${detail}`);
  }

  return true;
};

const sendViaBrevo = async ({ recipient, subject, htmlContent, textContent }) => {
  const brevoApiKey = (process.env.BREVO_API_KEY || "").trim();
  const { senderEmail, senderName } = getSenderDetails();
  if (!brevoApiKey || !senderEmail) return false;

  const response = await fetchWithTimeout(
    "https://api.brevo.com/v3/smtp/email",
    {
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
    },
    "brevo",
  );

  if (!response.ok) {
    const detail = await extractApiErrorDetail(response);
    throw new Error(`Brevo API error (${response.status}): ${detail}`);
  }

  return true;
};

const PROVIDERS = {
  resend: sendViaResend,
  brevo: sendViaBrevo,
  smtp: sendViaSmtp,
};

const sendEmail = async ({ email, subject, otp, resetLink, title, message, details, actionUrl, actionLabel }) => {
  const notifyEmail = (process.env.NOTIFY_EMAIL || "").trim();
  const recipient = (email || notifyEmail).trim();
  if (!recipient) throw new Error("Email recipient is required");

  const propertyInfo = await getCachedPropertyContact().catch(() => null);
  const htmlContent = emailTemp({
    otp,
    resetLink,
    title,
    message,
    details,
    actionUrl,
    actionLabel,
    property: propertyInfo,
  });
  const textContent = emailText({
    otp,
    resetLink,
    title,
    message,
    details,
    actionUrl,
    property: propertyInfo,
  });

  if (process.env.NODE_ENV === "test" && process.env.ENABLE_TEST_EMAIL !== "true") {
    return true;
  }

  const providerOrder = parseProviderOrder(process.env.MAIL_PROVIDER_ORDER, true);
  let lastError = null;

  for (const providerName of providerOrder) {
    const deliver = PROVIDERS[providerName];
    if (!deliver) continue;

    try {
      const sent = await deliver({ recipient, subject, htmlContent, textContent });
      if (sent) {
        console.log(`[Rent Nest Email] ${providerName}: success (${recipient})`);
        if (otp && process.env.NODE_ENV !== "production") {
          console.log(`[Rent Nest Verification OTP] Code for ${recipient}: ${otp}`);
        }
        return true;
      }
    } catch (err) {
      lastError = err;
      console.warn(`[Rent Nest Email] ${providerName}: failed (${sanitizeLogReason(err.message)})`);
    }
  }

  if (otp && process.env.NODE_ENV !== "production") {
    console.log(`[Rent Nest Verification OTP fallback log] Code for ${recipient}: ${otp}`);
  }

  throw new Error(
    sanitizeLogReason(lastError?.message || "Failed to deliver email: no email provider succeeded"),
  );
};

const mailSender = async ({ email, subject, otp, resetLink }) => {
  await sendEmail({ email, subject, otp, resetLink });
};

const sendNoticeEmail = async ({ email, subject, title, message, details, actionUrl, actionLabel }) => {
  try {
    await sendEmail({ email, subject, title, message, details, actionUrl, actionLabel });
    return true;
  } catch (err) {
    console.error(`[Rent Nest Notice Email Error]: ${sanitizeLogReason(err.message)}`);
    return false;
  }
};

module.exports = {
  mailSender,
  sendNoticeEmail,
};
