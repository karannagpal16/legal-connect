/**
 * Invoices an advocate raises in their own firm's name. Legal Connect is not a
 * party to them and cannot read them: contents are encrypted and only the
 * owner's own login reaches this file's addresses.
 *
 * Money is kept in paise. A number is given only when an invoice is issued.
 * After that it cannot be edited or deleted, only cancelled, so the year's
 * numbers have no gaps.
 */
const crypto = require("node:crypto");

const CLIENT_TYPES = ["individual", "small_business", "business"];
const TITLES = ["Invoice", "Fee memo", "Bill of supply"];
const MODES = ["UPI", "Bank transfer", "Cheque", "Cash", "Other"];
const MAX_PAISE = 100_000_000_00; // ten crore rupees
const DEFAULTS = {
  title: "Invoice", prefix: "INV", startAt: 1, pan: "", gstin: "", sac: "", accountName: "", accountNumber: "", ifsc: "", bank: "", upi: "", terms: "",
  // Suggested wording only. The screen tells the advocate to have their CA confirm it.
  note_individual: "No GST is charged. Legal services provided by an advocate to an individual are exempt.",
  note_small_business: "No GST is charged. The recipient is a business below the GST registration limit.",
  note_business: "GST on this invoice, if any, is payable by the recipient under reverse charge.",
  wordingChecked: false,
};
const LIMITS = { prefix: 10, pan: 10, gstin: 15, sac: 10, accountName: 80, accountNumber: 34, ifsc: 11, bank: 80, upi: 80, terms: 600, note_individual: 400, note_small_business: 400, note_business: 400 };

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const indiaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const text = (value, max) => String(value ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").trim().slice(0, max);
/** 1 April to 31 March, e.g. "2026-27". */
const financialYear = (date) => { const start = Number(date.slice(0, 4)) - (date.slice(5) < "04-01" ? 1 : 0); return `${start}-${String(start + 1).slice(2)}`; };
const paise = (value) => { const raw = String(value ?? "").trim(); return /^\d{1,9}(\.\d{1,2})?$/.test(raw) ? Math.round(Number(raw) * 100) : NaN; };
class Refused extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

function cleanSettings(body) {
  const value = { ...DEFAULTS };
  for (const [key, max] of Object.entries(LIMITS)) if (body[key] !== undefined) value[key] = text(body[key], max);
  for (const key of ["pan", "gstin", "ifsc", "prefix"]) value[key] = value[key].toUpperCase();
  value.title = TITLES.includes(body.title) ? body.title : DEFAULTS.title;
  value.wordingChecked = body.wordingChecked === true;
  value.startAt = Number(body.startAt ?? 1);
  if (!/^[A-Z0-9-]{1,10}$/.test(value.prefix)) throw new Refused("Use letters, numbers or a dash for the short code, for example RNA.");
  if (!Number.isInteger(value.startAt) || value.startAt < 1 || value.startAt > 99999) throw new Refused("Enter the first number to use, for example 1.");
  if (value.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(value.pan)) throw new Refused("Check the PAN. It has 5 letters, 4 numbers and 1 letter.");
  if (value.gstin && !/^\d{2}[A-Z0-9]{13}$/.test(value.gstin)) throw new Refused("Check the GSTIN. It has 15 characters.");
  if (value.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(value.ifsc)) throw new Refused("Check the IFSC. It has 11 characters.");
  if (value.upi && !/^[\w.-]+@[\w.-]+$/.test(value.upi)) throw new Refused("Check the UPI ID.");
  return value;
}

function cleanInvoice(body) {
  const invoice = {
    clientName: text(body.clientName, 120), clientAddress: text(body.clientAddress, 400), clientGstin: text(body.clientGstin, 15).toUpperCase(),
    clientType: CLIENT_TYPES.includes(body.clientType) ? body.clientType : "individual",
    matter: text(body.matter, 250), date: String(body.date || ""), dueDate: String(body.dueDate || "") || null, taxNote: text(body.taxNote, 400),
  };
  if (!invoice.clientName) throw new Refused("Enter the client's name.");
  if (!isDate(invoice.date)) throw new Refused("Enter the invoice date.");
  if (invoice.dueDate && (!isDate(invoice.dueDate) || invoice.dueDate < invoice.date)) throw new Refused("The due date cannot be before the invoice date.");
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > 30) throw new Refused("Add between 1 and 30 lines.");
  invoice.items = items.map((item) => {
    const line = { what: text(item?.what, 300), kind: item?.kind === "expense" ? "expense" : "fee", amount: paise(item?.amount) };
    if (!line.what) throw new Refused("Describe every line.");
    if (!(line.amount > 0)) throw new Refused(`Enter the amount for "${line.what.slice(0, 40)}".`);
    return line;
  });
  invoice.total = invoice.items.reduce((sum, item) => sum + item.amount, 0);
  if (invoice.total > MAX_PAISE) throw new Refused("The total is too large.");
  invoice.advance = body.advance ? paise(body.advance) : 0;
  if (!(invoice.advance >= 0 && invoice.advance <= invoice.total)) throw new Refused("The advance must be a valid amount, not more than the total.");
  return invoice;
}

