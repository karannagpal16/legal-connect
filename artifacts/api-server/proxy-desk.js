/**
 * Proxy Hub: LC-managed proxy counsel bookings.
 *
 * Advocate A books and pays -> LC Admin assigns a verified advocate -> the proxy
 * accepts -> every question, answer, paper and order passes through LC -> the
 * proxy reports the hearing -> LC checks it -> A confirms -> LC pays the proxy.
 *
 * Two rules hold everywhere in this file:
 *   1. The two advocates never receive each other's contact details. `view()` is
 *      the only place booking data is shaped for a side.
 *   2. Every change runs inside one transaction with the booking row locked.
 *      Alerts are queued in that transaction and go out only after it commits.
 */

const crypto = require("crypto");
const { computePlatformServiceCharge, PLATFORM_CHARGE_TOTAL_INR } = require("./compliance-policy");
const { normalizeMobile, createAlertSender, TEMPLATES } = require("./proxy-alerts");

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LEAD_MINUTES = 30;
const FILE_MAX = 8 * 1024 * 1024;
const FILE_COUNT_MAX = 10;
const PREFIX = "/api/proxy-desk";
const IST = "Asia/Kolkata";

const WORK = {
  adjournment: "Seek adjournment",
  passover: "Seek passover",
  appearance: "Appearance",
  mention: "Mention matter",
  filing: "File or collect document",
  counter_filing: "Counter filing of originals",
  argue: "Argue short matter",
  other: "Other work",
};
const OUTCOMES = ["Adjourned", "Passed over, then heard", "Heard", "Order reserved", "Not taken up", "Work done", "Could not be done"];
/** Counter filing: A e-files from their own login, then the proxy files the signed originals at that court's counter. */
const FILING_OUTCOMES = ["Filed", "Filed, objections raised", "Not accepted", "Could not be done"];
const FILED = FILING_OUTCOMES.slice(0, 2);

