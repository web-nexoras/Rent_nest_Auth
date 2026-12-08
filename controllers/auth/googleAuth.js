const crypto = require("node:crypto");
const authSchema = require("../../models/authSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const {
  generateAccessToken,
  generateRefreshToken,
} = require("../../helpers/auth/authUtils");
const {
  accessCookieConfig,
  refreshCookieConfig,
} = require("../../helpers/auth/cookies");

const OAUTH_STATE_COOKIE = "g_oauth_state";
const isProd = process.env.NODE_ENV === "production";

const getClientBaseUrl = () => {
  const callbackRaw = (process.env.GOOGLE_CALLBACK_URL || "").trim();
  if (callbackRaw) {
    try {
      return new URL(callbackRaw).origin;
    } catch {
      // fall back to CLIENT_URL
    }
  }
  const first = (process.env.CLIENT_URL || "http://localhost:3000")
    .split(",")[0]
    .trim()
    .replace(/\/+$/, "");
  return first || "http://localhost:3000";
};

const getGoogleConfig = () => {
  const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
  const callbackUrl =
    (process.env.GOOGLE_CALLBACK_URL || "").trim() ||
    `${getClientBaseUrl()}/api/v1/auth/google/callback`;
  return { clientId, clientSecret, callbackUrl };
};

const isSafeRedirect = (p) =>
  typeof p === "string" &&
  p.startsWith("/") &&
  !p.startsWith("//") &&
  p !== "/signin" &&
  p !== "/signup" &&
  p !== "/login";

const redirectWithError = (res, reason) => {
  const clientUrl = getClientBaseUrl();
  return res.redirect(`${clientUrl}/signin?oauth_error=${encodeURIComponent(reason)}`);
};

// GET /api/v1/auth/google
const googleAuthStart = asyncHandler(async (req, res) => {
  const { clientId, clientSecret, callbackUrl } = getGoogleConfig();
  if (!clientId || !clientSecret) {
    return redirectWithError(res, "google_not_configured");
  }

  const state = crypto.randomBytes(24).toString("hex");
  const requestedRedirect = String(req.query.redirect || req.query.from || "").trim();
  const safeRedirect = isSafeRedirect(requestedRedirect) ? requestedRedirect : "";

  const statePayload = JSON.stringify({ state, redirect: safeRedirect });
  res.cookie(OAUTH_STATE_COOKIE, statePayload, {
    httpOnly: true,
    secure: isProd,
    sameSite: "lax",
    maxAge: 10 * 60 * 1000,
    path: "/",
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl,
    response_type: "code",
    scope: "openid email profile",
    state,
    access_type: "online",
    prompt: "select_account",
  });

  return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

// GET /api/v1/auth/google/callback
const googleAuthCallback = asyncHandler(async (req, res) => {
  const { clientId, clientSecret, callbackUrl } = getGoogleConfig();
  const clientUrl = getClientBaseUrl();

  const clearStateCookie = () =>
    res.clearCookie(OAUTH_STATE_COOKIE, {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      path: "/",
    });

  if (!clientId || !clientSecret) {
    clearStateCookie();
    return redirectWithError(res, "google_not_configured");
  }

  if (req.query.error) {
    clearStateCookie();
    return redirectWithError(res, String(req.query.error));
  }

  const code = String(req.query.code || "").trim();
  const returnedState = String(req.query.state || "").trim();
  const rawStateCookie = req.cookies?.[OAUTH_STATE_COOKIE];
  clearStateCookie();

  let savedState = "";
  let savedRedirect = "";
  try {
    const parsed = JSON.parse(rawStateCookie || "{}");
    savedState = String(parsed.state || "");
    savedRedirect = isSafeRedirect(parsed.redirect) ? parsed.redirect : "";
  } catch {
    savedState = "";
  }

  if (!code || !returnedState || !savedState || returnedState !== savedState) {
    return redirectWithError(res, "invalid_state");
  }

  // Exchange authorization code for Google access token
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: callbackUrl,
      grant_type: "authorization_code",
    }).toString(),
    signal: AbortSignal.timeout(10000),
  });

  const tokenData = await tokenRes.json().catch(() => null);
  if (!tokenRes.ok || !tokenData?.access_token) {
    return redirectWithError(res, "token_exchange_failed");
  }

  // Fetch verified Google user profile
  const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
    signal: AbortSignal.timeout(10000),
  });

  const profile = await profileRes.json().catch(() => null);
  if (!profileRes.ok || !profile?.email || !profile?.sub) {
    return redirectWithError(res, "profile_fetch_failed");
  }

  const email = String(profile.email).trim().toLowerCase();
  const googleId = String(profile.sub).trim();
  const rawName = String(profile.name || email.split("@")[0] || "Guest").trim();
  const displayName = rawName.length >= 2 ? rawName.slice(0, 80) : `${rawName} User`;
  const picture = typeof profile.picture === "string" && profile.picture.trim()
    ? profile.picture.trim()
    : null;

  let user = await authSchema.findOne({ $or: [{ googleId }, { email }] });

  if (user) {
    if (!user.isActive) {
      return redirectWithError(res, "account_inactive");
    }
    let changed = false;
    if (!user.googleId) {
      user.googleId = googleId;
      changed = true;
    }
    if (!user.isVerified) {
      user.isVerified = true;
      changed = true;
    }
    if (!user.profileImage && picture) {
      user.profileImage = picture;
      changed = true;
    }
    if (changed) {
      await user.save();
    }
  } else {
    user = await authSchema.create({
      name: displayName,
      email,
      authProvider: "google",
      googleId,
      phone: "",
      profileImage: picture,
      isVerified: true,
      approvalStatus: "approved",
      role: "tenant",
      isActive: true,
    });
  }

  const accessToken = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user);

  res.cookie("accTkn", accessToken, accessCookieConfig);
  res.cookie("refTkn", refreshToken, refreshCookieConfig);

  const destination =
    savedRedirect || (user.role === "admin" ? "/admin/dashboard" : "/account");

  return res.redirect(`${clientUrl}${destination}`);
});

module.exports = {
  googleAuthStart,
  googleAuthCallback,
};
