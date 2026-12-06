const { describe, it, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

const MAIL_SERVICE_PATH = require.resolve("../helpers/email/mailService");

const ENV_KEYS = [
  "NODE_ENV",
  "ENABLE_TEST_EMAIL",
  "MAIL_PROVIDER_ORDER",
  "MAIL_FROM",
  "NOTIFY_EMAIL",
  "RESEND_API_KEY",
  "BREVO_API_KEY",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASS",
  "EMAIL_USER",
  "EMAIL_PASS",
  "EMAIL_FROM",
  "SENDER_EMAIL",
  "EMAIL_FROM_NAME",
];

function loadFreshMailService() {
  delete require.cache[MAIL_SERVICE_PATH];
  return require("../helpers/email/mailService");
}

describe("mailService Brevo-first delivery and SMTP fallback", () => {
  let savedEnv;
  let originalFetch;

  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    originalFetch = global.fetch;

    process.env.NODE_ENV = "development";
    process.env.MAIL_FROM = '"Rent Nest" <no-reply@rentnest.test>';
    process.env.BREVO_API_KEY = "test-brevo-secret-key";
    process.env.SMTP_USER = "smtp-user@rentnest.test";
    process.env.SMTP_PASS = "test-smtp-secret-pass";
  });

  afterEach(() => {
    mock.restoreAll();
    global.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    delete require.cache[MAIL_SERVICE_PATH];
  });

  it("1. Brevo succeeds => SMTP is never called and MAIL_FROM is parsed", async () => {
    const fetchCalls = [];
    global.fetch = async (url, options) => {
      fetchCalls.push({ url, options });
      return { ok: true, status: 201, text: async () => "{}" };
    };
    const transportMock = mock.method(nodemailer, "createTransport", () => ({
      sendMail: async () => ({ messageId: "smtp-1" }),
    }));

    const { sendNoticeEmail } = loadFreshMailService();
    const ok = await sendNoticeEmail({
      email: "guest@example.com",
      subject: "Booking Confirmed",
      title: "Confirmed",
      message: "Your suite is ready.",
    });

    assert.equal(ok, true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "https://api.brevo.com/v3/smtp/email");
    const sentPayload = JSON.parse(fetchCalls[0].options.body);
    assert.deepEqual(sentPayload.sender, {
      name: "Rent Nest",
      email: "no-reply@rentnest.test",
    });
    assert.equal(transportMock.mock.callCount(), 0);
  });

  it("2. Brevo fails => SMTP fallback is called with 4000ms timeouts", async () => {
    global.fetch = async () => ({
      ok: false,
      status: 500,
      text: async () => JSON.stringify({ message: "Brevo service error" }),
    });

    let capturedTransportConfig = null;
    const sendMailCalls = [];
    const transportMock = mock.method(nodemailer, "createTransport", (config) => {
      capturedTransportConfig = config;
      return {
        sendMail: async (mailOptions) => {
          sendMailCalls.push(mailOptions);
          return { messageId: "smtp-fallback-ok" };
        },
      };
    });

    const { sendNoticeEmail } = loadFreshMailService();
    const ok = await sendNoticeEmail({
      email: "guest@example.com",
      subject: "Fallback Test",
      title: "Notice",
      message: "Testing SMTP fallback",
    });

    assert.equal(ok, true);
    assert.equal(transportMock.mock.callCount(), 1);
    assert.equal(capturedTransportConfig.connectionTimeout, 4000);
    assert.equal(capturedTransportConfig.greetingTimeout, 4000);
    assert.equal(capturedTransportConfig.socketTimeout, 4000);
    assert.equal(sendMailCalls.length, 1);
    assert.equal(sendMailCalls[0].to, "guest@example.com");
  });

  it("3. Brevo times out after 8000ms => AbortController aborts and SMTP fallback succeeds", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });

    let receivedSignal = null;
    global.fetch = (_url, options) => {
      receivedSignal = options.signal;
      return new Promise((_, reject) => {
        options.signal.addEventListener(
          "abort",
          () => {
            const abortErr = new Error("The operation was aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          },
          { once: true },
        );
      });
    };

    const transportMock = mock.method(nodemailer, "createTransport", () => ({
      sendMail: async () => ({ messageId: "smtp-after-timeout" }),
    }));

    const { sendNoticeEmail } = loadFreshMailService();
    const pendingPromise = sendNoticeEmail({
      email: "guest@example.com",
      subject: "Timeout Test",
      title: "Notice",
      message: "Testing timeout fallback",
    });

    // Yield microtasks until sendEmail enters fetch, just before the 8000ms timer fires
    for (let i = 0; i < 5 && !receivedSignal; i += 1) {
      await Promise.resolve();
    }
    assert.ok(receivedSignal);
    assert.equal(receivedSignal.aborted, false);
    assert.equal(transportMock.mock.callCount(), 0);

    // Advance to 8000ms: AbortController triggers timeout -> SMTP runs
    mock.timers.tick(8000);
    const ok = await pendingPromise;

    assert.equal(receivedSignal.aborted, true);
    assert.equal(ok, true);
    assert.equal(transportMock.mock.callCount(), 1);
  });

  it("4. Both providers fail => sendNoticeEmail returns false without throwing, logs once, and hides secrets", async () => {
    const logLines = [];
    const warnLines = [];
    const errorLines = [];
    mock.method(console, "log", (...args) => logLines.push(args.join(" ")));
    mock.method(console, "warn", (...args) => warnLines.push(args.join(" ")));
    mock.method(console, "error", (...args) => errorLines.push(args.join(" ")));

    global.fetch = async () => ({
      ok: false,
      status: 401,
      text: async () => "Unauthorized using key test-brevo-secret-key",
    });
    mock.method(nodemailer, "createTransport", () => ({
      sendMail: async () => {
        throw new Error("Invalid login with test-smtp-secret-pass");
      },
    }));

    const { sendNoticeEmail } = loadFreshMailService();
    const ok = await sendNoticeEmail({
      email: "guest@example.com",
      subject: "All Fail",
      title: "Secret Body Marker",
      message: "Unique body text that must not appear in logs",
    });

    assert.equal(ok, false);
    assert.equal(warnLines.length, 2); // 1 line for brevo attempt + 1 line for smtp attempt
    assert.equal(errorLines.length, 1); // 1 final error log from sendNoticeEmail
    const allOutput = [...logLines, ...warnLines, ...errorLines].join("\n");
    assert.equal(allOutput.includes("test-brevo-secret-key"), false);
    assert.equal(allOutput.includes("test-smtp-secret-pass"), false);
    assert.equal(allOutput.includes("Unique body text that must not appear in logs"), false);
  });

  it("5. Missing provider config is skipped silently", async () => {
    const warnLines = [];
    mock.method(console, "warn", (...args) => warnLines.push(args.join(" ")));

    // Missing sender address disables Brevo silently, missing RESEND_API_KEY skips Resend silently
    delete process.env.MAIL_FROM;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    process.env.BREVO_API_KEY = "test-brevo-secret-key";
    process.env.RESEND_API_KEY = "test-resend-secret-key";

    const calls = [];
    global.fetch = async (url) => {
      calls.push(url);
      if (url.includes("resend.com")) {
        return { ok: true, status: 200, text: async () => "{}" };
      }
      return { ok: true, status: 201, text: async () => "{}" };
    };

    const { sendNoticeEmail } = loadFreshMailService();
    const ok1 = await sendNoticeEmail({
      email: "guest@example.com",
      subject: "Resend first when set",
      title: "Title",
      message: "Message",
    });
    assert.equal(ok1, true);
    assert.deepEqual(calls, ["https://api.resend.com/emails"]);

    // Now remove RESEND_API_KEY as well so Resend and Brevo (no sender email) and SMTP are all skipped silently
    delete process.env.RESEND_API_KEY;
    calls.length = 0;
    const errorLines = [];
    mock.method(console, "error", (...args) => errorLines.push(args.join(" ")));

    const ok2 = await sendNoticeEmail({
      email: "guest@example.com",
      subject: "All unconfigured",
      title: "Title",
      message: "Message",
    });
    assert.equal(ok2, false);
    assert.equal(calls.length, 0);
    assert.equal(warnLines.length, 0); // Skipped silently without per-provider warnings
    assert.equal(errorLines.length, 1);
  });

  it("6. Custom MAIL_PROVIDER_ORDER is respected and unknown names warn once at startup", async () => {
    const warnLines = [];
    mock.method(console, "warn", (...args) => warnLines.push(args.join(" ")));

    process.env.MAIL_PROVIDER_ORDER = "smtp, unknown_provider, brevo";

    const fetchCalls = [];
    global.fetch = async (url) => {
      fetchCalls.push(url);
      return { ok: true, status: 201, text: async () => "{}" };
    };
    const transportMock = mock.method(nodemailer, "createTransport", () => ({
      sendMail: async () => ({ messageId: "smtp-first" }),
    }));

    const { sendNoticeEmail } = loadFreshMailService();
    assert.equal(warnLines.length, 1);
    assert.match(warnLines[0], /unknown_provider/i);

    const ok = await sendNoticeEmail({
      email: "guest@example.com",
      subject: "Custom Order",
      title: "Title",
      message: "Message",
    });

    assert.equal(ok, true);
    assert.equal(transportMock.mock.callCount(), 1);
    assert.equal(fetchCalls.length, 0); // Brevo skipped because SMTP won first
    assert.equal(warnLines.length, 1); // No duplicate startup warning on send
  });

  it("7. NODE_ENV=test short-circuits without calling fetch or SMTP", async () => {
    process.env.NODE_ENV = "test";
    delete process.env.ENABLE_TEST_EMAIL;

    const fetchMock = mock.fn(async () => ({ ok: true }));
    global.fetch = fetchMock;
    const transportMock = mock.method(nodemailer, "createTransport", () => ({
      sendMail: async () => ({ messageId: "should-not-run" }),
    }));

    const { sendNoticeEmail } = loadFreshMailService();
    const ok = await sendNoticeEmail({
      email: "guest@example.com",
      subject: "Test Short Circuit",
      title: "Title",
      message: "Message",
    });

    assert.equal(ok, true);
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(transportMock.mock.callCount(), 0);
  });

  it("8. OTP code is NOT printed when NODE_ENV=production (success or fallback failure), but prints in non-production", async () => {
    const logLines = [];
    const warnLines = [];
    const errorLines = [];
    mock.method(console, "log", (...args) => logLines.push(args.join(" ")));
    mock.method(console, "warn", (...args) => warnLines.push(args.join(" ")));
    mock.method(console, "error", (...args) => errorLines.push(args.join(" ")));

    process.env.NODE_ENV = "production";
    global.fetch = async () => ({
      ok: false,
      status: 500,
      text: async () => "Brevo down",
    });
    mock.method(nodemailer, "createTransport", () => ({
      sendMail: async () => {
        throw new Error("SMTP down");
      },
    }));

    const prodService = loadFreshMailService();
    await assert.rejects(
      prodService.mailSender({
        email: "user@example.com",
        subject: "OTP",
        otp: "849201",
      }),
    );

    global.fetch = async () => ({ ok: true, status: 201, text: async () => "{}" });
    await prodService.mailSender({
      email: "user@example.com",
      subject: "OTP",
      otp: "849201",
    });

    const prodLogs = [...logLines, ...warnLines, ...errorLines].join("\n");
    assert.equal(prodLogs.includes("849201"), false);

    // Non-production prints OTP fallback log when providers fail
    logLines.length = 0;
    process.env.NODE_ENV = "development";
    global.fetch = async () => ({
      ok: false,
      status: 500,
      text: async () => "Brevo down",
    });
    const devService = loadFreshMailService();
    await assert.rejects(
      devService.mailSender({
        email: "user@example.com",
        subject: "OTP",
        otp: "773311",
      }),
    );
    assert.equal(logLines.some((line) => line.includes("773311")), true);
  });
});