const TIERS = {
  standard: { label: "Next day or later", price: 499 },
  priority: { label: "Same day", price: 799 },
  urgent: { label: "Within 3 hours", price: 1299 },
};
const COURTS = [
  "Dwarka Courts", "Saket Courts", "Tis Hazari Courts", "Karkardooma Courts", "Rohini Courts",
  "Patiala House Courts", "Rouse Avenue Courts", "Delhi High Court", "Supreme Court of India",
];
const LIVE = ["confirmed", "reached", "in_court"];
const DONE = ["closed", "cancelled"];
const ORDER_OPEN = ["in_court", "reported", "delivered", "closed", "issue"];
const VERIFIED_SQL = `(COALESCE(pa.verification_status, '') IN ('approved', 'verified')
  OR EXISTS (SELECT 1 FROM identity_verifications iv WHERE iv.user_id = u.id AND iv.credential_kind = 'bar_enrollment' AND iv.status = 'approved'))`;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ph_settings (key text PRIMARY KEY, value jsonb NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ph_courts (id serial PRIMARY KEY, name text NOT NULL UNIQUE, active boolean NOT NULL DEFAULT true)`,
  `CREATE TABLE IF NOT EXISTS ph_profiles (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    enrol text, courts jsonb NOT NULL DEFAULT '[]'::jsonb, available boolean NOT NULL DEFAULT true,
    upi_enc text, sms_on boolean NOT NULL DEFAULT true, whatsapp_on boolean NOT NULL DEFAULT false,
    alerts_consent_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS ph_bookings (
    id serial PRIMARY KEY, code text UNIQUE,
    booker_id uuid REFERENCES users(id) ON DELETE SET NULL, proxy_id uuid REFERENCES users(id) ON DELETE SET NULL,
    court_id integer NOT NULL REFERENCES ph_courts(id), hearing_at timestamptz NOT NULL, work text NOT NULL, tier text NOT NULL,
    case_title text NOT NULL, case_no text NOT NULL DEFAULT '', courtroom text NOT NULL DEFAULT '', item_no text NOT NULL DEFAULT '',
    appearing_for text NOT NULL DEFAULT '', instructions text NOT NULL DEFAULT '',
    proxy_fee integer NOT NULL, platform_fee integer NOT NULL, gst integer NOT NULL, total integer NOT NULL,
    status text NOT NULL DEFAULT 'draft', payment text NOT NULL DEFAULT 'unpaid', payment_id text,
    refunded integer NOT NULL DEFAULT 0, refund_status text NOT NULL DEFAULT 'none', refund_ref text, refund_note text, refund_at timestamptz,
    payout text NOT NULL DEFAULT 'none', payout_ref text, payout_note text,
    report jsonb, report_returned text, report_shared_at timestamptz, order_due boolean NOT NULL DEFAULT false,
    issue text, resolution text, cancel_reason text, expired boolean NOT NULL DEFAULT false, nudged text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz)`,
  `ALTER TABLE ph_bookings ADD COLUMN IF NOT EXISTS filing jsonb`,
  `ALTER TABLE ph_bookings ADD COLUMN IF NOT EXISTS prefer_id uuid`,
  `CREATE INDEX IF NOT EXISTS ph_bookings_status_idx ON ph_bookings (status, hearing_at)`,
  `CREATE INDEX IF NOT EXISTS ph_bookings_booker_idx ON ph_bookings (booker_id)`,
  `CREATE INDEX IF NOT EXISTS ph_bookings_proxy_idx ON ph_bookings (proxy_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ph_bookings_payment_idx ON ph_bookings (payment_id) WHERE payment_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS ph_orders (
    order_id text PRIMARY KEY, booking_id integer NOT NULL REFERENCES ph_bookings(id) ON DELETE CASCADE,
    amount_paise integer NOT NULL, paid boolean NOT NULL DEFAULT false, checked_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS ph_orders_booking_idx ON ph_orders (booking_id)`,
  `CREATE TABLE IF NOT EXISTS ph_offers (
    id serial PRIMARY KEY, booking_id integer NOT NULL REFERENCES ph_bookings(id) ON DELETE CASCADE,
    proxy_id uuid REFERENCES users(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'offered', reason text,
    expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), replied_at timestamptz)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ph_offers_open_idx ON ph_offers (booking_id) WHERE status = 'offered'`,
  `CREATE INDEX IF NOT EXISTS ph_offers_proxy_idx ON ph_offers (proxy_id, status)`,
  `CREATE TABLE IF NOT EXISTS ph_messages (
    id serial PRIMARY KEY, booking_id integer NOT NULL REFERENCES ph_bookings(id) ON DELETE CASCADE,
    from_id uuid REFERENCES users(id) ON DELETE SET NULL, from_side text NOT NULL, to_side text NOT NULL, proxy_id uuid,
    body text NOT NULL, shared_body text, status text NOT NULL DEFAULT 'pending', note text, reviewed_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz)`,
  `CREATE INDEX IF NOT EXISTS ph_messages_booking_idx ON ph_messages (booking_id, id)`,
  `CREATE TABLE IF NOT EXISTS ph_files (
    id serial PRIMARY KEY, booking_id integer REFERENCES ph_bookings(id) ON DELETE CASCADE,
    user_id uuid REFERENCES users(id) ON DELETE CASCADE, kind text NOT NULL, name text NOT NULL, mime text NOT NULL,
    size integer NOT NULL, data bytea NOT NULL, status text NOT NULL DEFAULT 'pending', note text, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS ph_files_booking_idx ON ph_files (booking_id, kind)`,
  `CREATE INDEX IF NOT EXISTS ph_files_user_idx ON ph_files (user_id, kind)`,
  `CREATE TABLE IF NOT EXISTS ph_events (
    id serial PRIMARY KEY, booking_id integer NOT NULL REFERENCES ph_bookings(id) ON DELETE CASCADE,
    actor_id uuid, actor text NOT NULL, what text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS ph_events_booking_idx ON ph_events (booking_id, id)`,
  `CREATE TABLE IF NOT EXISTS ph_alerts (
    id serial PRIMARY KEY, booking_id integer REFERENCES ph_bookings(id) ON DELETE CASCADE, user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    phone text NOT NULL, channel text NOT NULL, template text NOT NULL, vars jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0, next_at timestamptz NOT NULL DEFAULT now(),
    provider_id text, error text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS ph_alerts_queue_idx ON ph_alerts (status, next_at)`,
];

class DeskError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const fail = (message, status = 400, extra) => { throw new DeskError(status, message, extra); };

/* ---------- pure helpers ---------- */
const PHONE = /(?<![\w/])(?:\+?91[\s-]?|0)?[6-9](?:[\s.-]?\d){9}(?![\w/])/g;
const HANDLE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*/g;
const LINK = /\b(?:wa\.me|t\.me)\/\S+/gi;
const redact = (value) => String(value || "").replace(LINK, "[contact removed]").replace(HANDLE, "[contact removed]").replace(PHONE, "[contact removed]");
const hasContact = (value) => redact(value) !== String(value || "");
const noContact = (value) => {
  if (hasContact(value)) fail("Remove the phone number, email or UPI ID before sharing. Advocates communicate only through LC.", 422);
  return value;
};
const indiaDay = (value) => new Date(value).toLocaleDateString("en-CA", { timeZone: IST });
const when = (value) => new Date(value).toLocaleString("en-IN", { timeZone: IST, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
/** Short form that fits the 30-character limit of an SMS value. */
const shortTime = (value) => new Date(value).toLocaleString("en-IN", { timeZone: IST, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const realDate = (value) => { const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : NaN; return !Number.isNaN(Number(at)) && at.toISOString().slice(0, 10) === value; };
/** Courier, e-filing and diary numbers can look like phone numbers, so they are checked here and never masked later. */
function reference(value, name, min, max) {
  const out = text(value, name, min, max);
  if (hasContact(out)) fail(`Enter ${name} without a phone number, email or link. If a reference looks like a phone number, write it as REF/ followed by the number.`, 422);
  return out;
}
/** The last day to file, counting Monday to Friday. Court holidays are not known here. */
function fileBy(acceptedOn, days) {
  const day = new Date(`${acceptedOn}T12:00:00Z`);
  for (let left = days; left > 0;) { day.setUTCDate(day.getUTCDate() + 1); if (day.getUTCDay() % 6) left -= 1; }
  return day.toISOString().slice(0, 10);
}
const niceDate = (value) => value.split("-").reverse().join("-");
const ms = (value) => new Date(value).getTime();

function text(value, label, min, max) {
  const out = typeof value === "string" ? value.trim() : "";
  if (out.length < min) fail(min <= 1 ? `Enter ${label}.` : `${label[0].toUpperCase()}${label.slice(1)} needs at least ${min} characters.`);
  if (out.length > max) fail(`Keep ${label} under ${max} characters.`);
  return out;
}

function tierFor(hearingAt, now = Date.now()) {
  if (ms(hearingAt) - now <= 3 * HOUR) return "urgent";
  return indiaDay(hearingAt) === indiaDay(now) ? "priority" : "standard";
}

function priceOf(tier, prices) {
  const charge = computePlatformServiceCharge(prices[tier]);
  return { proxy_fee: charge.professionalFee, platform_fee: charge.serviceFee, gst: charge.gstOnServiceFee, total: charge.collected };
}

function cancelQuote(b, now = Date.now()) {
  const paid = b.payment === "paid";
  if (b.status === "draft") return { allowed: true, refund: 0, text: "Nothing has been charged." };
  if (["queued", "offered"].includes(b.status)) return { allowed: true, refund: paid ? b.total : 0, text: "No proxy has confirmed yet, so you get a full refund." };
  if (b.status !== "confirmed") return { allowed: false, refund: 0, text: "The proxy is already at court. Message LC or raise an issue instead." };
  const hours = (ms(b.hearing_at) - now) / HOUR;
  if (hours <= 0) return { allowed: false, refund: 0, text: "The hearing time has passed. Raise an issue if the proxy did not appear." };
  if (hours > 24) return { allowed: true, refund: paid ? b.total : 0, text: "The hearing is more than 24 hours away, so you get a full refund." };
  return { allowed: true, refund: paid ? b.proxy_fee : 0, text: `The hearing is within 24 hours. The ₹${b.platform_fee + b.gst} platform fee is kept and the ₹${b.proxy_fee} proxy fee is refunded.` };
}

function upiOf(value) {
  const out = String(value || "").trim();
  if (!out) return null;
  return /^[\w.-]{2,60}@[A-Za-z][A-Za-z0-9]{1,30}$/.test(out) ? out : fail("Enter a valid UPI ID, like name@bank.");
}

function sniff(data) {
  const hex = data.subarray(0, 8).toString("hex");
  if (hex.startsWith("25504446")) return "application/pdf";
  if (hex.startsWith("ffd8ff")) return "image/jpeg";
  if (hex.startsWith("89504e470d0a1a0a")) return "image/png";
  return fail("Upload a PDF, JPG or PNG.");
}

function createProxyDesk(deps) {
  const {
    db, config, sendJson, readBody, getAuthUser, canSeeAll, isUuid, isMasterTestUser, notify, emailDesk = async () => [], portalUrl, writeAuditLog,
    createRazorpayOrder, verifyRazorpayPaymentSignature, encryptBuffer, decryptBuffer, encryptText, decryptText, rateLimit, clientIp,
    enrolmentMatches = async () => true,
    fetchImpl = (...args) => fetch(...args),
    env = process.env,
  } = deps;
  const alerts = deps.alerts || createAlertSender({ env, fetchImpl });
  const production = config.nodeEnv === "production";
  const paymentsLive = Boolean(config.razorpayKeyId && config.razorpayKeySecret);
  const confirmHours = Math.min(48, Math.max(24, Number(config.settlementAutoApprovalHours) || 36));
  let schemaReady = null;

  function ensureSchema() {
    schemaReady ||= (async () => {
      for (const statement of SCHEMA) await db.query(statement);
      const courts = await db.query("SELECT count(*)::int AS n FROM ph_courts");
      if (!courts.rows[0].n) for (const name of COURTS) await db.query("INSERT INTO ph_courts (name) VALUES ($1) ON CONFLICT DO NOTHING", [name]);
      const prices = Object.fromEntries(Object.entries(TIERS).map(([key, tier]) => [key, tier.price]));
      await db.query("INSERT INTO ph_settings (key, value) VALUES ('prices', $1), ('offer_minutes', '30'), ('filing_days', '7') ON CONFLICT DO NOTHING", [JSON.stringify(prices)]);
    })().catch((error) => { schemaReady = null; throw error; });
    return schemaReady;
  }

  /* ---------- transaction context ---------- */
  function context(run, u) {
    const c = {
      u,
      after: [],
      all: async (sql, ...params) => (await run(sql, params)).rows,
      get: async (sql, ...params) => (await run(sql, params)).rows[0],
      setting: async (key) => (await c.get("SELECT value FROM ph_settings WHERE key = $1", key)).value,
      set: async (id, patch) => {
        const keys = Object.keys(patch);
        await run(`UPDATE ph_bookings SET ${keys.map((key, i) => `${key} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`, [id, ...Object.values(patch)]);
      },
      log: (b, what) => run("INSERT INTO ph_events (booking_id, actor_id, actor, what) VALUES ($1, $2, $3, $4)",
        [b.id, c.u?.id || null, c.u ? (c.u.admin ? `LC Admin (${c.u.name})` : c.u.name) : "System", what]),
    };
    return c;
  }

  async function tx(u, work) {
    const client = await db.pool.connect();
    let c;
    let result;
    try {
      await client.query("BEGIN");
      c = context((sql, params) => client.query(sql, params), u);
      result = await work(c);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    if (c.after.length) {
      Promise.allSettled(c.after.map((job) => job())).then(() => deliver()).catch((error) => console.error("Proxy Hub alerts failed:", error.message));
    }
    return result;
  }
  const read = (u) => context((sql, params) => db.query(sql, params), u);

  /* ---------- people ---------- */
  const PERSON = `SELECT u.id, u.name, u.email, u.phone, u.role, COALESCE(u.account_status, 'active') AS account_status,
      pa.state_bar_council AS council, pa.practice_courts, COALESCE(pa.verification_status, 'pending') AS verification, pa.years_practice, ${VERIFIED_SQL} AS verified,
      p.user_id IS NOT NULL AS has_profile, p.enrol, COALESCE(p.courts, '[]'::jsonb) AS courts, COALESCE(p.available, true) AS available, p.upi_enc,
      COALESCE(p.sms_on, true) AS sms_on, COALESCE(p.whatsapp_on, false) AS whatsapp_on, p.alerts_consent_at IS NOT NULL AS alerts_chosen
    FROM users u LEFT JOIN profile_advocates pa ON pa.user_id = u.id LEFT JOIN ph_profiles p ON p.user_id = u.id`;
  const person = (c, id) => (id ? c.get(`${PERSON} WHERE u.id = $1`, id) : null);
  const upiFor = (p) => (p?.upi_enc ? decryptText(p.upi_enc) : null);
  const brief = (p) => (p ? { name: p.name, enrol: p.enrol || "On record with LC", council: p.council || "" } : { name: "Account removed", enrol: "", council: "" });
  const admins = (c) => c.all("SELECT id, name, email, phone, role FROM users WHERE lower(COALESCE(role, '')) IN ('admin', 'rna') ORDER BY created_at LIMIT 50");
  const deskPhones = () => String(env.LC_DESK_PHONES || "").split(",").map(normalizeMobile).filter(Boolean);
  const readyToWork = (p) => Boolean(p?.has_profile && p.enrol && p.courts.length && normalizeMobile(p.phone));

  async function requireVerified(c) {
    const p = await person(c, c.u.id);
    if (!p) fail("Your account could not be found. Sign in again.", 401);
    if (!p.verified && !c.u.master) fail("LC must verify your enrolment before you can do this.", 403);
    if (!readyToWork(p)) fail("Finish your Proxy Hub details in Account first.", 409, { code: "PROFILE_INCOMPLETE" });
    return p;
  }

  /* ---------- alerts ---------- */
  const queueAlert = (c, bookingId, userId, phone, channel, template, vars) => c.all(
    "INSERT INTO ph_alerts (booking_id, user_id, phone, channel, template, vars) VALUES ($1, $2, $3, $4, $5, $6)",
    bookingId, userId, phone, channel, template, JSON.stringify(vars));

  /** Tell one advocate. In-app always; email unless `email: false`; SMS and WhatsApp when a template is named. */
  async function tell(c, userId, { title, body, b = null, link, template, vars = {}, email = true }) {
    const p = await person(c, userId);
    if (!p) return;
    const target = link || (b ? `/advocate/proxy/b/${b.id}` : "/advocate/proxy");
    c.after.push(() => notify({
      eventType: "proxy_desk", title, message: body, recipients: [{ userId: p.id, name: p.name, email: p.email, phone: p.phone, role: p.role }],
      payload: { targetUrl: target, actionType: "GENERIC_NAV", actionPayload: {}, code: b?.code }, sendEmail: email, ctaLabel: "Open Proxy Hub", ctaUrl: portalUrl(target),
    }));
    const phone = normalizeMobile(p.phone);
    if (!template || !phone) return;
    const values = { code: b?.code || "-", ...vars };
    if (p.sms_on) await queueAlert(c, b?.id || null, p.id, phone, "sms", template, values);
    if (p.whatsapp_on) await queueAlert(c, b?.id || null, p.id, phone, "whatsapp", template, values);
  }

  /** Extra inboxes for the LC desk, on top of every admin account's own email. */
  const deskEmails = (team = []) => {
    const have = new Set(team.map((p) => String(p.email || "").toLowerCase()));
    return [...new Set(String(env.LC_DESK_EMAILS || "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(x)))].filter((x) => !have.has(x));
  };

  /**
   * Tell the LC desk: every admin in the app and by email, plus LC_DESK_EMAILS.
   * `what` marks work for LC to do, which also goes by SMS and WhatsApp. `email: false` keeps routine news in the app.
   */
  async function tellLC(c, { title, body, b = null, link, what, email = true }) {
    const team = await admins(c);
    const target = link || (b ? `/admin/proxy/b/${b.id}` : "/admin/proxy");
    c.after.push(() => notify({
      eventType: "proxy_desk", title, message: body, recipients: team.map((p) => ({ userId: p.id, name: p.name, email: p.email, phone: p.phone, role: p.role })),
      payload: { targetUrl: target, actionType: "GENERIC_NAV", actionPayload: {}, code: b?.code }, sendEmail: email, ctaLabel: "Open Dispatch", ctaUrl: portalUrl(target), priority: what ? "high" : "normal",
    }));
    if (email) c.after.push(() => emailDesk({ to: deskEmails(team), title, message: body, ctaLabel: "Open Dispatch", ctaUrl: portalUrl(target) }));
    if (!what) return;
    for (const phone of new Set([...team.map((p) => normalizeMobile(p.phone)).filter(Boolean), ...deskPhones()])) {
      for (const channel of ["sms", "whatsapp"]) await queueAlert(c, b?.id || null, null, phone, channel, "lc_action", { what, code: b?.code || "-" });
    }
  }

  let delivering = null;
  let more = false;
  /** Sends queued SMS and WhatsApp alerts. A failed alert is retried twice; one older than 2 hours is dropped as stale. */
  function deliver() {
    more = true;
    delivering ||= (async () => {
      try {
        while (more) { more = false; await sendQueued(); }
      } finally { delivering = null; }
    })();
    return delivering;
  }
  async function sendQueued() {
    if (!db.dbAvailable) return;
    await db.query("UPDATE ph_alerts SET status = 'failed', error = 'Too old to send', updated_at = now() WHERE status IN ('queued', 'sending') AND created_at < now() - interval '2 hours'");
    await db.query("UPDATE ph_alerts SET status = 'queued', updated_at = now() WHERE status = 'sending' AND updated_at < now() - interval '3 minutes'");
    for (let i = 0; i < 200; i += 1) {
      const claimed = await db.query(`UPDATE ph_alerts SET status = 'sending', attempts = attempts + 1, updated_at = now()
        WHERE id = (SELECT id FROM ph_alerts WHERE status = 'queued' AND next_at <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
      const row = claimed.rows[0];
      if (!row) break;
      const result = await alerts.send(row.channel, row.phone, row.template, row.vars).catch((error) => ({ ok: false, error: error.message }));
      const again = !result.ok && result.retry && row.attempts < 3;
      await db.query(`UPDATE ph_alerts SET status = $2, provider_id = $3, error = $4, next_at = now() + ($5 || ' minutes')::interval, updated_at = now() WHERE id = $1`,
        [row.id, result.ok ? "sent" : result.skip ? "skipped" : again ? "queued" : "failed", result.id || null, result.ok ? null : String(result.error || "Unknown error").slice(0, 300), String(row.attempts * 2)]);
    }
  }

  /** Called when LC approves an advocate, from the Advocates page or the older Verifications page. */
  async function accountVerified(userId) {
    await ensureSchema();
    await tx(null, async (c) => {
      const p = await person(c, userId);
      const phone = normalizeMobile(p?.phone);
      if (!phone) return;
      if (p.sms_on) await queueAlert(c, null, p.id, phone, "sms", "account_verified", { name: p.name });
      if (p.whatsapp_on) await queueAlert(c, null, p.id, phone, "whatsapp", "account_verified", { name: p.name });
      c.after.push(async () => undefined);
    });
  }

  /* ---------- bookings ---------- */
  const BOOKING = "SELECT b.*, c.name AS court FROM ph_bookings b JOIN ph_courts c ON c.id = b.court_id";
  const locked = async (c, id) => (await c.get(`${BOOKING} WHERE b.id = $1 FOR UPDATE OF b`, id)) || fail("Booking not found.", 404);
  const openOffer = (c, id) => c.get("SELECT * FROM ph_offers WHERE booking_id = $1 AND status = 'offered'", id);
  const need = (b, ...states) => { if (!states.includes(b.status)) fail("This booking has moved on. Refresh to see its current status.", 409); };
  const label = (b) => `${WORK[b.work]} at ${b.court}, ${when(b.hearing_at)}`;
  const own = async (c, id) => { const b = await locked(c, id); return b.booker_id === c.u.id ? b : fail("Booking not found.", 404); };
  const mine = async (c, id) => { const b = await locked(c, id); return b.proxy_id && b.proxy_id === c.u.id ? b : fail("Booking not found.", 404); };
  // A new proxy does not have the originals: they must be sent and received again.
  const newHands = (b) => (b.filing ? { filing: JSON.stringify({ ...b.filing, tracking: undefined, sent_at: undefined, received_at: undefined }) } : {});
  const endOffer = (c, id, status, reason = null) => c.all("UPDATE ph_offers SET status = $2, reason = $3, replied_at = now() WHERE booking_id = $1 AND status IN ('offered', 'accepted')", id, status, reason);
  const hasOrder = async (c, id) => Boolean(await c.get("SELECT 1 AS x FROM ph_files WHERE booking_id = $1 AND kind = 'order' AND status <> 'returned' LIMIT 1", id));
  const shareFiles = (c, id, kind) => c.all("UPDATE ph_files SET status = 'shared' WHERE booking_id = $1 AND kind = $2 AND status = 'pending'", id, kind);

  async function canOpen(c, b) {
    if (c.u.admin || b.booker_id === c.u.id || b.proxy_id === c.u.id) return true;
    return (await openOffer(c, b.id))?.proxy_id === c.u.id;
  }

  const refundText = (b) => (b.payment === "paid" ? `₹${b.total} will be refunded.` : "nothing was charged.");

  async function oweRefund(c, b, amount) {
    if (b.payment !== "paid" || amount <= 0) return;
    await c.set(b.id, { refunded: amount, refund_status: "due" });
    await tellLC(c, { title: "Refund to send", body: `${b.code}: ₹${amount}`, b, link: "/admin/proxy/money" });
  }

  async function closeBooking(c, b, what) {
    const pays = b.payment === "paid";
    await c.set(b.id, { status: "closed", payout: pays ? "due" : "none", closed_at: new Date() });
    await c.log(b, what);
    if (!pays) return;
    const p = await person(c, b.proxy_id);
    await tell(c, b.proxy_id, { title: "Work confirmed", body: `${b.code}: ₹${b.proxy_fee} is due to you.${p?.upi_enc ? "" : " Add your UPI ID so LC can pay you."}`, b });
    await tellLC(c, { title: "Payout due", body: `${b.code}: ₹${b.proxy_fee}`, b, link: "/admin/proxy/money" });
  }

  /** Records a confirmed payment once, however many times it is reported (browser, webhook, or our own check). */
  async function recordPayment(c, b, { orderId, paymentId, mode = "paid" }) {
    if (orderId) await c.all("UPDATE ph_orders SET paid = true WHERE order_id = $1", orderId);
    if (b.payment !== "unpaid") {
      if (paymentId && b.payment_id !== paymentId) {
        await c.log(b, `A second payment arrived: ${paymentId}`);
        await tellLC(c, { title: "Second payment received", body: `${b.code}: refund ${paymentId} in Razorpay.`, b, what: "Second payment to refund" });
      }
      return;
    }
    const usable = (b.status === "draft" || (b.status === "cancelled" && b.expired)) && ms(b.hearing_at) > Date.now() + 10 * MIN;
    await c.set(b.id, { payment: mode, payment_id: paymentId, status: usable ? "queued" : "cancelled", expired: false, ...(usable ? { cancel_reason: null } : { cancel_reason: b.cancel_reason || "Payment arrived too late for this hearing" }) });
    const paid = { ...b, payment: mode, payment_id: paymentId };
    await c.log(b, mode === "free" ? "Booked on a complimentary account" : `Paid ₹${b.total}`);
    if (!usable) {
      await oweRefund(c, paid, b.total);
      await tell(c, b.booker_id, { title: "Payment received too late", body: `${b.code}: your payment of ₹${b.total} will be refunded.`, b, template: "booking_cancelled" });
      return;
    }
    await tell(c, b.booker_id, { title: "Payment received", body: `${b.code}: LC is assigning a proxy.`, b, template: "payment_received" });
    await tellLC(c, { title: "New paid booking: assign a proxy", body: `${b.code}: ${label(b)}`, b, what: b.tier === "urgent" ? "URGENT: assign a proxy" : "Assign a proxy" });
  }

  async function candidates(c, b) {
    const people = await c.all(`${PERSON} WHERE u.role = 'advocate' AND u.id <> $1 AND COALESCE(u.account_status, 'active') = 'active' AND ${VERIFIED_SQL}`, b.booker_id);
    const busy = await c.all(`${BOOKING.replace("b.*", "b.id, b.hearing_at, b.court_id, COALESCE(b.proxy_id, o.proxy_id) AS who")}
      LEFT JOIN ph_offers o ON o.booking_id = b.id AND o.status = 'offered'
      WHERE b.id <> $1 AND b.status IN ('offered', 'confirmed', 'reached', 'in_court') AND b.hearing_at BETWEEN $2::timestamptz - interval '1 day' AND $2::timestamptz + interval '1 day'`, b.id, b.hearing_at);
    const done = Object.fromEntries((await c.all("SELECT proxy_id, count(*)::int AS n FROM ph_bookings WHERE status = 'closed' AND proxy_id IS NOT NULL GROUP BY proxy_id")).map((row) => [row.proxy_id, row.n]));
    const past = Object.fromEntries((await c.all("SELECT proxy_id, status FROM ph_offers WHERE booking_id = $1 ORDER BY id", b.id)).map((row) => [row.proxy_id, row.status]));
    const courtWord = b.court.toLowerCase().split(" ")[0];
    return people.map((p) => {
      const others = busy.filter((x) => x.who === p.id);
      const clash = others.find((x) => x.court_id !== b.court_id && Math.abs(ms(x.hearing_at) - ms(b.hearing_at)) < 90 * MIN);
      const sameDay = others.filter((x) => indiaDay(x.hearing_at) === indiaDay(b.hearing_at)).length;
      const here = p.courts.length ? p.courts.includes(b.court_id) : String(p.practice_courts || "").toLowerCase().includes(courtWord);
      const count = done[p.id] || 0;
      const notes = [
        p.id === b.prefer_id ? "The advocate asked for this proxy" : null,
        here ? "Practises at this court" : "Does not list this court",
        p.available ? null : "Marked unavailable",
        clash ? `Clash: ${clash.court} at ${when(clash.hearing_at)}` : sameDay ? `${sameDay} other matter${sameDay > 1 ? "s" : ""} that day` : "Free that day",
        past[p.id] ? `Earlier: ${past[p.id]}` : null,
        readyToWork(p) ? null : "Must finish Proxy Hub details to accept",
        `${count} completed`,
      ].filter(Boolean);
      const blocked = Boolean(clash) || !p.available;
      return { id: p.id, name: p.name, enrol: p.enrol, phone: p.phone, here, blocked, notes, score: (p.id === b.prefer_id ? 150 : 0) + (here ? 100 : 0) - (blocked ? 500 : 0) - sameDay * 5 - (past[p.id] ? 50 : 0) - (readyToWork(p) ? 0 : 20) + Math.min(count, 10) };
    }).sort((a, z) => z.score - a.score);
  }

  async function filesFor(c, b, side, kind) {
    const rows = await c.all("SELECT id, name, mime, kind, status, note, user_id FROM ph_files WHERE booking_id = $1 AND kind = $2 ORDER BY id", b.id, kind);
    return rows.map(({ user_id, ...f }, i) => {
      const isMine = user_id === c.u.id;
      const full = side === "admin" || isMine;
      return { ...f, mine: isMine, name: full ? f.name : `${kind === "order" ? "Order" : "Paper"} ${i + 1}`, note: full ? f.note : null };
    }).filter((f) => side === "admin" || f.mine || f.status === "shared");
  }

  async function messagesFor(c, b, side) {
    const rows = await c.all("SELECT m.*, u.name AS sender FROM ph_messages m LEFT JOIN users u ON u.id = m.from_id WHERE m.booking_id = $1 ORDER BY m.id", b.id);
    if (side === "admin") {
      return rows.map((m) => ({ id: m.id, from_side: m.from_side, to_side: m.to_side, sender: m.from_side === "admin" ? "LC" : m.sender || "Advocate", body: m.body, shared_body: m.shared_body, status: m.status, note: m.note,
        created_at: m.created_at, flagged: m.status === "pending" && hasContact(m.body), suggested: redact(m.body), can_share: m.from_side === "proxy" || Boolean(b.proxy_id) }));
    }
    return rows
      .filter((m) => m.from_id === c.u.id || (m.to_side === side && (side === "booker" || m.proxy_id === c.u.id) && ["shared", "direct"].includes(m.status)))
      .map((m) => (m.from_id === c.u.id
        ? { id: m.id, mine: true, body: m.body, status: m.status, shared_body: m.status === "shared" && m.shared_body !== m.body ? m.shared_body : null, note: m.note, created_at: m.created_at }
        : { id: m.id, mine: false, from: m.from_side === "admin" ? "LC" : side === "booker" ? "Proxy, via LC" : "Booking advocate, via LC", body: m.shared_body, status: m.status, created_at: m.reviewed_at || m.created_at }));
  }

  /** The only place booking data is shaped for each side. Masking lives here. */
  async function view(c, b, full = false) {
    const side = c.u.admin ? "admin" : b.booker_id === c.u.id ? "booker" : "proxy";
    const offer = await openOffer(c, b.id);
    const accepted = side !== "proxy" || b.proxy_id === c.u.id;
    const clean = side === "proxy" ? redact : (value) => value;
    const v = {
      id: b.id, code: b.code, side, status: b.status, court: b.court, court_id: b.court_id, hearing_at: b.hearing_at, work: b.work, work_label: WORK[b.work], tier: b.tier,
      case_title: clean(b.case_title), courtroom: clean(b.courtroom), item_no: clean(b.item_no), proxy_fee: b.proxy_fee, order_due: b.order_due, free: b.payment === "free",
      filing: b.filing, created_at: b.created_at, updated_at: b.updated_at, urgent: ms(b.hearing_at) - Date.now() < DAY && !DONE.includes(b.status),
    };
    if (accepted) Object.assign(v, { case_no: clean(b.case_no), appearing_for: clean(b.appearing_for), instructions: clean(b.instructions) });
    if (side !== "proxy") {
      Object.assign(v, { platform_fee: b.platform_fee, gst: b.gst, total: b.total, payment: b.payment, payment_id: b.payment_id, refunded: b.refunded, refund_status: b.refund_status === "sending" ? "due" : b.refund_status, refund_ref: b.refund_ref,
        issue: b.issue, resolution: b.resolution, cancel_reason: b.cancel_reason });
    }
    if (side === "booker") Object.assign(v, { proxy: b.proxy_id ? brief(await person(c, b.proxy_id)) : null, cancel: cancelQuote(b) });
    if (side === "proxy") {
      const me = await person(c, c.u.id);
      Object.assign(v, { booker: brief(await person(c, b.booker_id)), offer_expires: offer?.proxy_id === c.u.id ? offer.expires_at : null, payout: b.payout, payout_ref: b.payout_ref, payout_note: b.payout_note, upi: upiFor(me) });
    }
    if (side === "admin") {
      const contact = (p) => (p ? { id: p.id, name: p.name, enrol: p.enrol || "Not given yet", phone: p.phone, email: p.email } : null);
      const proxy = await person(c, b.proxy_id || offer?.proxy_id);
      const pending = await c.get("SELECT count(*)::int AS n FROM ph_messages WHERE booking_id = $1 AND status = 'pending'", b.id);
      Object.assign(v, { booker: contact(await person(c, b.booker_id)), proxy: contact(proxy), offer_expires: offer?.expires_at, payout: b.payout, payout_ref: b.payout_ref, payout_note: b.payout_note, refund_note: b.refund_note,
        upi: b.proxy_id ? upiFor(proxy) : null, pending_msgs: pending.n, demo_payment: String(b.payment_id || "").startsWith("DEMO-") });
    }
    if (b.report && (side !== "booker" || b.report_shared_at)) {
      v.report = { outcome: b.report.outcome, diary_no: b.report.diary_no, next_date: b.report.next_date, note: side === "booker" ? b.report.shared_note : b.report.note, returned: side === "booker" ? null : b.report_returned };
    }
    if (!full) return v;
    v.files = accepted ? await filesFor(c, b, side, "brief") : [];
    v.orders = accepted ? await filesFor(c, b, side, "order") : [];
    v.messages = accepted ? await messagesFor(c, b, side) : [];
    if (side === "admin") {
      v.events = await c.all("SELECT id, actor, what, created_at FROM ph_events WHERE booking_id = $1 ORDER BY id", b.id);
      v.alerts = await c.all("SELECT id, channel, template, status, error, created_at FROM ph_alerts WHERE booking_id = $1 ORDER BY id DESC LIMIT 40", b.id);
      if (b.status === "queued") v.candidates = await candidates(c, b);
    }
    return v;
  }
  const fullView = async (c, id) => view(c, await c.get(`${BOOKING} WHERE b.id = $1`, id), true);
  const views = async (c, rows) => { const out = []; for (const b of rows) out.push(await view(c, b)); return out; };

  async function saveFile(c, b, kind, file, status = "pending") {
    const data = Buffer.from(String(file?.data || ""), "base64");
    if (!data.length) fail("That file is empty or could not be read.");
    if (data.length > FILE_MAX) fail("Files must be 8 MB or smaller.");
    const mime = sniff(data);
    if (b) {
      const count = await c.get("SELECT count(*)::int AS n FROM ph_files WHERE booking_id = $1 AND kind = $2", b.id, kind);
      if (count.n >= FILE_COUNT_MAX) fail(`Up to ${FILE_COUNT_MAX} files can be added here.`);
    }
    const name = String(file.name || "file").replace(/[^\w .()-]/g, "_").slice(-80);
    await c.all("INSERT INTO ph_files (booking_id, user_id, kind, name, mime, size, data, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", b?.id || null, c.u.id, kind, name, mime, data.length, encryptBuffer(data), status);
  }

  async function message(c, b, side, body, to) {
    await c.all("INSERT INTO ph_messages (booking_id, from_id, from_side, to_side, proxy_id, body, shared_body, status) VALUES ($1, $2, 'admin', $3, $4, $5, $5, 'direct')", b.id, c.u.id, side, side === "proxy" ? to : null, body);
    await c.log(b, `Messaged the ${side === "proxy" ? "proxy" : "booking advocate"}`);
    await tell(c, to, { title: "Message from LC", body: `${b.code}: ${body.slice(0, 160)}`, b, template: "lc_message" });
  }

  async function progress(c, b, to) {
    const from = { reached: "confirmed", in_court: "reached" }[to] || fail("Unknown status.");
    need(b, from);
    if (production && ms(b.hearing_at) - Date.now() > 12 * HOUR) fail("You can update this from 12 hours before the hearing.", 409);
    await c.set(b.id, { status: to });
    if (to === "reached" && b.filing && !b.filing.received_at) fail("The originals must be marked as received first.", 409);
    const what = to === "reached" ? "Proxy has reached court" : b.filing ? "Proxy is at the filing counter" : "Proxy is in the courtroom";
    await c.log(b, what);
    await tell(c, b.booker_id, { title: what, body: `${b.code}: ${b.court}`, b, email: false, ...(to === "reached" ? { template: "proxy_at_court", vars: { court: b.court } } : {}) });
    await tellLC(c, { title: what, body: b.code, b, email: false });
  }

  async function me(c) {
    const p = await person(c, c.u.id);
    const id = await c.get("SELECT id FROM ph_files WHERE user_id = $1 AND kind = 'id' LIMIT 1", c.u.id);
    let courts = p.courts;
    if (!p.has_profile && p.practice_courts) {
      const typed = p.practice_courts.toLowerCase();
      courts = (await c.all("SELECT id, name FROM ph_courts WHERE active ORDER BY id")).filter((court) => typed.includes(court.name.toLowerCase().replace(/ (courts?|court of india)$/, ""))).map((court) => court.id);
    }
    return { id: p.id, admin: c.u.admin, name: p.name, phone: normalizeMobile(p.phone) || p.phone || "", phone_ok: Boolean(normalizeMobile(p.phone)), enrol: p.enrol || "", council: p.council, courts,
      verified: p.verified || Boolean(c.u.master), rejected: p.verification === "rejected", available: p.available, upi: upiFor(p) || "", sms_on: p.sms_on, whatsapp_on: p.alerts_chosen ? p.whatsapp_on : true, has_id: Boolean(id), ready: readyToWork(p) };
  }

  /* ---------- Razorpay ---------- */
  async function razorpay(method, path, body) {
    const auth = Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString("base64");
    try {
      const response = await fetchImpl(`https://api.razorpay.com/v1${path}`, {
        method, headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
      const data = await response.json().catch(() => ({}));
      return response.ok ? { ok: true, data } : { ok: false, status: response.status, error: data.error?.description || `Razorpay error ${response.status}` };
    } catch {
      return { ok: false, status: 0, error: "Razorpay could not be reached" };
    }
  }

  /** Finds a successful payment on an order, capturing it if the account does not capture automatically. */
  async function settledPayment(orderId, amountPaise) {
    const list = await razorpay("GET", `/orders/${encodeURIComponent(orderId)}/payments`);
    if (!list.ok) return { reachable: false };
    const items = (list.data.items || []).filter((item) => Number(item.amount) === amountPaise);
    const captured = items.find((item) => item.status === "captured");
    if (captured) return { reachable: true, paymentId: captured.id };
    const held = items.find((item) => item.status === "authorized");
    if (!held) return { reachable: true };
    const result = await razorpay("POST", `/payments/${encodeURIComponent(held.id)}/capture`, { amount: amountPaise, currency: "INR" });
    return { reachable: true, paymentId: result.ok ? held.id : null };
  }

  /** Called by the shared Razorpay webhook after its signature is checked. Returns true when the order is ours. */
  async function onWebhook({ event, orderId, paymentId, amountPaise }) {
    if (!db.dbAvailable || !orderId) return false;
    await ensureSchema();
    const order = (await db.query("SELECT * FROM ph_orders WHERE order_id = $1", [orderId])).rows[0];
    if (!order) return false;
    if (!["payment.captured", "order.paid"].includes(event) || !paymentId) return true;
    await tx(null, async (c) => {
      const b = await locked(c, order.booking_id);
      if (Number(amountPaise) !== order.amount_paise) {
        await c.log(b, `Payment ${paymentId} does not match the price. Not accepted.`);
        await tellLC(c, { title: "Payment amount does not match", body: `${b.code}: check ${paymentId} in Razorpay.`, b, what: "Check a payment" });
        return;
      }
      await recordPayment(c, b, { orderId, paymentId });
    });
    return true;
  }

  /* ---------- routes ---------- */
  const routes = [];
  // role: null = public, any = signed in, advocate, admin. `write` runs in a transaction; `plain` manages its own.
  const on = (method, path, role, handler, mode) => routes.push({ method, role, handler, mode: mode || (method === "GET" ? "read" : "write"),
    pattern: new RegExp(`^${PREFIX}${path.replace(/:id/g, "(\\d{1,9})").replace(/:uuid/g, "([0-9a-fA-F-]{36})")}$`) });

  on("GET", "/config", null, async ({ c }) => {
    const prices = await c.setting("prices");
    return {
      courts: await c.all("SELECT id, name FROM ph_courts WHERE active ORDER BY id"), work: WORK, outcomes: OUTCOMES, filing_outcomes: FILING_OUTCOMES, filing_days: Number(await c.setting("filing_days")),
      prices: Object.fromEntries(Object.keys(TIERS).map((key) => [key, { label: TIERS[key].label, ...priceOf(key, prices) }])),
      confirm_hours: confirmHours, lead_minutes: LEAD_MINUTES, test_payments: !paymentsLive && !production, early_checkin: !production,
    };
  });

  on("GET", "/me", "any", async ({ c, u }) => {
    const n = async (sql, ...params) => (await c.get(sql, ...params)).n;
    const out = { me: await me(c) };
    out.old = await n(`SELECT count(*)::int AS n FROM tasks WHERE ${u.admin ? "$1::text IS NOT NULL" : "(posted_by = $1::text OR accepted_by = $1::text)"}
      AND lower(COALESCE(status, '')) !~ '(completed|released|refunded|cancel|closed|rejected)'`, u.id).catch(() => 0);
    if (u.admin) {
      out.counts = {
        queue: await n("SELECT count(*)::int AS n FROM ph_bookings WHERE status IN ('queued', 'reported', 'issue')"),
        relay: (await n("SELECT count(*)::int AS n FROM ph_messages WHERE status = 'pending'")) + (await pendingFiles(c)).length,
        money: (await n("SELECT count(*)::int AS n FROM ph_bookings WHERE payout IN ('due', 'problem')")) + (await n("SELECT count(*)::int AS n FROM ph_bookings WHERE refund_status IN ('due', 'sending')")),
        verify: await n("SELECT count(*)::int AS n FROM identity_verifications WHERE role = 'advocate' AND status = 'pending'"),
      };
    } else {
      out.counts = { offers: await n("SELECT count(*)::int AS n FROM ph_offers WHERE proxy_id = $1 AND status = 'offered'", u.id) };
    }
    return out;
  });

  on("POST", "/profile", "advocate", async ({ c, u, d }) => {
    const p = await person(c, u.id);
    const enrol = text(d.enrol, "your enrolment number", 4, 40).toUpperCase();
    if (!/^[A-Z0-9/().\- ]+$/.test(enrol)) fail("Use letters, numbers and / - . ( ) in the enrolment number.");
    if (p.enrol !== enrol && !u.master && !(await enrolmentMatches(u.id, enrol, (sql, params) => c.all(sql, ...params)))) {
      fail("This is not the enrolment number you registered with. Enter it exactly as you did when you signed up, or contact LC.");
    }
    const phone = normalizeMobile(d.phone) || fail("Enter a 10-digit Indian mobile number.");
    const active = (await c.all("SELECT id FROM ph_courts WHERE active")).map((row) => row.id);
    const courts = [...new Set((Array.isArray(d.courts) ? d.courts : []).map(Number))].filter((id) => active.includes(id));
    if (!courts.length) fail("Choose at least one court where you practise.");
    const upi = upiOf(d.upi);
    await c.all("UPDATE users SET phone = $2 WHERE id = $1", u.id, phone);
    await c.all(`INSERT INTO ph_profiles (user_id, enrol, courts, upi_enc, sms_on, whatsapp_on, alerts_consent_at) VALUES ($1, $2, $3, $4, $5, $6, now())
      ON CONFLICT (user_id) DO UPDATE SET enrol = EXCLUDED.enrol, courts = EXCLUDED.courts, upi_enc = EXCLUDED.upi_enc, sms_on = EXCLUDED.sms_on, whatsapp_on = EXCLUDED.whatsapp_on, alerts_consent_at = now(), updated_at = now()`,
    u.id, enrol, JSON.stringify(courts), upi ? encryptText(upi) : null, d.sms_on !== false, d.whatsapp_on === true);
    if (upi && upi !== upiFor(p) && (await c.get("SELECT 1 AS x FROM ph_bookings WHERE proxy_id = $1 AND payout IN ('due', 'problem') LIMIT 1", u.id))) await tellLC(c, { title: "UPI ID added: payout can be sent", body: p.name, link: "/admin/proxy/money" });
    return { me: await me(c) };
  });
  on("POST", "/id-card", "advocate", async ({ c, u, d }) => {
    await c.all("DELETE FROM ph_files WHERE user_id = $1 AND kind = 'id'", u.id);
    await saveFile(c, null, "id", d.file);
    if (!(await person(c, u.id)).verified) await tellLC(c, { title: "Bar Council ID card added", body: u.name, link: "/admin/proxy/advocates" });
    return { me: await me(c) };
  });
  on("POST", "/availability", "advocate", async ({ c, u, d }) => {
    await c.all("INSERT INTO ph_profiles (user_id, available) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET available = EXCLUDED.available, updated_at = now()", u.id, d.available === true);
    return { me: await me(c) };
  });
  on("POST", "/test-alert", "any", async ({ c, u }) => {
    if (!rateLimit(`ph-test:${u.id}`, { windowMs: HOUR, max: 3 }).allowed) fail("You can send 3 test alerts an hour.", 429);
    const p = await person(c, u.id);
    const phone = normalizeMobile(p.phone);
    if (u.admin) {
      const to = [p.email, ...deskEmails([p])].filter(Boolean);
      const results = await emailDesk({ to, title: "Test alert from Proxy Hub", message: "LC desk emails are working. New bookings and tasks for LC will arrive here.", ctaLabel: "Open Dispatch", ctaUrl: portalUrl("/admin/proxy") });
      const bad = results.filter((r) => !r.ok);
      if (bad.length) fail(`The test email was not sent. ${bad[0].reason === "email-provider-not-ready" ? "Add the Resend settings in Render first." : bad[0].reason || "Check the Resend settings in Render."}`, 502);
      if (!phone) return {};
    } else if (!phone) fail("Add a mobile number first.");
    for (const channel of ["sms", "whatsapp"]) if (u.admin || p[`${channel}_on`]) await queueAlert(c, null, u.id, phone, channel, "lc_message", { code: "TEST" });
    c.after.push(async () => undefined);
    return {};
  });

  /* ---- booking advocate ---- */
  on("GET", "/bookings", "any", async ({ c, u, q }) => {
    if (u.admin) return views(c, await c.all(`${BOOKING} WHERE b.status <> 'draft' AND NOT b.expired AND (b.status NOT IN ('closed', 'cancelled') OR b.updated_at > now() - interval '60 days') ORDER BY b.hearing_at LIMIT 500`));
    if (q.get("as") === "proxy") return views(c, await c.all(`${BOOKING} WHERE b.proxy_id = $1 OR EXISTS (SELECT 1 FROM ph_offers o WHERE o.booking_id = b.id AND o.status = 'offered' AND o.proxy_id = $1) ORDER BY b.hearing_at DESC LIMIT 200`, u.id));
    return views(c, await c.all(`${BOOKING} WHERE b.booker_id = $1 AND NOT b.expired ORDER BY b.id DESC LIMIT 200`, u.id));
  });
  on("GET", "/bookings/:id", "any", async ({ c, id }) => {
    const b = (await c.get(`${BOOKING} WHERE b.id = $1`, id)) || fail("Booking not found.", 404);
    if (!(await canOpen(c, b))) fail("Booking not found.", 404);
    return view(c, b, true);
  });

  on("POST", "/bookings", "advocate", async ({ c, u, d }) => {
    await requireVerified(c);
    if (!rateLimit(`ph-book:${u.id}`, { windowMs: HOUR, max: 30 }).allowed) fail("Too many bookings in an hour. Try again later.", 429);
    const court = (await c.get("SELECT * FROM ph_courts WHERE id = $1 AND active", Number(d.court_id) || 0)) || fail("Choose a court.");
    if (!Object.hasOwn(WORK, d.work)) fail("Choose the work needed.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || !/^\d{2}:\d{2}$/.test(d.time)) fail("Choose the hearing date and time.");
    const at = Date.parse(`${d.date}T${d.time}:00+05:30`);
    if (!at || at < Date.now() + LEAD_MINUTES * MIN) fail(`The hearing must be at least ${LEAD_MINUTES} minutes from now.`);
    if (at > Date.now() + 180 * DAY) fail("Book up to 180 days ahead.");
    const title = text(d.case_title, "the case title", 3, 200);
    const instructions = text(d.instructions, "instructions", 0, 4000);
    if (d.work === "other" && instructions.length < 10) fail("Describe the work in the instructions.");
    let filing = null;
    if (d.work === "counter_filing") {
      if (!realDate(d.accepted_on)) fail("Enter the date the court accepted your e-filing.");
      if (d.accepted_on > indiaDay(Date.now())) fail("E-file first. Then book the counter filing once the court accepts it online.");
      if (d.limitation_ok !== true) fail("Confirm that limitation is not about to expire. If it is, file it yourself.");
      filing = { efiling_no: reference(d.efiling_no, "the e-filing number", 3, 60), accepted_on: d.accepted_on, file_by: fileBy(d.accepted_on, Number(await c.setting("filing_days"))) };
    }
    const earlier = d.prefer_from ? await c.get("SELECT proxy_id FROM ph_bookings WHERE id = $1 AND booker_id = $2", Number(d.prefer_from) || 0, u.id) : null;
    const tier = tierFor(at);
    const price = priceOf(tier, await c.setting("prices"));
    const row = await c.get(`INSERT INTO ph_bookings (booker_id, court_id, hearing_at, work, tier, case_title, case_no, courtroom, item_no, appearing_for, instructions, proxy_fee, platform_fee, gst, total, filing, prefer_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`, u.id, court.id, new Date(at), d.work, tier, title, text(d.case_no, "case number", 0, 80), text(d.courtroom, "courtroom", 0, 40),
    text(d.item_no, "item number", 0, 20), text(d.appearing_for, "appearing for", 0, 80), instructions, price.proxy_fee, price.platform_fee, price.gst, price.total, filing && JSON.stringify(filing), earlier?.proxy_id || null);
    await c.set(row.id, { code: `PH-${1000 + row.id}` });
    await c.log(row, "Created the booking");
    return fullView(c, row.id);
  });

  on("POST", "/bookings/:id/pay", "advocate", async ({ u, id }) => {
    const step = await tx(u, async (c) => {
      const b = await own(c, id);
      await requireVerified(c);
      if (b.payment !== "unpaid") return { mode: "done" };
      need(b, "draft");
      if (ms(b.hearing_at) < Date.now() + LEAD_MINUTES * MIN) fail(`This hearing is now less than ${LEAD_MINUTES} minutes away, so it cannot be booked.`);
      const tier = tierFor(b.hearing_at);
      const price = priceOf(tier, await c.setting("prices"));
      if (price.total !== b.total) {
        await c.set(b.id, { tier, ...price });
        return { mode: "price", total: price.total };
      }
      if (u.master) { await recordPayment(c, b, { paymentId: null, mode: "free" }); return { mode: "done" }; }
      const order = await c.get("SELECT * FROM ph_orders WHERE booking_id = $1 AND amount_paise = $2 ORDER BY created_at DESC LIMIT 1", b.id, b.total * 100);
      return { mode: "order", b, orderId: order?.order_id };
    });
    if (step.mode === "price") fail(`The price is now ₹${step.total} because the hearing is closer. Check it and pay again.`, 409, { code: "PRICE_CHANGED" });
    if (step.mode === "done") return { mode: "done" };
    if (!paymentsLive) {
      if (production) fail("Payments are not switched on yet. Contact Legal Connect.", 503);
      return { mode: "test", amount: step.b.total * 100 };
    }
    let orderId = step.orderId;
    if (!orderId) {
      const made = await createRazorpayOrder({ amount: step.b.total, receipt: `${step.b.code}-${Date.now()}`.slice(0, 40), notes: { booking: step.b.code, product: "proxy-hub" } });
      if (!made.ok || !made.order?.id) fail("The payment page could not be opened. Nothing was charged. Try again.", 502);
      orderId = made.order.id;
      await db.query("INSERT INTO ph_orders (order_id, booking_id, amount_paise) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [orderId, id, step.b.total * 100]);
    }
    return { mode: "razorpay", key: config.razorpayKeyId, order_id: orderId, amount: step.b.total * 100, code: step.b.code };
  }, "plain");

  on("POST", "/bookings/:id/paid", "advocate", async ({ u, d, id }) => {
    if (!paymentsLive) {
      if (production) fail("Payments are not switched on yet.", 503);
      return tx(u, async (c) => { const b = await own(c, id); if (b.payment === "unpaid") { need(b, "draft"); await recordPayment(c, b, { paymentId: `DEMO-${crypto.randomBytes(5).toString("hex").toUpperCase()}` }); } return fullView(c, id); });
    }
    const orderId = String(d.order_id || "");
    const order = (await db.query("SELECT o.* FROM ph_orders o JOIN ph_bookings b ON b.id = o.booking_id WHERE o.order_id = $1 AND o.booking_id = $2 AND b.booker_id = $3", [orderId, id, u.id])).rows[0] || fail("This payment does not belong to this booking.", 409);
    if (!verifyRazorpayPaymentSignature(orderId, String(d.payment_id || ""), String(d.signature || ""))) fail("The payment could not be confirmed. If money was taken, it will be matched or refunded. Contact LC if this does not update.", 400);
    const settled = await settledPayment(orderId, order.amount_paise);
    if (settled.reachable && !settled.paymentId) fail("Your bank has not confirmed the payment yet. This page will update by itself.", 409);
    return tx(u, async (c) => { const b = await own(c, id); await recordPayment(c, b, { orderId, paymentId: settled.paymentId || String(d.payment_id) }); return fullView(c, id); });
  }, "plain");

  on("POST", "/bookings/:id/details", "advocate", async ({ c, d, id }) => {
    const b = await own(c, id);
    need(b, "draft", "queued", "offered", ...LIVE);
    await c.set(b.id, { courtroom: text(d.courtroom, "courtroom", 0, 40), item_no: text(d.item_no, "item number", 0, 20), case_no: text(d.case_no, "case number", 0, 80),
      appearing_for: text(d.appearing_for, "appearing for", 0, 80), instructions: text(d.instructions, "instructions", b.work === "other" ? 10 : 0, 4000) });
    await c.log(b, "Updated the booking details");
    if (b.proxy_id) await tell(c, b.proxy_id, { title: "Booking details updated", body: `${b.code}: check the courtroom, item number and instructions.`, b });
    if (b.status !== "draft") await tellLC(c, { title: "Booking details updated", body: b.code, b, email: false });
    return fullView(c, id);
  });

  on("POST", "/bookings/:id/cancel", "advocate", async ({ c, d, id }) => {
    const b = await own(c, id);
    if (DONE.includes(b.status)) fail("This booking is already closed.", 409);
    const quote = cancelQuote(b);
    if (!quote.allowed) fail(quote.text, 409);
    const proxy = b.proxy_id || (await openOffer(c, b.id))?.proxy_id;
    await endOffer(c, b.id, "cancelled");
    await c.set(b.id, { status: "cancelled", cancel_reason: text(d.reason, "the reason", 0, 500) || "Cancelled by the booking advocate" });
    await oweRefund(c, b, quote.refund);
    await c.log(b, `Cancelled. Refund ₹${quote.refund}`);
    await tell(c, b.booker_id, { title: "Booking cancelled", body: `${b.code}: ${quote.refund ? `₹${quote.refund} will be refunded.` : "nothing is due back."}`, b, template: b.payment === "unpaid" ? undefined : "booking_cancelled" });
    if (proxy) await tell(c, proxy, { title: "Booking cancelled", body: `${b.code} is cancelled. You do not need to appear.`, b, link: "/advocate/proxy/work", template: "booking_cancelled" });
    if (b.payment !== "unpaid") await tellLC(c, { title: "Booking cancelled", body: b.code, b });
    return fullView(c, id);
  });

  on("POST", "/bookings/:id/confirm", "advocate", async ({ c, id }) => {
    const b = await own(c, id);
    need(b, "delivered");
    await closeBooking(c, b, "Confirmed the work is done");
    return fullView(c, id);
  });

  on("POST", "/bookings/:id/issue", "advocate", async ({ c, d, id }) => {
    const b = await own(c, id);
    if (!(b.status === "delivered" || (LIVE.includes(b.status) && ms(b.hearing_at) < Date.now()))) fail("You can raise an issue once the hearing time has passed. Until then, message LC.", 409);
    await c.set(b.id, { status: "issue", issue: text(d.reason, "the issue", 10, 1000) });
    await c.log(b, "Raised an issue");
    await tellLC(c, { title: "Issue raised", body: `${b.code}: ${label(b)}`, b, what: "Resolve an issue" });
    await tell(c, b.proxy_id, { title: "LC is reviewing this booking", body: b.code, b });
    return fullView(c, id);
  });

  /* ---- proxy counsel ---- */
  on("POST", "/bookings/:id/accept", "advocate", async ({ c, u, d, id }) => {
    const b = await locked(c, id);
    const offer = await openOffer(c, b.id);
    if (offer?.proxy_id !== u.id || ms(offer.expires_at) < Date.now()) fail("This offer is no longer open.", 409);
    const p = await requireVerified(c);
    if (d.no_conflict !== true) fail("Confirm that you have no conflict of interest in this matter.");
    await c.all("UPDATE ph_offers SET status = 'accepted', replied_at = now() WHERE id = $1", offer.id);
    await c.set(b.id, { status: "confirmed", proxy_id: u.id });
    await c.log(b, "Accepted and declared no conflict of interest");
    await tell(c, b.booker_id, { title: "Proxy confirmed", body: `${b.code}: ${p.name} (${p.enrol}) will appear.`, b, template: "proxy_confirmed", vars: { name: p.name.replace(/^adv(ocate|\.)?\s+/i, ""), enrol: p.enrol, court: b.court, time: shortTime(b.hearing_at) } });
    await tellLC(c, { title: "Proxy confirmed", body: `${b.code}: ${p.name}`, b });
    if (b.filing) await tellLC(c, { title: "Tell the advocate where to send the originals", body: `${b.code}: ask ${p.name} for the address, then message the booking advocate.`, b, what: "Send address for originals" });
    return fullView(c, id);
  });
  on("POST", "/bookings/:id/decline", "advocate", async ({ c, u, d, id }) => {
    const b = await locked(c, id);
    if ((await openOffer(c, b.id))?.proxy_id !== u.id) fail("This offer is no longer open.", 409);
    const reason = text(d.reason, "a reason", 1, 300);
    await endOffer(c, b.id, "declined", reason);
    await c.set(b.id, { status: "queued" });
    await c.log(b, `Declined: ${reason}`);
    await tellLC(c, { title: "Proxy declined: assign again", body: `${b.code}: ${u.name}`, b, what: "Proxy declined, assign again" });
    return {};
  });
  on("POST", "/bookings/:id/withdraw", "advocate", async ({ c, d, id }) => {
    const b = await mine(c, id);
    need(b, "confirmed", "reached");
    const reason = text(d.reason, "a reason", 5, 500);
    await endOffer(c, b.id, "withdrawn", reason);
    await c.set(b.id, { status: "queued", proxy_id: null, nudged: "", ...newHands(b) });
    await c.log(b, `Withdrew: ${reason}`);
    await tell(c, b.booker_id, { title: "Your proxy has withdrawn", body: `${b.code}: LC is arranging a replacement.`, b, template: "proxy_changed" });
    await tellLC(c, { title: "URGENT: proxy withdrew", body: `${b.code}: ${label(b)}`, b, what: "URGENT: proxy withdrew" });
    return {};
  });
  /** The signed originals: A says they are on the way, the proxy says they arrived. */
  on("POST", "/bookings/:id/originals", "advocate", async ({ c, u, d, id }) => {
    const b = await locked(c, id);
    if (!b.filing || ![b.booker_id, b.proxy_id].includes(u.id)) fail("Booking not found.", 404);
    need(b, "confirmed");
    if (b.booker_id === u.id) {
      if (b.filing.received_at) fail("The proxy already has the originals.", 409);
      const tracking = reference(d.tracking, "the courier name and tracking number", 3, 120);
      await c.set(b.id, { filing: JSON.stringify({ ...b.filing, tracking, sent_at: new Date() }) });
      await c.log(b, `Sent the originals: ${tracking}`);
      await tell(c, b.proxy_id, { title: "Originals are on the way", body: `${b.code}: open the booking and mark them received when they arrive.`, b });
    } else {
      if (d.checked !== true) fail("Count the pages and check the signatures first.");
      await c.set(b.id, { filing: JSON.stringify({ ...b.filing, received_at: new Date() }) });
      await c.log(b, "Received the originals and checked them");
      await tell(c, b.booker_id, { title: "Your proxy has the originals", body: `${b.code}: they are ready to be filed.`, b });
    }
    return fullView(c, id);
  });
  on("POST", "/bookings/:id/progress", "advocate", async ({ c, d, id }) => { await progress(c, await mine(c, id), d.to); return fullView(c, id); });

  on("POST", "/bookings/:id/report", "advocate", async ({ c, d, id }) => {
    const b = await mine(c, id);
    need(b, "in_court");
    if (!(b.filing ? FILING_OUTCOMES : OUTCOMES).includes(d.outcome)) fail("Choose the outcome.");
    const filed = b.filing && FILED.includes(d.outcome);
    const diary = b.filing ? { diary_no: reference(d.diary_no, "the diary or filing number", filed ? 2 : 0, 60) } : {};
    if (d.next_date && !realDate(d.next_date)) fail("Choose a valid next date.");
    if (d.outcome === "Adjourned" && !d.next_date) fail("Enter the next date of hearing.");
    const note = text(d.note, "your note", 10, 4000);
    const attached = await hasOrder(c, b.id);
    if (filed && !attached) fail("Attach a photo of the stamped receipt.");
    if (!b.filing && !attached && !["later", "none"].includes(d.order)) fail("Attach the order, or say that it will follow or that none was passed.");
    await c.set(b.id, { status: "reported", order_due: !attached && d.order === "later", report: JSON.stringify({ outcome: d.outcome, ...diary, next_date: d.next_date || null, note }), report_returned: null });
    await c.log(b, "Submitted the hearing report");
    await tellLC(c, { title: "Report to check", body: `${b.code}: ${d.outcome}${attached ? ", order attached" : d.order === "later" ? ", order to follow" : ""}`, b, what: "Check a hearing report" });
    return fullView(c, id);
  });

  on("POST", "/bookings/:id/payout-reply", "advocate", async ({ c, u, d, id }) => {
    const b = await mine(c, id);
    if (b.payout !== "paid") fail("There is no payout to confirm.", 409);
    if (d.received === true) {
      await c.set(b.id, { payout: "received" });
      await c.log(b, "Confirmed the payout was received");
      await tellLC(c, { title: "Payout received", body: `${b.code}: ${u.name}`, b, email: false });
    } else {
      const note = text(d.note, "what is wrong", 5, 500);
      await c.set(b.id, { payout: "problem", payout_note: note });
      await c.log(b, `Payout problem: ${note}`);
      await tellLC(c, { title: "Payout not received", body: `${b.code}: ${u.name}`, b, link: "/admin/proxy/money", what: "Payout not received" });
    }
    return fullView(c, id);
  });

  /* ---- files: papers from A, orders from the proxy, always checked by LC ---- */
  on("POST", "/bookings/:id/files", "any", async ({ c, u, d, id }) => {
    const b = await locked(c, id);
    if (!(await canOpen(c, b))) fail("Booking not found.", 404);
    const kind = u.admin ? "order" : b.booker_id === u.id ? "brief" : "order";
    if (kind === "order") {
      if (!u.admin && b.proxy_id !== u.id) fail("Booking not found.", 404);
      need(b, ...ORDER_OPEN);
    } else need(b, "draft", "queued", "offered", ...LIVE);
    await saveFile(c, b, kind, d.file, u.admin ? "shared" : "pending");
    await c.log(b, kind === "order" ? "Added an order file" : "Added a paper");
    if (kind === "order" && b.status !== "in_court") await c.set(b.id, { order_due: false });
    if (u.admin) {
      if (b.report_shared_at) await tell(c, b.booker_id, { title: "Order added", body: `${b.code}: open the booking to download it.`, b, template: "order_added" });
    } else if (d.last !== false && !["draft", "queued", "in_court"].includes(b.status)) {
      await tellLC(c, { title: kind === "order" ? "Order to check" : "Paper to check", body: b.code, b, what: kind === "order" ? "Check an order" : "Check a paper" });
    } else if (d.last !== false && b.status === "in_court" && kind === "brief") await tellLC(c, { title: "Paper to check", body: b.code, b, what: "Check a paper" });
    return fullView(c, id);
  });
  on("POST", "/files/:id/remove", "advocate", async ({ c, u, id }) => {
    const f = (await c.get("SELECT id, booking_id, kind, status FROM ph_files WHERE id = $1 AND user_id = $2 AND kind <> 'id'", id, u.id)) || fail("File not found.", 404);
    const b = await locked(c, f.booking_id);
    if (f.status === "shared") fail("This file has already been shared, so it cannot be removed.", 409);
    if (b.status === "cancelled") fail("This booking is closed.", 409);
    await c.all("DELETE FROM ph_files WHERE id = $1", f.id);
    if (f.kind === "order" && b.report && b.status !== "in_court" && !(await hasOrder(c, b.id))) await c.set(b.id, { order_due: true });
    await c.log(b, `Removed ${f.kind === "order" ? "an order file" : "a paper"} before it was shared`);
    return {};
  });
  async function sendFile({ c, u, id, res, save }) {
    const f = (await c.get("SELECT * FROM ph_files WHERE id = $1", id)) || fail("File not found.", 404);
    let { name } = f;
    if (f.kind === "id") { if (!u.admin && f.user_id !== u.id) fail("File not found.", 404); } else {
      const b = await c.get(`${BOOKING} WHERE b.id = $1`, f.booking_id);
      if (!(await canOpen(c, b))) fail("File not found.", 404);
      const v = await view(c, b, true);
      const seen = [...v.files, ...v.orders].find((x) => x.id === f.id) || fail("File not found.", 404);
      name = seen.name;
    }
    const ext = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png" }[f.mime];
    res.writeHead(200, { "Content-Type": f.mime, "Content-Disposition": `${save ? "attachment" : "inline"}; filename="${name.toLowerCase().endsWith(ext) ? name : name + ext}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(decryptBuffer(f.data));
    return undefined;
  }
  on("GET", "/files/:id", "any", sendFile);
  /** The Android app hands downloads to the phone's browser, which has no sign-in. It gets a link that works for 10 minutes, for this file and person only. */
  on("POST", "/files/:id/link", "any", async ({ u, id }) => ({ url: `${PREFIX}/files/${id}/save?t=${encodeURIComponent(encryptText(JSON.stringify({ purpose: "ph-file", file: id, user: u.id, until: Date.now() + 10 * MIN })))}` }));
  on("GET", "/files/:id/save", null, async ({ id, q, res }) => {
    let t = null;
    try { t = JSON.parse(decryptText(q.get("t") || "")); } catch { /* Not one of our links. */ }
    if (t?.purpose !== "ph-file" || t.file !== id || !(t.until > Date.now())) fail("This link has expired. Open the file again in Legal Connect.", 403);
    const p = await person(read(null), t.user);
    if (!p || p.account_status === "suspended") fail("File not found.", 404);
    const u = { id: p.id, name: p.name, role: p.role, email: p.email, admin: Boolean(canSeeAll(p)) };
    return sendFile({ c: read(u), u, id, res, save: true });
  });

  /* ---- questions and answers, always through LC ---- */
  on("POST", "/bookings/:id/messages", "advocate", async ({ c, u, d, id }) => {
    const b = await locked(c, id);
    if (!(await canOpen(c, b))) fail("Booking not found.", 404);
    const side = b.booker_id === u.id ? "booker" : "proxy";
    if (side === "proxy" && b.proxy_id !== u.id) fail("Accept the work first, then ask your question.", 403);
    if (["draft", ...DONE].includes(b.status)) fail("Messages are closed for this booking.", 409);
    if (!rateLimit(`ph-msg:${u.id}`, { windowMs: 10 * MIN, max: 30 }).allowed) fail("Too many messages. Wait a few minutes.", 429);
    await c.all("INSERT INTO ph_messages (booking_id, from_id, from_side, to_side, proxy_id, body) VALUES ($1, $2, $3, $4, $5, $6)", b.id, u.id, side, side === "booker" ? "proxy" : "booker", b.proxy_id, text(d.body, "your message", 2, 2000));
    await c.log(b, "Sent a message to LC for review");
    await tellLC(c, { title: `Message to review from ${side === "booker" ? "the booking advocate" : "the proxy"}`, body: b.code, b, link: "/admin/proxy/messages", what: "Review a message" });
    return fullView(c, id);
  });

  const pendingFiles = (c) => c.all(`SELECT f.id, f.name, f.kind, b.id AS booking_id, b.code, b.case_title, b.hearing_at, b.work, k.name AS court, u.name AS sender FROM ph_files f
    JOIN ph_bookings b ON b.id = f.booking_id JOIN ph_courts k ON k.id = b.court_id LEFT JOIN users u ON u.id = f.user_id
    WHERE f.status = 'pending' AND ((f.kind = 'brief' AND b.status IN ('offered', 'confirmed', 'reached', 'in_court')) OR (f.kind = 'order' AND b.status IN ('delivered', 'closed', 'issue'))) ORDER BY f.id`);
  on("GET", "/admin/relay", "admin", async ({ c }) => ({
    messages: (await c.all(`SELECT m.*, b.code, b.work, b.hearing_at, k.name AS court, b.proxy_id AS current_proxy, u.name AS sender FROM ph_messages m JOIN ph_bookings b ON b.id = m.booking_id
      JOIN ph_courts k ON k.id = b.court_id LEFT JOIN users u ON u.id = m.from_id WHERE m.status = 'pending' ORDER BY b.hearing_at, m.id`))
      .map((m) => ({ id: m.id, booking_id: m.booking_id, code: m.code, work_label: WORK[m.work], court: m.court, hearing_at: m.hearing_at, from_side: m.from_side, sender: m.sender, body: m.body, suggested: redact(m.body), flagged: hasContact(m.body), can_share: m.from_side === "proxy" || Boolean(m.current_proxy), created_at: m.created_at })),
    files: (await pendingFiles(c)).map((f) => ({ ...f, work_label: WORK[f.work] })),
  }));

  on("POST", "/admin/messages/:id", "admin", async ({ c, u, d, id }) => {
    const found = (await c.get("SELECT booking_id FROM ph_messages WHERE id = $1", id)) || fail("Message not found.", 404);
    const b = await locked(c, found.booking_id);
    const m = await c.get("SELECT * FROM ph_messages WHERE id = $1", id);
    if (m.status !== "pending") fail("This message has already been handled.", 409);
    if (d.action === "share") {
      const body = noContact(text(d.body, "the message", 2, 2000));
      const to = m.to_side === "proxy" ? b.proxy_id : b.booker_id;
      if (!to) fail("No proxy has confirmed yet. Reply to the advocate, or forward this after a proxy accepts.", 409);
      await c.all("UPDATE ph_messages SET status = 'shared', shared_body = $2, proxy_id = $3, reviewed_at = now(), reviewed_by = $4 WHERE id = $1", m.id, body, m.to_side === "proxy" ? b.proxy_id : m.proxy_id, u.id);
      await c.log(b, `Forwarded a message to the ${m.to_side === "proxy" ? "proxy" : "booking advocate"}${body !== m.body ? " (edited)" : ""}`);
      await tell(c, to, { title: "New message via LC", body: `${b.code}: ${body.slice(0, 160)}`, b, template: "lc_message" });
      await tell(c, m.from_id, { title: "LC forwarded your message", body: b.code, b, email: false });
    } else if (d.action === "answer") {
      const body = noContact(text(d.body, "your reply", 2, 2000));
      await c.all("UPDATE ph_messages SET status = 'answered', reviewed_at = now(), reviewed_by = $2 WHERE id = $1", m.id, u.id);
      await message(c, b, m.from_side, body, m.from_id);
    } else if (d.action === "hold") {
      const note = noContact(text(d.body, "a reason", 3, 500));
      await c.all("UPDATE ph_messages SET status = 'held', note = $2, reviewed_at = now(), reviewed_by = $3 WHERE id = $1", m.id, note, u.id);
      await c.log(b, "Did not forward a message");
      await tell(c, m.from_id, { title: "LC did not forward your message", body: `${b.code}: ${note}`, b });
    } else fail("Unknown action.");
    return {};
  });

  on("POST", "/admin/files/:id", "admin", async ({ c, d, id }) => {
    const found = (await c.get("SELECT booking_id FROM ph_files WHERE id = $1 AND kind IN ('brief', 'order')", id)) || fail("File not found.", 404);
    const b = await locked(c, found.booking_id);
    const f = await c.get("SELECT id, user_id, kind, status FROM ph_files WHERE id = $1", id);
    if (f.status !== "pending") fail("This file has already been checked.", 409);
    const what = f.kind === "order" ? "order" : "paper";
    if (d.action === "share") {
      await c.all("UPDATE ph_files SET status = 'shared' WHERE id = $1", f.id);
      await c.log(b, `Checked and shared the ${what}`);
      if (f.kind === "order") { if (b.report_shared_at) await tell(c, b.booker_id, { title: "Order added", body: `${b.code}: open the booking to download it.`, b, template: "order_added" }); } else if (b.proxy_id) await tell(c, b.proxy_id, { title: "New paper on your booking", body: `${b.code}: open the booking to download it.`, b, template: "lc_message" });
    } else if (d.action === "return") {
      const note = noContact(text(d.note, "a reason", 3, 300));
      await c.all("UPDATE ph_files SET status = 'returned', note = $2 WHERE id = $1", f.id, note);
      await c.log(b, `Sent the ${what} back: ${note}`);
      if (f.kind === "order" && b.report && !(await hasOrder(c, b.id))) await c.set(b.id, { order_due: true });
      await tell(c, f.user_id, { title: `Please replace the ${what}`, body: `${b.code}: ${note}`, b, template: "lc_message" });
    } else fail("Unknown action.");
    return {};
  });
  on("POST", "/admin/bookings/:id/message", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    const side = d.side === "proxy" ? "proxy" : "booker";
    await message(c, b, side, noContact(text(d.body, "your message", 2, 2000)), (side === "proxy" ? b.proxy_id : b.booker_id) || fail("No proxy has confirmed yet.", 409));
    return fullView(c, id);
  });

  /* ---- LC Admin: dispatch ---- */
  on("POST", "/admin/bookings/:id/assign", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    need(b, "queued");
    // One assignment at a time, so the same advocate cannot be given two clashing hearings by two admins.
    await c.all("SELECT pg_advisory_xact_lock(740311)");
    const pick = (await candidates(c, b)).find((x) => x.id === d.proxy_id) || fail("Choose a verified advocate.");
    if (pick.blocked) fail("That advocate is unavailable or has a clashing hearing.", 409);
    const left = ms(b.hearing_at) - Date.now();
    if (left <= 0) fail("The hearing time has passed.", 409);
    const minutes = Math.max(5, Math.min(Number(await c.setting("offer_minutes")), Math.floor(left / MIN / 3)));
    await c.all("INSERT INTO ph_offers (booking_id, proxy_id, expires_at) VALUES ($1, $2, $3)", b.id, pick.id, new Date(Date.now() + minutes * MIN));
    await c.set(b.id, { status: "offered" });
    await shareFiles(c, b.id, "brief");
    await c.log(b, `Assigned ${pick.name}; ${minutes} minutes to respond`);
    await tell(c, pick.id, { title: "Proxy work assigned to you", body: `${label(b)}. ₹${b.proxy_fee}. Reply within ${minutes} minutes.`, b, template: "work_offer", vars: { court: b.court, time: shortTime(b.hearing_at), amount: b.proxy_fee, minutes } });
    await tell(c, b.booker_id, { title: "LC has assigned a proxy", body: `${b.code}: we are confirming their availability.`, b, template: "proxy_assigned", vars: { court: b.court, time: shortTime(b.hearing_at) } });
    return fullView(c, id);
  });
  on("POST", "/admin/bookings/:id/release", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    need(b, "offered", ...LIVE);
    const reason = text(d.reason, "a reason", 3, 300);
    const proxy = b.proxy_id || (await openOffer(c, b.id))?.proxy_id;
    await endOffer(c, b.id, "released", reason);
    await c.set(b.id, { status: "queued", proxy_id: null, nudged: "", ...newHands(b) });
    await c.log(b, `Released the proxy: ${reason}`);
    if (proxy) await tell(c, proxy, { title: "You have been released from this booking", body: `${b.code}: ${redact(reason)}`, b, link: "/advocate/proxy/work", template: "booking_cancelled" });
    if (b.proxy_id) await tell(c, b.booker_id, { title: "Your proxy is changing", body: `${b.code}: LC is arranging a replacement.`, b, template: "proxy_changed" });
    return fullView(c, id);
  });
  on("POST", "/admin/bookings/:id/progress", "admin", async ({ c, d, id }) => { await progress(c, await locked(c, id), d.to); return fullView(c, id); });
  on("POST", "/admin/bookings/:id/issue", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    need(b, ...LIVE);
    if (ms(b.hearing_at) > Date.now()) fail("You can open a review once the hearing time has passed. Until then, replace the proxy.", 409);
    await c.set(b.id, { status: "issue", issue: noContact(text(d.reason, "the reason", 10, 1000)) });
    await c.log(b, "Opened a review");
    for (const who of [b.booker_id, b.proxy_id]) await tell(c, who, { title: "LC is reviewing this booking", body: b.code, b, template: "lc_message" });
    return fullView(c, id);
  });
  on("POST", "/admin/bookings/:id/no-proxy", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    need(b, "queued");
    const reason = noContact(text(d.reason, "a reason", 3, 500));
    await c.set(b.id, { status: "cancelled", cancel_reason: reason });
    await oweRefund(c, b, b.total);
    await c.log(b, `Cancelled with a full refund: ${reason}`);
    await tell(c, b.booker_id, { title: "No proxy available: full refund", body: `${b.code}: ${refundText(b)} ${reason}`, b, template: "booking_cancelled" });
    return fullView(c, id);
  });
  on("POST", "/admin/bookings/:id/report", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    need(b, "reported");
    if (d.action === "return") {
      const reason = noContact(text(d.note, "what needs correcting", 5, 500));
      await c.set(b.id, { status: "in_court", report_returned: reason });
      await c.log(b, `Returned the report: ${reason}`);
      await tell(c, b.proxy_id, { title: "Please correct your report", body: `${b.code}: ${reason}`, b, template: "report_due" });
      return fullView(c, id);
    }
    const report = { ...b.report, shared_note: noContact(text(d.note, "the note", 10, 4000)) };
    await c.set(b.id, { status: "delivered", report: JSON.stringify(report), report_shared_at: new Date() });
    await shareFiles(c, b.id, "order");
    await c.log(b, "Checked and shared the report");
    const next = report.next_date ? niceDate(report.next_date) : null;
    await tell(c, b.booker_id, { title: "Hearing report ready", body: `${b.code}: ${report.outcome}${next ? `. Next date ${next}` : ""}`, b, template: "report_ready", vars: { next_date: next || "none given" } });
    await tell(c, b.proxy_id, { title: "LC shared your report", body: b.code, b, email: false });
    return fullView(c, id);
  });
  on("POST", "/admin/bookings/:id/resolve", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    need(b, "issue");
    const note = noContact(text(d.note, "your decision", 10, 1000));
    const [payout, back] = { proxy: ["due", 0], refund: ["none", b.total], fee: ["none", b.proxy_fee] }[d.outcome] || fail("Choose an outcome.");
    const owed = payout === "due" && b.payment === "paid";
    await c.set(b.id, { status: "closed", payout: owed ? "due" : "none", resolution: note, closed_at: new Date() });
    await oweRefund(c, b, back);
    await c.log(b, `Resolved the issue: ${note}`);
    await tell(c, b.booker_id, { title: "Issue resolved", body: `${b.code}: ${note}`, b, template: "lc_message" });
    await tell(c, b.proxy_id, { title: "Issue resolved", body: `${b.code}: ${owed ? `₹${b.proxy_fee} is due to you.` : "no payout is due."}`, b, template: "lc_message" });
    return fullView(c, id);
  });

  /* ---- LC Admin: money ---- */
  on("GET", "/admin/money", "admin", async ({ c }) => views(c, await c.all(`${BOOKING} WHERE b.payment <> 'unpaid' ORDER BY b.id DESC LIMIT 500`)));
  on("POST", "/admin/bookings/:id/payout", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    if (!["due", "problem"].includes(b.payout)) fail("No payout is due on this booking.", 409);
    if (!(await person(c, b.proxy_id))?.upi_enc) fail("This advocate has not added a UPI ID yet. Ask them to add it first.", 409);
    const ref = text(d.ref, "the payment reference", 4, 60);
    await c.set(b.id, { payout: "paid", payout_ref: ref, payout_note: null });
    await c.log(b, `Recorded payout ₹${b.proxy_fee}, reference ${ref}`);
    await tell(c, b.proxy_id, { title: "Payout sent", body: `${b.code}: ₹${b.proxy_fee}, reference ${ref}. Tell LC when it arrives.`, b, template: "payout_sent", vars: { amount: b.proxy_fee, ref } });
    return fullView(c, id);
  });

  async function refundDone(c, b, ref, how) {
    await c.set(b.id, { refund_status: "sent", refund_ref: ref, refund_note: null });
    await c.log(b, `${how} ₹${b.refunded}, reference ${ref}`);
    await tell(c, b.booker_id, { title: "Refund sent", body: `${b.code}: ₹${b.refunded}, reference ${ref}. Banks usually take 5 to 7 working days.`, b, template: "refund_sent", vars: { amount: b.refunded, ref } });
  }
  /** Sends the refund through Razorpay. It first looks for a refund already made for this booking, so a retry cannot pay twice. */
  on("POST", "/admin/bookings/:id/refund-send", "admin", async ({ u, id }) => {
    const b = await tx(u, async (c) => {
      const row = await locked(c, id);
      const stuck = row.refund_status === "sending" && Date.now() - ms(row.refund_at) > 2 * MIN;
      if (row.refund_status !== "due" && !stuck) fail(row.refund_status === "sending" ? "This refund is already being sent." : "No refund is due on this booking.", 409);
      await c.set(id, { refund_status: "sending", refund_at: new Date() });
      return row;
    });
    let ref = null;
    let error = null;
    if (String(b.payment_id).startsWith("DEMO-")) {
      if (production) error = "This was a test payment."; else ref = `TEST-${b.payment_id.slice(5)}`;
    } else if (!paymentsLive) error = "Razorpay is not connected.";
    else {
      const path = `/payments/${encodeURIComponent(b.payment_id)}`;
      const made = await razorpay("GET", `${path}/refunds`);
      const before = made.ok && (made.data.items || []).find((item) => item.notes?.booking === b.code && item.status !== "failed");
      if (!made.ok) error = made.error;
      else if (before) ref = before.id;
      else {
        const sent = await razorpay("POST", `${path}/refund`, { amount: b.refunded * 100, notes: { booking: b.code } });
        if (sent.ok) ref = sent.data.id; else error = sent.error;
      }
    }
    return tx(u, async (c) => {
      const row = await locked(c, id);
      if (row.refund_status !== "sending") return fullView(c, id);
      if (ref) await refundDone(c, row, ref, "Refunded through Razorpay");
      else { await c.set(id, { refund_status: "due", refund_note: error }); await c.log(row, `Refund did not go through: ${error}`); }
      return fullView(c, id);
    });
  }, "plain");
  on("POST", "/admin/bookings/:id/refund-record", "admin", async ({ c, d, id }) => {
    const b = await locked(c, id);
    if (b.refund_status !== "due") fail("No refund is due on this booking.", 409);
    await refundDone(c, b, text(d.ref, "the refund reference", 4, 60), "Recorded a refund of");
    return fullView(c, id);
  });

  /* ---- LC Admin: advocates and settings ---- */
  on("GET", "/admin/advocates", "admin", async ({ c }) => {
    const names = Object.fromEntries((await c.all("SELECT id, name FROM ph_courts")).map((row) => [row.id, row.name]));
    const rows = await c.all(`${PERSON.replace("SELECT u.id,", `SELECT u.id, (SELECT iv.id FROM identity_verifications iv WHERE iv.user_id = u.id AND iv.role = 'advocate' ORDER BY iv.created_at DESC LIMIT 1) AS verification_id,
      (SELECT f.id FROM ph_files f WHERE f.user_id = u.id AND f.kind = 'id' ORDER BY f.id DESC LIMIT 1) AS id_file,
      (SELECT count(*)::int FROM ph_bookings b WHERE b.proxy_id = u.id AND b.status = 'closed') AS done,`)} WHERE u.role = 'advocate' ORDER BY ${VERIFIED_SQL}, u.name LIMIT 1000`);
    return rows.map((p) => ({ id: p.id, name: p.name, email: p.email, phone: p.phone, enrol: p.enrol, council: p.council, years: p.years_practice, verification: p.verified ? "verified" : p.verification === "rejected" ? "rejected" : "pending",
      verification_id: p.verification_id, id_file: p.id_file, done: p.done, available: p.available, ready: readyToWork(p), suspended: p.account_status === "suspended", courts: p.courts.length ? p.courts.map((id) => names[id]).join(", ") : p.practice_courts || "" }));
  });
  on("GET", "/admin/settings", "admin", async ({ c }) => ({
    prices: await c.setting("prices"), tiers: Object.fromEntries(Object.entries(TIERS).map(([key, tier]) => [key, tier.label])), platform_total: PLATFORM_CHARGE_TOTAL_INR, offer_minutes: await c.setting("offer_minutes"), filing_days: await c.setting("filing_days"),
    courts: await c.all("SELECT * FROM ph_courts ORDER BY id"), channels: alerts.status(), desk_emails: [...(await admins(c)).map((p) => p.email).filter(Boolean), ...deskEmails(await admins(c))], desk_phones: deskPhones().length, admin_phones: (await admins(c)).filter((p) => normalizeMobile(p.phone)).length,
    payments: { live: paymentsLive, webhook: Boolean(config.razorpayWebhookSecret), test_key: String(config.razorpayKeyId || "").startsWith("rzp_test_") }, email: config.emailProvider === "resend" && Boolean(config.resendApiKey) && Boolean(config.fromEmail),
    templates: Object.entries(TEMPLATES).map(([key, template]) => ({ key, text: template.text })),
    log: await c.all("SELECT a.id, a.channel, a.template, a.status, a.error, a.created_at, b.code FROM ph_alerts a LEFT JOIN ph_bookings b ON b.id = a.booking_id ORDER BY a.id DESC LIMIT 25"),
  }));
  on("POST", "/admin/settings", "admin", async ({ c, d }) => {
    const whole = (value, name, low, high) => { const n = Number(value); return Number.isInteger(n) && n >= low && n <= high ? n : fail(`${name} must be a whole number from ${low} to ${high}.`); };
    const prices = Object.fromEntries(Object.entries(TIERS).map(([key, tier]) => [key, whole(d.prices?.[key], `The price for “${tier.label}”`, PLATFORM_CHARGE_TOTAL_INR + 100, 100000)]));
    await c.all("UPDATE ph_settings SET value = $1 WHERE key = 'prices'", JSON.stringify(prices));
    if (d.filing_days !== undefined) await c.all("UPDATE ph_settings SET value = $1 WHERE key = 'filing_days'", JSON.stringify(whole(d.filing_days, "Filing days", 1, 60)));
    await c.all("UPDATE ph_settings SET value = $1 WHERE key = 'offer_minutes'", JSON.stringify(whole(d.offer_minutes, "Reply time", 5, 240)));
    c.after.push(() => writeAuditLog(c.u, "proxy_desk_settings", "settings", "proxy-desk", "Proxy Hub prices or reply time changed", { prices }));
    return {};
  });
  on("POST", "/admin/courts", "admin", async ({ c, d }) => {
    if (d.id) await c.all("UPDATE ph_courts SET active = $2 WHERE id = $1", Number(d.id), d.active === true);
    else {
      const name = text(d.name, "the court name", 4, 100);
      if (await c.get("SELECT 1 AS x FROM ph_courts WHERE lower(name) = lower($1)", name)) fail("That court is already listed.");
      await c.all("INSERT INTO ph_courts (name) VALUES ($1)", name);
    }
    return {};
  });

  /* ---------- timers ---------- */
  async function each(sql, work) {
    for (const { id } of (await db.query(sql)).rows) {
      await tx(null, async (c) => work(c, await locked(c, id))).catch((error) => console.error(`Proxy Hub timer failed for booking ${id}:`, error.message));
    }
  }
  const once = async (c, b, flag, work) => { if (!b.nudged.includes(flag)) { await c.set(b.id, { nudged: b.nudged + flag }); await work(); } };

  async function sweep() {
    if (!db.dbAvailable) return;
    await ensureSchema();
    await each("SELECT booking_id AS id FROM ph_offers WHERE status = 'offered' AND expires_at < now()", async (c, b) => {
      const offer = await openOffer(c, b.id);
      if (!offer || ms(offer.expires_at) > Date.now() || b.status !== "offered") return;
      const p = await person(c, offer.proxy_id);
      await endOffer(c, b.id, "expired");
      await c.set(b.id, { status: "queued" });
      await c.log(b, `${p?.name || "The proxy"} did not reply in time`);
      await tell(c, offer.proxy_id, { title: "Offer expired", body: `${b.code} has gone back to LC.`, link: "/advocate/proxy/work" });
      await tellLC(c, { title: "No reply from proxy: assign again", body: `${b.code}: ${p?.name || ""}`, b, what: "No reply, assign again" });
    });
    await each("SELECT id FROM ph_bookings WHERE status = 'queued' AND hearing_at < now()", async (c, b) => {
      if (b.status !== "queued") return;
      await c.set(b.id, { status: "cancelled", cancel_reason: "No proxy was confirmed before the hearing" });
      await oweRefund(c, b, b.total);
      await c.log(b, "Hearing passed without a proxy. Full refund");
      await tell(c, b.booker_id, { title: "No proxy was confirmed: full refund", body: `${b.code}: ${refundText(b)}`, b, template: "booking_cancelled" });
    });
    await each(`SELECT id FROM ph_bookings WHERE status = 'delivered' AND report_shared_at < now() - interval '${confirmHours} hours'`, async (c, b) => { if (b.status === "delivered") await closeBooking(c, b, `Confirmed automatically after ${confirmHours} hours`); });
    await each("SELECT id FROM ph_bookings WHERE status = 'draft' AND created_at < now() - interval '2 hours'", async (c, b) => { if (b.status === "draft") await c.set(b.id, { status: "cancelled", expired: true, cancel_reason: "Payment was not completed" }); });
    await each("SELECT id FROM ph_bookings WHERE status = 'queued' AND hearing_at < now() + interval '2 hours' AND nudged NOT LIKE '%Q%'", (c, b) => once(c, b, "Q", () => tellLC(c, { title: "URGENT: no proxy yet", body: `${b.code}: ${label(b)}`, b, what: "URGENT: no proxy yet" })));
    await each("SELECT id FROM ph_bookings WHERE status = 'confirmed' AND hearing_at < now() + interval '15 hours' AND hearing_at > now() + interval '2 hours' AND nudged NOT LIKE '%H%'", (c, b) => once(c, b, "H", () => tell(c, b.proxy_id, { title: "Hearing reminder", body: `${b.code}: ${label(b)}`, b, template: "hearing_reminder", vars: { court: b.court, time: shortTime(b.hearing_at) } })));
    await each("SELECT id FROM ph_bookings WHERE status = 'confirmed' AND hearing_at < now() + interval '30 minutes' AND nudged NOT LIKE '%C%'", (c, b) => once(c, b, "C", async () => {
      await tell(c, b.proxy_id, { title: "Have you reached court?", body: `${b.code}: open the booking and tap when you arrive.`, b, template: "hearing_reminder", vars: { court: b.court, time: shortTime(b.hearing_at) } });
      await tellLC(c, { title: "Proxy has not checked in", body: `${b.code}: ${label(b)}`, b, what: "Proxy has not checked in" });
    }));
    await each("SELECT id FROM ph_bookings WHERE status IN ('confirmed', 'reached', 'in_court') AND hearing_at < now() - interval '3 hours' AND nudged NOT LIKE '%R%'", (c, b) => once(c, b, "R", async () => {
      await tell(c, b.proxy_id, { title: "Hearing report is due", body: `${b.code}: send the outcome and the order.`, b, template: "report_due" });
      await tellLC(c, { title: "Hearing report is overdue", body: `${b.code}: ${label(b)}`, b, what: "Hearing report is overdue" });
    }));
    await each("SELECT id FROM ph_bookings WHERE order_due AND report_shared_at < now() - interval '24 hours' AND nudged NOT LIKE '%O%'", (c, b) => once(c, b, "O", async () => {
      await tell(c, b.proxy_id, { title: "Please add the order", body: `${b.code}: the booking advocate is waiting for it.`, b, template: "report_due" });
      await tellLC(c, { title: "Order still to come", body: b.code, b });
    }));
    // Two days before the last date to file, everyone involved hears about it once.
    const today = indiaDay(Date.now());
    await each(`SELECT id FROM ph_bookings WHERE filing IS NOT NULL AND status IN ('queued', 'offered', 'confirmed') AND (filing->>'file_by')::date <= '${today}'::date + 2 AND nudged NOT LIKE '%F%'`, (c, b) => once(c, b, "F", async () => {
      const last = `${b.code}: file at ${b.court} by ${niceDate(b.filing.file_by)}.${b.filing.received_at ? "" : " The originals have not been received yet."}`;
      await tell(c, b.booker_id, { title: "Filing deadline is close", body: last, b });
      if (b.proxy_id) await tell(c, b.proxy_id, { title: "Filing deadline is close", body: last, b });
      await tellLC(c, { title: "Filing deadline is close", body: last, b, what: "Filing deadline is close" });
    }));
    // Three days before the next date in a shared report, unless that date is already booked. Daytime only.
    const hour = Number(new Date().toLocaleString("en-GB", { timeZone: IST, hour: "2-digit", hour12: false }));
    if (hour >= 8 && hour < 21) {
      await each(`SELECT b.id FROM ph_bookings b WHERE b.report_shared_at IS NOT NULL AND b.status IN ('delivered', 'closed') AND b.nudged NOT LIKE '%N%'
        AND NULLIF(b.report->>'next_date', '')::date BETWEEN '${today}'::date + 1 AND '${today}'::date + 3
        AND NOT EXISTS (SELECT 1 FROM ph_bookings x WHERE x.booker_id = b.booker_id AND x.id > b.id AND x.status NOT IN ('draft', 'cancelled')
          AND lower(x.case_title) = lower(b.case_title) AND (x.hearing_at AT TIME ZONE '${IST}')::date = (b.report->>'next_date')::date)`, (c, b) => once(c, b, "N", () => tell(c, b.booker_id, {
        title: `Next date: ${niceDate(b.report.next_date)}`, body: `${b.case_title}, ${b.court}. If you cannot attend, tap to book ${b.proxy_id ? "the same proxy" : "a proxy"}. The details are filled in.`, b, link: `/advocate/proxy?again=${b.id}` })));
    }
    if (paymentsLive) {
      // Catches payments where the browser closed early and no webhook arrived.
      const open = await db.query(`SELECT * FROM ph_orders WHERE NOT paid AND created_at > now() - interval '1 day' AND created_at < now() - interval '2 minutes'
        AND checked_at < now() - (CASE WHEN created_at > now() - interval '40 minutes' THEN interval '2 minutes' ELSE interval '30 minutes' END) ORDER BY checked_at LIMIT 20`);
      for (const order of open.rows) {
        await db.query("UPDATE ph_orders SET checked_at = now() WHERE order_id = $1", [order.order_id]);
        const settled = await settledPayment(order.order_id, order.amount_paise);
        if (settled.paymentId) await tx(null, async (c) => recordPayment(c, await locked(c, order.booking_id), { orderId: order.order_id, paymentId: settled.paymentId })).catch((error) => console.error("Proxy Hub payment check failed:", error.message));
      }
    }
    await deliver();
  }

  let timer = null;
  let sweeping = false;
  function start() {
    if (timer) return;
    timer = setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      sweep().catch((error) => console.error("Proxy Hub timer failed:", error.message)).finally(() => { sweeping = false; });
    }, 20_000);
    timer.unref();
  }

  /* ---------- http ---------- */
  async function handle(req, res, url) {
    if (!url.pathname.startsWith(`${PREFIX}/`)) return false;
    try {
      const route = routes.find((item) => item.method === req.method && item.pattern.test(url.pathname)) || fail("Not found.", 404);
      if (!db.dbAvailable) fail("Proxy Hub is starting. Try again in a minute.", 503);
      await ensureSchema();
      let u = null;
      if (route.role) {
        const auth = getAuthUser(req);
        if (!auth || !isUuid(auth.id)) fail("Your session has ended. Sign in again.", 401);
        u = { id: auth.id, name: auth.name || "Legal Connect user", role: auth.role, email: auth.email, admin: Boolean(canSeeAll(auth)) };
        if (route.role === "admin" && !u.admin) fail("You do not have access to this.", 403);
        if (route.role === "advocate" && u.role !== "advocate") fail("Sign in as an advocate to do this.", 403);
        if (route.role === "any" && !u.admin && u.role !== "advocate") fail("Proxy Hub is for advocates.", 403);
        if (!u.admin) u.master = Boolean(await isMasterTestUser(auth));
      } else if (!rateLimit(`ph-public:${clientIp(req)}`, { windowMs: MIN, max: 120 }).allowed) fail("Too many requests. Wait a minute.", 429);
      const d = req.method === "POST" ? await readBody(req) : {};
      if (req.__lcBodyTooLarge) return true;
      const match = url.pathname.match(route.pattern);
      const ctx = { u, d: d && typeof d === "object" ? d : {}, id: match[1] ? Number(match[1]) : null, q: url.searchParams, req, res };
      let out;
      if (route.mode === "write") out = await tx(u, (c) => route.handler({ ...ctx, c }));
      else out = await route.handler({ ...ctx, c: read(u) });
      if (!res.headersSent) sendJson(res, 200, out ?? {});
    } catch (error) {
      const known = error instanceof DeskError;
      if (!known) console.error(`Proxy Hub ${req.method} ${url.pathname} failed:`, error);
      if (!res.headersSent) sendJson(res, known ? error.status : 500, { ok: false, error: known ? error.message : "Something went wrong on our side. Try again.", ...(known ? error.extra : {}) });
    }
    return true;
  }

  return { ensureSchema, handle, sweep, deliver, start, onWebhook, accountVerified, deskEmails };
}

module.exports = { createProxyDesk, redact, hasContact, tierFor, priceOf, cancelQuote, fileBy, WORK, OUTCOMES, TIERS };