const settled = (data) => data.advance + (data.payments || []).reduce((sum, item) => sum + item.amount + item.tds, 0);

function createChamberInvoices({ db, sendJson, readBody, getAuthUser, resolveDatabaseUserId, isUuid, encryptText, decryptText }) {
  const open = (sealed) => JSON.parse(decryptText(sealed));
  const seal = (value) => {
    const plain = JSON.stringify(value);
    const sealed = encryptText(plain);
    if (sealed === Buffer.from(plain).toString("base64")) throw new Refused("Invoices cannot be stored safely right now, so nothing was saved.", 503);
    return sealed;
  };
  const present = (row) => {
    const data = open(row.sealed);
    return { id: row.id, caseId: row.case_id, number: row.number, status: row.status, ...data, balance: row.status === "cancelled" ? 0 : data.total - settled(data) };
  };

  async function transaction(work) {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function settingsOf(userId, on = db) {
    const [row] = (await on.query("SELECT sealed FROM chamber_invoice_settings WHERE owner_id = $1", [userId])).rows;
    return { ...DEFAULTS, ...(row ? open(row.sealed) : {}) };
  }

  /** Only a private case of the same advocate can be named on an invoice. */
  async function ownCase(userId, caseId) {
    if (!caseId) return null;
    const [row] = isUuid(caseId) ? (await db.query("SELECT id FROM cases WHERE id = $1 AND user_id = $2 AND chamber_private", [caseId, userId])).rows : [];
    if (!row) throw new Refused("Case not found.", 404);
    return row.id;
  }

  /** Locks one invoice of this owner, lets `change` edit its contents, and saves it. */
  const edit = (userId, id, status, change) => transaction(async (client) => {
    const [row] = isUuid(id) ? (await client.query("SELECT * FROM chamber_invoices WHERE id = $1 AND owner_id = $2 FOR UPDATE", [id, userId])).rows : [];
    if (!row) throw new Refused("Invoice not found.", 404);
    if (row.status !== status) throw new Refused(status === "draft" ? "An issued invoice cannot be changed. Cancel it and make a new one." : "This can only be done on an issued invoice.", 409);
    const next = { status: row.status, number: row.number, case_id: row.case_id, fy: row.fy, seq: row.seq, ...(await change(open(row.sealed), client, row)) };
    const [saved] = (await client.query(
      "UPDATE chamber_invoices SET sealed = $2, status = $3, number = $4, case_id = $5, fy = $6, seq = $7, updated_at = now() WHERE id = $1 RETURNING *",
      [row.id, seal(next.data), next.status, next.number, next.case_id, next.fy, next.seq],
    )).rows;
    return present(saved);
  });

  const issue = (userId, id) => transaction(async (client) => {
    // One at a time per advocate, so two invoices can never take the same number.
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const [row] = isUuid(id) ? (await client.query("SELECT * FROM chamber_invoices WHERE id = $1 AND owner_id = $2 FOR UPDATE", [id, userId])).rows : [];
    if (!row) throw new Refused("Invoice not found.", 404);
    if (row.status !== "draft") throw new Refused("This invoice is already issued.", 409);
    const [look] = (await client.query("SELECT sealed FROM chamber_identity WHERE owner_id = $1", [userId])).rows;
    if (!look) throw new Refused("Set up your letterhead first, in Chamber look.", 409);
    const data = open(row.sealed);
    if (data.date > indiaToday()) throw new Refused("The invoice date is in the future.");
    const fy = financialYear(data.date);
    const [latest] = (await client.query("SELECT seq, sealed FROM chamber_invoices WHERE owner_id = $1 AND fy = $2 ORDER BY seq DESC LIMIT 1", [userId, fy])).rows;
    const lastDate = latest && open(latest.sealed).date;
    if (lastDate && data.date < lastDate) throw new Refused(`Your last invoice is dated ${lastDate.split("-").reverse().join("-")}. Use that date or a later one, so the numbers stay in order.`);
    const settings = await settingsOf(userId, client);
    const seq = latest ? latest.seq + 1 : settings.startFy === fy ? settings.startAt : 1;
    // What was printed must not change later, so the details are copied in. The logo is not: it is large and only decoration.
    const { logo, ...letterhead } = open(look.sealed);
    const [saved] = (await client.query(
      "UPDATE chamber_invoices SET sealed = $2, status = 'issued', fy = $3, seq = $4, number = $5, updated_at = now() WHERE id = $1 RETURNING *",
      [row.id, seal({ ...data, payments: [], printed: { letterhead, settings } }), fy, seq, `${settings.prefix}/${fy}/${String(seq).padStart(3, "0")}`],
    )).rows;
    return present(saved);
  });

  function pay(userId, id, body) {
    const payment = { id: crypto.randomUUID(), date: String(body.date || ""), amount: body.amount ? paise(body.amount) : 0, tds: body.tds ? paise(body.tds) : 0, mode: MODES.includes(body.mode) ? body.mode : "Other", ref: text(body.ref, 80) };
    if (!isDate(payment.date) || payment.date > indiaToday()) throw new Refused("Enter the date the money came. It cannot be in the future.");
    if (!(payment.amount >= 0) || !(payment.tds >= 0) || !(payment.amount + payment.tds > 0)) throw new Refused("Enter the amount received.");
    return edit(userId, id, "issued", (data) => {
      if (settled(data) + payment.amount + payment.tds > data.total) throw new Refused("This is more than the balance due.");
      // The count only goes up, so a removed receipt's number is never used again.
      const receipts = (data.receipts || 0) + 1;
      return { data: { ...data, receipts, payments: [...data.payments, { ...payment, no: receipts }] } };
    });
  }

  const list = async (userId) => (await db.query("SELECT * FROM chamber_invoices WHERE owner_id = $1 ORDER BY (status = 'draft') DESC, fy DESC, seq DESC, created_at DESC LIMIT 1000", [userId])).rows.map(present);

  async function handle(req, res, url) {
    const match = url.pathname.match(/^\/api\/my-chamber\/(?:(invoice-settings)|invoices(?:\/([^/]+)(?:\/(issue|cancel|payments)(?:\/([^/]+))?)?)?)$/);
    if (!match || !db.dbAvailable) return false;
    const done = (status, body) => { sendJson(res, status, body); return true; };
    const authUser = getAuthUser(req);
    if (!authUser) return done(401, { ok: false, error: "Login is required." });
    const userId = String(authUser.role) === "advocate" ? await resolveDatabaseUserId(authUser) : null;
    if (!userId) return done(403, { ok: false, error: "Advocate access required." });
    const [, isSettings, id, part, paymentId] = match;
    const action = `${req.method} ${isSettings ? "settings" : [id && "one", part, paymentId && "one"].filter(Boolean).join("/")}`;
    const body = ["POST", "PUT"].includes(req.method) ? await readBody(req) : {};
    try {
      switch (action) {
        case "GET ": {
          const cases = (await db.query("SELECT id, title, case_number, court FROM cases WHERE user_id = $1 AND chamber_private ORDER BY title", [userId])).rows;
          return done(200, { ok: true, today: indiaToday(), settings: await settingsOf(userId), invoices: await list(userId), cases: cases.map((row) => ({ id: row.id, label: [row.title, row.case_number, row.court].filter(Boolean).join(", ") })) });
        }
        case "PUT settings": {
          const settings = cleanSettings(body);
          // The first number is for the year it was chosen in; every later 1 April starts again at 1.
          const before = await settingsOf(userId);
          settings.startFy = before.startFy && before.startAt === settings.startAt ? before.startFy : financialYear(indiaToday());
          await db.query("INSERT INTO chamber_invoice_settings (owner_id, sealed) VALUES ($1, $2) ON CONFLICT (owner_id) DO UPDATE SET sealed = EXCLUDED.sealed, updated_at = now()", [userId, seal(settings)]);
          return done(200, { ok: true, settings });
        }
        case "POST ": {
          const [row] = (await db.query("INSERT INTO chamber_invoices (owner_id, case_id, sealed) VALUES ($1, $2, $3) RETURNING *", [userId, await ownCase(userId, body.caseId), seal(cleanInvoice(body))])).rows;
          return done(201, { ok: true, invoice: present(row) });
        }
        case "PUT one": {
          const caseId = await ownCase(userId, body.caseId);
          return done(200, { ok: true, invoice: await edit(userId, id, "draft", () => ({ data: cleanInvoice(body), case_id: caseId })) });
        }
        case "DELETE one": {
          const [gone] = isUuid(id) ? (await db.query("DELETE FROM chamber_invoices WHERE id = $1 AND owner_id = $2 AND status = 'draft' RETURNING id", [id, userId])).rows : [];
          return gone ? done(200, { ok: true }) : done(409, { ok: false, error: "Only a draft can be deleted. Cancel an issued invoice instead." });
        }
        case "POST one/issue": return done(200, { ok: true, invoice: await issue(userId, id) });
        case "POST one/cancel": {
          const reason = text(body.reason, 200);
          if (reason.length < 3) throw new Refused("Write why it is being cancelled.");
          return done(200, { ok: true, invoice: await edit(userId, id, "issued", (data) => {
            if (data.payments.length) throw new Refused("Remove the payments recorded on this invoice first.", 409);
            return { status: "cancelled", data: { ...data, cancelled: { reason, date: indiaToday() } } };
          }) });
        }
        case "POST one/payments": return done(201, { ok: true, invoice: await pay(userId, id, body) });
        case "DELETE one/payments/one": return done(200, { ok: true, invoice: await edit(userId, id, "issued", (data) => {
          if (!data.payments.some((item) => item.id === paymentId)) throw new Refused("Payment not found.", 404);
          return { data: { ...data, payments: data.payments.filter((item) => item.id !== paymentId) } };
        }) });
        default: return done(404, { ok: false, error: "Not found." });
      }
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return done(error.status, { ok: false, error: error.message });
    }
  }

  return { handle, list };
}

async function ensureChamberInvoiceSchema(query) {
  await query("CREATE TABLE IF NOT EXISTS chamber_invoice_settings (owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, sealed text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())");
  // Accounts must outlive the case file, so deleting a case only unlinks its invoices.
  await query(`CREATE TABLE IF NOT EXISTS chamber_invoices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    case_id uuid REFERENCES cases(id) ON DELETE SET NULL,
    status text NOT NULL DEFAULT 'draft', fy text, seq integer, number text,
    sealed text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, fy, seq), CHECK (status = 'draft' OR number IS NOT NULL)
  )`);
}

module.exports = { createChamberInvoices, ensureChamberInvoiceSchema, financialYear };
