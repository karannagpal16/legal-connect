/**
 * One demo chamber for showing Mera Chamber to a firm.
 *
 * LC Admin presses a button and gets a fresh login, shown once. Each press wipes
 * the demo chamber, signs everyone out of it and fills it with made-up data, so
 * no password is ever written in this (public) code. Only the account with
 * DEMO_EMAIL is touched: it is not verified, so it cannot book or take proxy
 * work, and its address can never receive mail.
 */
const crypto = require("node:crypto");

const DEMO_EMAIL = "demo@mera-chamber.invalid";
const day = (offset) => {
  // Courts do not sit on Sundays, so the sample dates avoid them.
  const date = new Date(Date.now() + offset * 86400000);
  const text = date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return new Date(text).getUTCDay() === 0 ? day(offset + (offset < 0 ? -1 : 1)) : text;
};

/** A one-page PDF with a correct index, so every viewer opens it. */
function samplePdf(lines) {
  const write = lines.map((line) => `(${line.replace(/[\\()]/g, "\\$&")}) Tj 0 -24 Td`).join("\n");
  const stream = `BT /F1 13 Tf 72 760 Td\n${write}\nET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n";
  const at = objects.map((object, index) => { const start = out.length; out += `${index + 1} 0 obj\n${object}\nendobj\n`; return start; });
  const index = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${index}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

function createChamberDemo({ db, sendJson, getAuthUser, canSeeAll, resolveDatabaseUserId, removeCase, hashPassword, createToken, port }) {
  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
  let busy = false;

  /** Fills the chamber through the same addresses the app uses, so every rule applies to the sample data too. */
  async function fill(token) {
    const call = async (method, url, body, headers = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${url}`, {
        method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...headers }, body: Buffer.isBuffer(body) ? body : JSON.stringify(body), signal: AbortSignal.timeout(20000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(`Demo ${url}: ${data.error}`);
      return data;
    };
    await call("PUT", "/api/my-chamber/identity", {
      firmName: "Sample & Associates", advocateName: "Demo Advocate", designation: "Advocate", tagline: "Advocates and Consultants", enrolment: "D/0000/2020",
      email: "chamber@example.com", phone: "+91 90000 00000", website: "", addresses: ["Chamber No. 000, Dwarka Courts Complex, New Delhi"], primary: "#17254e", accent: "#5b9038", style: "centre", logo: null, logoHasName: false,
    });
    const addCase = async (caseTitle, caseNumber, courtName, nextDate, extra = {}) => (await call("POST", "/api/cases", { caseTitle, caseNumber, courtName, nextDate, ...extra })).id;
    const main = await addCase("Gupta v. Sample Bank (made up)", "CS/101/2026", "Dwarka Courts", day(-20), { courtRoomNo: "204" });
    await call("POST", `/api/my-chamber/cases/${main}/hearings`, { date: day(-20), outcome: "adjourned", nextDate: day(0), nextPurpose: "evidence", note: "Bank asked for time to file its reply. Last opportunity given." });
    await addCase("State v. Example (made up)", "CC/55/2025", "Saket Courts", day(1), { courtRoomNo: "12" });
    await addCase("Sharma v. Verma (made up)", "CS/9/2026", "Tis Hazari Courts", day(-3));
    await addCase("Mehta v. Sample Builders (made up)", "CC/310/2026", "Rohini Courts", day(5));
    await addCase("In re: Sample Trust (made up)", "MISC/4/2026", "Delhi High Court", null);
    const page = `/api/my-chamber/cases/${main}`;
    const paper = await call("POST", `${page}/papers`, samplePdf(["SAMPLE ORDER (made up)", "Gupta v. Sample Bank, CS/101/2026", "The defendant seeks time to file its reply.", "Last opportunity is given. List for evidence."]), { "Content-Type": "application/pdf", "X-File-Name": "Sample%20order.pdf", "X-Paper-Kind": "Order" });
    await call("POST", `${page}/tasks`, { title: "Prepare the evidence affidavit", due: day(1) });
    await call("POST", `${page}/tasks`, { title: "Call the client about the original documents", due: day(2) });
    await call("POST", `/api/cases/${main}/updates`, { message: "Client to bring the original loan papers. Cross-check the dates in paragraph 7.", updateType: "note" });
    const client = await call("POST", "/api/my-chamber/clients", { name: "Meera Gupta (made up)", caseIds: [main] });
    await call("POST", `${page}/client/updates`, { message: "The bank asked for more time. The court gave it a last opportunity. You do not need to come on the next date." });
    await call("PUT", `${page}/client/papers/${paper.id}`, { shared: true });
    await call("PUT", "/api/my-chamber/invoice-settings", { title: "Invoice", prefix: "DEMO", startAt: 1, terms: "Sample only. Not a real invoice." });
    const invoice = { caseId: main, clientName: "Meera Gupta (made up)", clientAddress: "12, Sample Road\nNew Delhi 110001", clientType: "individual", matter: "Gupta v. Sample Bank, CS/101/2026", items: [{ what: "Drafting and filing of plaint", kind: "fee", amount: "45000" }, { what: "Court fee", kind: "expense", amount: "1250" }], advance: "10000" };
    const { invoice: made } = await call("POST", "/api/my-chamber/invoices", { ...invoice, date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) });
    await call("POST", `/api/my-chamber/invoices/${made.id}/issue`, {});
    await call("POST", `/api/my-chamber/invoices/${made.id}/payments`, { date: made.date, amount: "20000", mode: "UPI", ref: "SAMPLE" });
    return { path: `/my-case/${client.code}`, loginId: client.loginId, password: client.password };
  }

  async function make() {
    const password = Array.from({ length: 3 }, () => crypto.randomBytes(3).toString("hex")).join("-");
    const hash = hashPassword(password);
    let [user] = await rows("SELECT id, role FROM users WHERE lower(email) = $1 LIMIT 1", [DEMO_EMAIL]);
    if (user) {
      await db.query("UPDATE users SET password_hash = $2, name = 'Demo Advocate', role = 'advocate', role_id = (SELECT id FROM roles WHERE name = 'advocate') WHERE id = $1", [user.id, hash]);
      await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [user.id]);
    } else {
      [user] = await rows("INSERT INTO users (name, email, role, role_id, password_hash, email_verified_at) VALUES ('Demo Advocate', $1, 'advocate', (SELECT id FROM roles WHERE name = 'advocate'), $2, now()) RETURNING id", [DEMO_EMAIL, hash]);
    }
    await db.query("INSERT INTO profile_advocates (user_id, display_name, verification_status) VALUES ($1, 'Demo Advocate', 'pending') ON CONFLICT (user_id) DO UPDATE SET verification_status = 'pending'", [user.id]);
    for (const row of await rows("SELECT * FROM cases WHERE user_id = $1", [user.id])) {
      if ((await removeCase(row)) !== 200) throw new Error("An old demo case could not be cleared.");
    }
    for (const table of ["chamber_clients", "chamber_invoices", "chamber_invoice_settings", "chamber_identity"]) await db.query(`DELETE FROM ${table} WHERE owner_id = $1`, [user.id]);
    await db.query("DELETE FROM notifications WHERE user_id = $1", [user.id]);
    const client = await fill(await createToken({ id: user.id, name: "Demo Advocate", email: DEMO_EMAIL, role: "advocate" }));
    await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [user.id]);
    return { email: DEMO_EMAIL, password, client };
  }

  async function handle(req, res, url) {
    if (url.pathname !== "/api/admin/demo-chamber" || !db.dbAvailable) return false;
    const done = (status, body) => { sendJson(res, status, body); return true; };
    const authUser = getAuthUser(req);
    if (!authUser || !canSeeAll(authUser) || !(await resolveDatabaseUserId(authUser))) return done(403, { ok: false, error: "Admin access required." });
    if (req.method === "GET") {
      const [user] = await rows("SELECT 1 FROM users WHERE lower(email) = $1", [DEMO_EMAIL]);
      return done(200, { ok: true, exists: Boolean(user), email: DEMO_EMAIL });
    }
    if (req.method !== "POST") return done(404, { ok: false, error: "Not found." });
    if (busy) return done(409, { ok: false, error: "The demo is already being prepared. Wait a moment." });
    busy = true;
    try {
      return done(201, { ok: true, ...(await make()) });
    } catch (error) {
      console.error("demo chamber failed:", error.message);
      return done(500, { ok: false, error: "The demo could not be prepared. Please try again." });
    } finally {
      busy = false;
    }
  }

  return { handle };
}

module.exports = { createChamberDemo, DEMO_EMAIL };
