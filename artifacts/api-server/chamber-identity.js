/**
 * The look of an advocate's chamber: firm name, logo, colours and the details
 * printed on the letterhead. Only the chamber owner can read or change it, and
 * it is stored encrypted. The visiting card itself is never sent here: the
 * browser reads its colours and logo on the advocate's own device.
 */
const LIMITS = { firmName: 80, advocateName: 80, designation: 60, tagline: 80, enrolment: 40, email: 120, phone: 60, website: 120 };
const COLOUR = /^#[0-9a-f]{6}$/i;
const STYLES = ["centre", "side", "band"];
const LOGO_PREFIX = "data:image/png;base64,";
const MAX_LOGO_BYTES = 400 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Returns { value } or { error }. Unknown fields are dropped. */
function cleanIdentity(body) {
  const value = {};
  for (const [key, max] of Object.entries(LIMITS)) {
    value[key] = String(body?.[key] ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
    if (value[key].length > max) return { error: `Keep the ${key.replace(/([A-Z])/g, " $1").toLowerCase()} under ${max} characters.` };
  }
  if (!value.firmName) return { error: "Enter your firm or chamber name." };
  if (!value.advocateName) return { error: "Enter your name." };
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) return { error: "Check the email address." };
  value.addresses = (Array.isArray(body.addresses) ? body.addresses : []).map((line) => String(line ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim()).filter(Boolean);
  if (value.addresses.length > 4 || value.addresses.some((line) => line.length > 160)) return { error: "Add up to 4 addresses of 160 characters each." };
  for (const key of ["primary", "accent"]) {
    if (!COLOUR.test(String(body[key] || ""))) return { error: "Choose both colours." };
    value[key] = body[key].toLowerCase();
  }
  value.style = STYLES.includes(body.style) ? body.style : "centre";
  value.logo = null;
  value.logoHasName = body.logoHasName === true;
  if (body.logo) {
    const text = String(body.logo);
    const bytes = text.startsWith(LOGO_PREFIX) ? Buffer.from(text.slice(LOGO_PREFIX.length), "base64") : Buffer.alloc(0);
    if (!bytes.subarray(0, 8).equals(PNG)) return { error: "The logo must be a picture." };
    if (bytes.length > MAX_LOGO_BYTES) return { error: "The logo is too large. Choose a smaller area." };
    value.logo = LOGO_PREFIX + bytes.toString("base64");
  }
  return { value };
}

function createChamberIdentity({ db, sendJson, readBody, getAuthUser, resolveDatabaseUserId, encryptText, decryptText }) {
  async function handle(req, res, url) {
    if (url.pathname !== "/api/my-chamber/identity" || !["GET", "PUT", "DELETE"].includes(req.method) || !db.dbAvailable) return false;
    const done = (status, body) => { sendJson(res, status, body); return true; };
    const authUser = getAuthUser(req);
    if (!authUser) return done(401, { ok: false, error: "Login is required." });
    const userId = String(authUser.role) === "advocate" ? await resolveDatabaseUserId(authUser) : null;
    if (!userId) return done(403, { ok: false, error: "Advocate access required." });

    if (req.method === "DELETE") {
      await db.query("DELETE FROM chamber_identity WHERE owner_id = $1", [userId]);
      return done(200, { ok: true, identity: null });
    }
    if (req.method === "PUT") {
      const { value, error } = cleanIdentity(await readBody(req));
      if (error) return done(400, { ok: false, error });
      await db.query(
        "INSERT INTO chamber_identity (owner_id, sealed) VALUES ($1, $2) ON CONFLICT (owner_id) DO UPDATE SET sealed = EXCLUDED.sealed, updated_at = now()",
        [userId, encryptText(JSON.stringify(value))],
      );
      return done(200, { ok: true, identity: value });
    }
    const [row] = (await db.query("SELECT sealed FROM chamber_identity WHERE owner_id = $1", [userId])).rows;
    if (row) return done(200, { ok: true, identity: JSON.parse(decryptText(row.sealed)) });
    const [known] = (await db.query("SELECT u.name, u.email, u.phone, p.office_address FROM users u LEFT JOIN profile_advocates p ON p.user_id = u.id WHERE u.id = $1", [userId])).rows;
    return done(200, { ok: true, identity: null, suggested: { advocateName: known?.name || "", email: known?.email || "", phone: known?.phone || "", addresses: known?.office_address ? [known.office_address] : [] } });
  }
  return { handle };
}

const ensureChamberIdentitySchema = (query) => query(`CREATE TABLE IF NOT EXISTS chamber_identity (
  owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sealed text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
)`);

module.exports = { createChamberIdentity, ensureChamberIdentitySchema, cleanIdentity };
