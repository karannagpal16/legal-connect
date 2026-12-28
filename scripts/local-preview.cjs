/**
 * Runs the real legal-connect.in site on this computer with a private test
 * database, so changes can be tried before they go live. Nothing leaves the
 * machine: no payments, emails, SMS or WhatsApp.
 *
 *   pnpm build && pnpm preview:local     then open http://localhost:4320
 *
 * The test accounts are written to .local-preview/accounts.json.
 * Delete the .local-preview folder to start again.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const DIR = path.join(__dirname, "..", ".local-preview");
const PORT = process.env.PORT || "4320";
const API = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(DIR, { recursive: true });

const store = path.join(DIR, "accounts.json");
const saved = fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, "utf8")) : null;
const password = saved?.password || crypto.randomBytes(9).toString("base64url");
const secret = saved?.secret || crypto.randomBytes(32).toString("hex");

// Real keys on this computer must never be used by a preview.
for (const key of Object.keys(process.env)) if (/^(RAZORPAY|WEBHOOK|TWILIO|MSG91|WHATSAPP|RESEND|SENDGRID|S3|AWS|ANTHROPIC|LC_DESK|SMS_)/.test(key)) delete process.env[key];
for (const key of ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RESEND_API_KEY", "TWILIO_ACCOUNT_SID", "MSG91_AUTH_KEY", "WHATSAPP_ACCESS_TOKEN", "ANTHROPIC_API_KEY"]) process.env[key] = "";
Object.assign(process.env, { NODE_ENV: "development", PORT, DATABASE_URL: "postgres://preview@localhost/preview", SESSION_SECRET: secret, PUBLIC_APP_URL: API, APP_URL: API, PGPOOL_MAX: "1" });

const { createPglitePool } = require("../artifacts/api-server/scripts/pglite-pool.js");
const pool = createPglitePool(path.join(DIR, "db"));
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return request === "pg" ? { Pool: function Pool() { return pool; } } : load.call(this, request, ...rest);
};
require("../artifacts/api-server/server.js");

const ACCOUNTS = [
  { email: "admin@preview.test", name: "LC Admin", role: "admin" },
  { email: "ananya@preview.test", name: "Ananya Sethi", role: "advocate", phone: "9000000001", enrollmentNo: "D/2211/2014", practiceCourts: "Dwarka Courts" },
  { email: "rohan@preview.test", name: "Rohan Mehra", role: "advocate", phone: "9000000002", enrollmentNo: "D/1482/2016", practiceCourts: "Saket Courts, Patiala House Courts" },
];

async function api(url, body, token, method = "POST") {
  const response = await fetch(`${API}${url}`, { method: body ? method : "GET", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(`${url}: ${data.error}`);
  return data;
}

async function seed() {
  for (let i = 0; ; i += 1) {
    const ready = await fetch(`${API}/api/proxy-desk/config`).then((r) => r.ok).catch(() => false);
    if (ready) break;
    if (i > 120) throw new Error("The preview did not start.");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!saved) {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = `scrypt:${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
    await pool.query("INSERT INTO users (name, email, role, role_id, password_hash, email_verified_at) VALUES ('LC Admin', $1, 'admin', (SELECT id FROM roles WHERE name = 'admin'), $2, now())", [ACCOUNTS[0].email, hash]);
    const admin = (await api("/api/auth/strict/login", { email: ACCOUNTS[0].email, password, role: "admin" })).token;
    for (const account of ACCOUNTS.slice(1)) {
      const { token } = await api("/api/auth/strict/register", { ...account, password, stateBarCouncil: "Bar Council of Delhi", yearsPractice: 8, privacyConsent: true });
      const { courts } = await api("/api/proxy-desk/config");
      await api("/api/proxy-desk/profile", { enrol: account.enrollmentNo, phone: account.phone, courts: courts.filter((court) => account.practiceCourts.includes(court.name)).map((court) => court.id), sms_on: true, whatsapp_on: true }, token);
    }
    for (const item of (await api("/api/admin/verifications", null, admin)).verifications) await api(`/api/admin/verifications/${item.id}`, { status: "approved" }, admin, "PATCH");
    fs.writeFileSync(store, JSON.stringify({ password, secret, accounts: ACCOUNTS.map(({ email, name, role }) => ({ email, name, role })) }, null, 2), { mode: 0o600 });
  }
  console.log(`\nLegal Connect preview is ready at http://localhost:${PORT}\nTest accounts: ${store}\n`);
}
seed().catch((error) => { console.error(error); process.exit(1); });
