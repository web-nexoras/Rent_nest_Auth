const escapeHtml = (value = "") =>
  String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);

const buildFooterData = (property = null) => {
  const brandName = String(property?.name || "").trim() || "Rent Nest";
  const contact = property?.contact || {};
  const locationParts = [contact.address, contact.city, contact.country]
    .map((v) => String(v || "").trim())
    .filter(Boolean);

  const rawParts = [brandName];
  if (locationParts.length > 0) rawParts.push(locationParts.join(", "));
  if (contact.phone && String(contact.phone).trim()) rawParts.push(String(contact.phone).trim());
  if (
    contact.whatsapp &&
    String(contact.whatsapp).trim() &&
    String(contact.whatsapp).trim() !== String(contact.phone || "").trim()
  ) {
    rawParts.push(`WhatsApp: ${String(contact.whatsapp).trim()}`);
  }
  if (contact.email && String(contact.email).trim()) rawParts.push(String(contact.email).trim());

  const htmlParts = rawParts.map((part) => escapeHtml(part));
  const textLine = rawParts.join(" · ");
  const htmlLine = `&copy; ${new Date().getFullYear()} ${htmlParts.join(" &middot; ")}`;

  return { brandName, textLine, htmlLine };
};

const shell = (preheader, content, property = null) => {
  const { brandName, htmlLine } = buildFooterData(property);
  const safeBrand = escapeHtml(brandName);
  const initial = escapeHtml(brandName.charAt(0).toUpperCase() || "R");

  return `
  <!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <meta name="x-apple-disable-message-reformatting">
      <title>${safeBrand}</title>
    </head>
    <body style="margin:0;padding:0;background:#F4F0E7;color:#141413;font-family:Arial,Helvetica,sans-serif">
      <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(preheader)}</div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#F4F0E7">
        <tr>
          <td align="center" style="padding:36px 14px">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:560px">
              <tr>
                <td style="padding:0 10px 12px">
                  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#141413;border-radius:20px 20px 0 0">
                    <tr>
                      <td style="padding:24px 28px">
                        <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                          <tr>
                            <td valign="middle" align="center" style="width:42px;height:42px;border-radius:14px;background:#D4AF37;color:#141413;font-size:20px;font-weight:bold">${initial}</td>
                            <td valign="middle" style="padding-left:12px;color:#F5F0E6;font-size:20px;font-weight:bold;letter-spacing:.2px">${safeBrand}<span style="display:block;padding-top:4px;color:#D4AF37;font-size:10px;font-weight:normal;letter-spacing:2px;text-transform:uppercase">Property Portal</span></td>
                          </tr>
                        </table>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
              <tr>
                <td style="padding:0 10px">
                  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#FFFFFF;border:1px solid #E5DEC9;border-radius:20px;box-shadow:0 14px 30px rgba(20,20,19,.08)">
                    <tr><td style="height:4px;background:linear-gradient(90deg,#C59B27,#D4AF37)"></td></tr>
                    <tr><td style="padding:36px 32px 32px">${content}</td></tr>
                  </table>
                </td>
              </tr>
              <tr>
                <td align="center" style="padding:22px 20px 0;color:#81796D;font-size:11px;line-height:1.7">${htmlLine}</td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
  </html>
`;
};

const emailTemp = ({ otp, resetLink, title, message, details, actionUrl, actionLabel, property }) => {
  const { brandName } = buildFooterData(property);
  const safeBrand = escapeHtml(brandName);

  if (resetLink) {
    const content = `
      <div style="display:inline-block;padding:8px 12px;border:1px solid #E5DEC9;border-radius:999px;background:#FAF7F2;color:#8A6B1E;font-size:10px;font-weight:bold;letter-spacing:1.4px;text-transform:uppercase">Account Security</div>
      <h1 style="margin:20px 0 10px;color:#141413;font-size:26px;line-height:1.3">Reset your password</h1>
      <p style="margin:0;color:#6E675F;font-size:14px;line-height:1.8">We received a request to reset your ${safeBrand} password. Use the button below to choose a new password.</p>
      <p style="margin:28px 0;text-align:center"><a href="${escapeHtml(resetLink)}" style="display:inline-block;padding:14px 26px;border-radius:12px;background:#D4AF37;color:#141413;font-size:14px;font-weight:bold;text-decoration:none">Reset Password</a></p>
      <p style="margin:0;color:#81796D;font-size:12px;line-height:1.7">This link expires in <strong style="color:#141413">15 minutes</strong>. If you did not request a reset, you can ignore this email.</p>
    `;
    return shell(`Reset your ${brandName} password. This link expires in 15 minutes.`, content, property);
  }

  if (title) {
    const rows = details
      ? Object.entries(details)
          .filter(([, value]) => value !== undefined && value !== null && value !== "")
          .map(
            ([key, value]) =>
              `<tr><td style="padding:11px 8px;border-bottom:1px solid #EEE9DD;color:#6E675F;font-size:13px">${escapeHtml(key)}</td><td align="right" style="padding:11px 8px;border-bottom:1px solid #EEE9DD;color:#141413;font-size:13px;font-weight:bold">${escapeHtml(value)}</td></tr>`,
          )
          .join("")
      : "";
    const cta = actionUrl
      ? `<p style="margin:26px 0 6px;text-align:center"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:14px 26px;border-radius:12px;background:#D4AF37;color:#141413;font-size:14px;font-weight:bold;text-decoration:none">${escapeHtml(actionLabel || "View Booking")}</a></p>`
      : "";
    const content = `
      <div style="display:inline-block;padding:8px 12px;border:1px solid #E5DEC9;border-radius:999px;background:#FAF7F2;color:#8A6B1E;font-size:10px;font-weight:bold;letter-spacing:1.4px;text-transform:uppercase">${safeBrand} Update</div>
      <h1 style="margin:20px 0 10px;color:#141413;font-size:24px;line-height:1.3">${escapeHtml(title)}</h1>
      <p style="margin:0;color:#6E675F;font-size:14px;line-height:1.8">${escapeHtml(message)}</p>
      ${rows ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:22px;border-collapse:collapse">${rows}</table>` : ""}
      ${cta}
    `;
    return shell(title, content, property);
  }

  const safeOtp = escapeHtml(otp);
  const content = `
    <div style="display:inline-block;padding:8px 12px;border:1px solid #E5DEC9;border-radius:999px;background:#FAF7F2;color:#8A6B1E;font-size:10px;font-weight:bold;letter-spacing:1.4px;text-transform:uppercase">Email Verification</div>
    <h1 style="margin:20px 0 10px;color:#141413;font-size:26px;line-height:1.3">Your verification code</h1>
    <p style="margin:0;color:#6E675F;font-size:14px;line-height:1.8">Enter this one-time code to verify your email and continue creating your ${safeBrand} account.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:26px auto 22px"><tr><td style="padding:5px;border-radius:16px;background:#F4E9C6"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-radius:12px;background:#FFFCF4"><tr><td align="center" style="padding:19px 25px 21px;color:#8A6B1E;font-size:36px;line-height:1;font-weight:bold;letter-spacing:11px;font-family:Arial,Helvetica,sans-serif">${safeOtp}</td></tr></table></td></tr></table>
    <p style="margin:0;color:#6E675F;text-align:center;font-size:13px;line-height:1.7">This code expires in <strong style="color:#141413">5 minutes</strong>.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:26px"><tr><td style="border-top:1px solid #EEE9DD;font-size:1px;line-height:1px">&nbsp;</td></tr></table>
    <p style="margin:18px 0 0;color:#81796D;font-size:12px;line-height:1.7">If you did not request this code, you can ignore this email. For your security, never share your code with anyone.</p>
  `;
  return shell(`Your ${brandName} verification code is ${safeOtp}. It expires in 5 minutes.`, content, property);
};

// Plain-text version reduces Gmail spam filtering alongside the HTML version
const emailText = ({ otp, resetLink, title, message, details, actionUrl, property }) => {
  const { brandName, textLine } = buildFooterData(property);

  if (resetLink) {
    return [
      `${brandName} — Reset Your Password`,
      "",
      "Use the link below within 15 minutes to reset your password:",
      resetLink,
      "",
      textLine,
    ]
      .filter((line, idx, arr) => line !== "" || arr[idx - 1] !== "")
      .join("\n");
  }

  if (title) {
    const lines = [`${brandName} Update`, "", title, "", message || ""];
    if (details) {
      lines.push("");
      for (const [key, value] of Object.entries(details)) {
        if (value !== undefined && value !== null && value !== "") {
          lines.push(`${key}: ${value}`);
        }
      }
    }
    if (actionUrl) {
      lines.push("", `View details: ${actionUrl}`);
    }
    lines.push("", textLine);
    return lines.join("\n");
  }

  return [
    `${brandName} — Email Verification`,
    "",
    `Your verification code is: ${otp}`,
    "This code expires in 5 minutes.",
    "",
    "If you did not request this code, please ignore this email.",
    textLine,
  ].join("\n");
};

module.exports = { emailTemp, emailText, buildFooterData };
