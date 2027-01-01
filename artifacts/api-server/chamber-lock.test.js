/** Runs the real server against a real (in-memory) database and tries to read a private case as LC. */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

for (const key of Object.keys(process.env)) if (/^(RAZORPAY|WEBHOOK|TWILIO|MSG91|WHATSAPP|RESEND|SENDGRID|S3|AWS|ANTHROPIC|LC_DESK|SMS_|CLOUDINARY)/.test(key)) delete process.env[key];
for (const key of ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RESEND_API_KEY", "TWILIO_ACCOUNT_SID", "MSG91_AUTH_KEY", "WHATSAPP_ACCESS_TOKEN", "ANTHROPIC_API_KEY"]) process.env[key] = "";
const PORT = 20000 + crypto.randomInt(20000);
Object.assign(process.env, { NODE_ENV: "development", PORT: String(PORT), DATABASE_URL: "postgres://test@localhost/test", SESSION_SECRET: crypto.randomBytes(32).toString("hex"), PGPOOL_MAX: "1" });
const { createPglitePool } = require("./scripts/pglite-pool");
const pool = createPglitePool();
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return request === "pg" ? { Pool: function Pool() { return pool; } } : load.call(this, request, ...rest);
};

const TITLE = "ZQTITLE v State", NUMBER = "ZQNUM/77/2026", COURT = "ZQCOURT Saket", NOTES = "ZQNOTES secret", DIARY = "ZQDIARY client admits", TASK = "ZQTASK draft reply";
const SECRETS = /ZQ(CLIENT|UPDATE|PAPER|TITLE|NUM|COURT|NOTES|DIARY|TASK|STAGE)/;
const users = {};
const password = crypto.randomBytes(12).toString("base64url");
const sql = async (text, params) => (await pool.query(text, params)).rows;

async function call(who, method, url, body) {
  const response = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method, headers: { "Content-Type": "application/json", ...(who ? { Authorization: `Bearer ${users[who].token}` } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, text, data };
}
async function ok(who, method, url, body) {
  const result = await call(who, method, url, body);
  assert.ok(result.status < 300, `${who} ${method} ${url}: ${result.status} ${result.text.slice(0, 200)}`);
  return result.data;
}
const soon = (days) => new Date(Date.now() + days * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const PDF = Buffer.from("%PDF-1.4 ZQPAPER client confession");
const sendPaper = (who, key, data, type = "application/pdf", name = "ZQPAPER order.pdf") => fetch(`http://127.0.0.1:${PORT}/api/my-chamber/cases/${key}/papers`, {
  method: "POST", headers: { Authorization: `Bearer ${users[who].token}`, "Content-Type": type, "X-File-Name": encodeURIComponent(name), "X-Paper-Kind": "Order" }, body: data,
});

/** Every plain GET address the server knows, read from its own source, so new list pages are covered too. */
function listAddresses() {
  const found = new Set();
  for (const file of fs.readdirSync(__dirname).filter((name) => name.endsWith(".js") && !name.endsWith(".test.js"))) {
    for (const match of fs.readFileSync(path.join(__dirname, file), "utf8").matchAll(/path(?:name)? === ['"](\/api\/[^'"]+)['"]/g)) found.add(match[1]);
  }
  return [...found].filter((url) => !/logout/.test(url));
}
async function sweep(who) {
  for (const url of listAddresses()) {
    const result = await call(who, "GET", url);
    assert.ok(!SECRETS.test(result.text), `${who} can see a private case at ${url}: ${result.text.match(SECRETS)}`);
  }
}

let id, chamberId, paperId;
test.before(async () => {
  require("./server");
  for (let i = 0; ; i += 1) {
    if (await fetch(`http://127.0.0.1:${PORT}/api/proxy-desk/config`).then((r) => r.ok).catch(() => false)) break;
    assert.ok(i < 120, "server did not start");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = `scrypt:${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
  for (const [key, role] of [["admin", "admin"], ["owner", "advocate"], ["junior", "advocate"], ["stranger", "advocate"], ["client", "client"]]) {
    const [user] = await sql("INSERT INTO users (name, email, role, role_id, password_hash, email_verified_at) VALUES ($1, $2, $3, (SELECT id FROM roles WHERE name = $3), $4, now()) RETURNING id", [key, `${key}@lock.test`, role, hash]);
    users[key] = { id: user.id };
    if (role === "advocate") await sql("INSERT INTO profile_advocates (user_id, display_name, verification_status) VALUES ($1, $2, 'approved')", [user.id, key]);
    users[key].token = (await ok(null, "POST", "/api/auth/strict/login", { email: `${key}@lock.test`, password, role })).token;
  }
  const saved = await ok("owner", "POST", "/api/cases", { caseTitle: TITLE, caseNumber: NUMBER, courtName: COURT, notes: NOTES, nextDate: soon(5) });
  id = saved.id;
  [{ id: chamberId }] = await sql("INSERT INTO chambers (owner_id, name) VALUES ($1, 'Owner chamber') ON CONFLICT (owner_id) DO UPDATE SET updated_at = now() RETURNING id", [users.owner.id]);
  await ok("owner", "POST", `/api/cases/${id}/updates`, { message: DIARY });
  await ok("owner", "POST", "/api/case-updates", { caseId: id, message: `${DIARY} two` });
  await ok("owner", "PATCH", `/api/workspaces/advocate/cases/${id}/status`, { stage: "ZQSTAGE evidence" });
  await ok("owner", "PUT", `/api/cases/${id}`, { nextDate: soon(6), judgeName: "A Judge", status: "Pending" });
  await ok("owner", "POST", `/api/chamber/today/hearings/${id}/assign`, { hearingDate: soon(6), assignedTo: users.owner.id });
  const paper = await sendPaper("owner", id, PDF);
  assert.equal(paper.status, 201);
  paperId = (await paper.json()).id;
});
test.after(() => setTimeout(() => process.exit(process.exitCode || 0), 50));

const casePaths = (key) => [
  ["GET", `/api/cases/${key}`], ["PUT", `/api/cases/${key}`, { title: "x" }], ["DELETE", `/api/cases/${key}`], ["GET", `/api/cases/${key}/health`], ["GET", `/api/cases/${key}/updates`],
  ["POST", `/api/cases/${key}/updates`, { message: "a long enough message", publishImmediately: true }], ["GET", `/api/cases/${key}/communications`], ["POST", `/api/cases/${key}/communications`, { summary: "hello" }],
  ["POST", `/api/cases/${key}/complete`, {}], ["POST", `/api/cases/${key}/documents`, {}], ["GET", `/api/cases/${key}/documents/${crypto.randomUUID()}`], ["GET", `/api/cases/${key}/privacy`], ["PUT", `/api/cases/${key}/privacy`, { dateHelp: true, support: true }],
  ["POST", `/api/admin/cases/${key}/assign`, { advocateId: users.stranger.id }], ["POST", `/api/admin/cases/${key}/lc-message`, { message: "a long enough message" }], ["POST", "/api/case-updates", { caseId: key, message: "hello there" }],
  ["GET", `/api/my-chamber/cases/${key}`], ["POST", `/api/my-chamber/cases/${key}/hearings`, { date: soon(-1), outcome: "heard" }], ["POST", `/api/my-chamber/cases/${key}/papers`, {}],
  ["GET", `/api/my-chamber/cases/${key}/papers/${paperId}`], ["DELETE", `/api/my-chamber/cases/${key}/papers/${paperId}`], ["POST", `/api/my-chamber/cases/${key}/tasks`, { title: "peek" }],
  ["GET", `/api/my-chamber/cases/${key}/client`], ["POST", `/api/my-chamber/cases/${key}/client/updates`, { message: "peek" }], ["PUT", `/api/my-chamber/cases/${key}/client/papers/${paperId}`, { shared: true }],
  ["POST", "/api/chamber/tasks", { caseId: key, title: "peek" }], ["POST", `/api/chamber/today/hearings/${key}/assign`, { hearingDate: soon(6), assignedTo: users.stranger.id }], ["POST", "/api/reminders/ndoh/schedule", { caseId: key, nextDate: soon(6) }],
];

test("LC is refused on every address that names a private case", async () => {
  for (const key of [id, id.toUpperCase(), id.replace(/-/g, "")]) {
    for (const [method, url, body] of casePaths(key)) {
      const result = await call("admin", method, url, body);
      assert.equal(result.status, 403, `${method} ${url} gave ${result.status} ${result.text.slice(0, 120)}`);
      assert.ok(!SECRETS.test(result.text), url);
    }
  }
  assert.equal((await call("admin", "PUT", `/api/admin/date-help/${id}`, { nextDate: soon(9) })).status, 403);
  assert.equal((await call("admin", "GET", `/api/admin/support-view/${id}`)).status, 403);
  const [note] = await sql("SELECT id FROM case_updates WHERE case_id = $1 LIMIT 1", [id]);
  for (const url of [`/api/admin/pending-updates/${note.id}/approve`, `/api/admin/updates/${note.id}/approve`]) assert.equal((await call("admin", "POST", url, {})).status, 403);
});

test("no list, count, alert, log or live feed shows LC a private case", async () => {
  assert.ok(listAddresses().length > 60);
  await sweep("admin");
  await sweep("stranger");
  await sweep("client");
  assert.equal((await sql("SELECT 1 FROM notifications WHERE user_id = $1 AND (message ~ 'ZQ' OR payload->>'caseId' = $2)", [users.admin.id, id])).length, 0);
  assert.equal((await sql("SELECT 1 FROM platform_events WHERE targets->>'caseId' = $1", [id])).length, 0);
  assert.equal((await sql("SELECT 1 FROM audit_logs WHERE target_id = $1", [id])).length, 0);
  assert.equal((await sql("SELECT 1 FROM case_updates WHERE case_id = $1 AND status <> 'chamber_only'", [id])).length, 0);
});

test("another advocate and a client cannot tell the case exists", async () => {
  for (const who of ["stranger", "client"]) {
    for (const [method, url, body] of casePaths(id)) {
      const result = await call(who, method, url, body);
      assert.ok([403, 404].includes(result.status), `${who} ${method} ${url} gave ${result.status}`);
      assert.ok(!SECRETS.test(result.text), url);
    }
  }
});

test("the advocate has everything, with no LC review", async () => {
  const mine = (await ok("owner", "GET", "/api/cases")).find((item) => item.id === id);
  assert.equal(mine.chamberPrivate, true);
  assert.equal(mine.status, "Pending");
  assert.equal(mine.nextDate, soon(6));
  const notes = (await ok("owner", "GET", `/api/cases/${id}/updates`)).updates;
  assert.ok(notes.some((item) => item.message === DIARY));
  assert.ok((await ok("owner", "GET", "/api/workspaces/advocate")).cases.some((item) => item.id === id));
  assert.ok((await ok("owner", "GET", `/api/chamber/today?date=${soon(6)}`)).hearings.some((item) => item.matterId === id));
  const copy = await call("owner", "GET", "/api/my-chamber/export");
  for (const text of [TITLE, NUMBER, COURT, NOTES, DIARY]) assert.ok(copy.text.includes(text), text);
});

test("a junior sees only what they are given, and nothing after leaving", async () => {
  await sql("INSERT INTO chamber_members (chamber_id, user_id, display_name, member_role, status) VALUES ($1, $2, 'junior', 'associate', 'active')", [chamberId, users.junior.id]);
  await sweep("junior");
  assert.equal((await call("junior", "GET", `/api/cases/${id}`)).status, 404);
  assert.equal((await ok("junior", "GET", `/api/chamber/today?date=${soon(6)}`)).hearings.length, 0);

  // Today shows one chamber, and an advocate's own comes first. Merging the two is a later step.
  await sql("DELETE FROM chambers WHERE owner_id = $1", [users.junior.id]);
  await ok("owner", "POST", `/api/chamber/today/hearings/${id}/assign`, { hearingDate: soon(6), assignedTo: users.junior.id });
  assert.equal((await ok("junior", "GET", `/api/chamber/today?date=${soon(6)}`)).hearings.length, 1);
  await ok("junior", "POST", `/api/chamber/today/hearings/${id}/accept`, { hearingDate: soon(6) });
  assert.equal((await call("junior", "GET", `/api/cases/${id}/updates`)).status, 403, "one hearing does not open the whole file");
  assert.equal((await call("junior", "DELETE", `/api/cases/${id}`)).status, 403);
  for (const url of [`/api/my-chamber/cases/${id}`, `/api/my-chamber/cases/${id}/papers/${paperId}`]) assert.equal((await call("junior", "GET", url)).status, 403);
  assert.equal((await sendPaper("junior", id, PDF)).status, 403);

  await sql("UPDATE chamber_members SET status = 'removed' WHERE user_id = $1", [users.junior.id]);
  assert.equal((await call("junior", "POST", `/api/chamber/today/hearings/${id}/accept`, { hearingDate: soon(6) })).status, 404);
});

test("date help shows LC only the title, number, court and dates, and is recorded", async () => {
  await ok("owner", "PUT", `/api/cases/${id}/privacy`, { dateHelp: true });
  const { cases } = await ok("admin", "GET", "/api/admin/date-help");
  assert.deepEqual(Object.keys(cases[0]).sort(), ["caseNumber", "court", "id", "lastDate", "nextDate", "title"]);
  for (const [method, url, body] of casePaths(id)) assert.equal((await call("admin", method, url, body)).status, 403, `${method} ${url}`);
  assert.equal((await call("admin", "PUT", `/api/admin/date-help/${id}`, { nextDate: "2027-02-31" })).status, 400);
  assert.equal((await call("admin", "PUT", `/api/admin/date-help/${id}`, { lastDate: soon(9), nextDate: soon(6) })).status, 400);
  await ok("admin", "PUT", `/api/admin/date-help/${id}`, { lastDate: soon(6), nextDate: soon(30), notes: "overwrite", title: "overwrite" });
  const [row] = await sql("SELECT * FROM cases WHERE id = $1", [id]);
  assert.deepEqual([row.title, row.notes, row.last_date, row.next_date], [TITLE, NOTES, soon(6), soon(30)]);
  assert.equal((await ok("owner", "GET", "/api/cases")).find((item) => item.id === id).nextDate, soon(30), "the advocate sees the new date");
  const { record } = await ok("owner", "GET", `/api/cases/${id}/privacy`);
  assert.ok(record.some((item) => item.lc && item.detail.includes(soon(30))));
  assert.equal((await sql("SELECT 1 FROM notifications WHERE user_id = $1 AND event_type = 'chamber_dates_updated'", [users.owner.id])).length, 1);
  await ok("owner", "PUT", `/api/cases/${id}/privacy`, { dateHelp: false });
  assert.equal((await ok("admin", "GET", "/api/admin/date-help")).cases.length, 0);
  assert.equal((await call("admin", "PUT", `/api/admin/date-help/${id}`, { nextDate: soon(40) })).status, 403);
  await sweep("admin");
});

test("support access is opened only by the advocate, recorded, and ends by itself", async () => {
  assert.equal((await call("admin", "GET", `/api/admin/support-view/${id}`)).status, 403);
  await ok("owner", "PUT", `/api/cases/${id}/privacy`, { support: true });
  assert.ok((await ok("admin", "GET", `/api/admin/support-view/${id}`)).updates.some((item) => item.message === DIARY));
  assert.equal((await call("admin", "PUT", `/api/cases/${id}`, { title: "x" })).status, 403, "support is for reading only");
  const { record } = await ok("owner", "GET", `/api/cases/${id}/privacy`);
  assert.equal(record.filter((item) => item.action === "lc_opened").length, 1);
  await sql("UPDATE cases SET lc_support_until = now() - interval '1 second' WHERE id = $1", [id]);
  assert.equal((await call("admin", "GET", `/api/admin/support-view/${id}`)).status, 403);
  await sweep("admin");
});

test("LC cannot take over the advocate's sign-in to get at the case", async () => {
  for (const key of [users.owner.id, users.owner.id.replace(/-/g, "")]) {
    assert.equal((await call("admin", "PUT", `/api/users/${key}`, { email: "lc@lock.test" })).status, 409);
    assert.equal((await call("admin", "PUT", `/api/users/${key}`, { phone: "9999999999" })).status, 409);
  }
  await ok("admin", "PUT", `/api/users/${users.owner.id}`, { name: "Owner Renamed", email: "owner@lock.test" });
});

test("cases LC runs itself still work as before", async () => {
  const [lcCase] = await sql("INSERT INTO cases (user_id, title, court, case_number, status, payload) VALUES ($1, 'Client matter', 'Saket', 'C/1', 'Active', '{}') RETURNING id", [users.client.id]);
  assert.ok((await ok("admin", "GET", "/api/cases")).some((item) => item.id === lcCase.id));
  await ok("admin", "GET", `/api/cases/${lcCase.id}`);
  await ok("admin", "POST", `/api/admin/cases/${lcCase.id}/assign`, { advocateId: users.stranger.id });
  await ok("stranger", "POST", `/api/cases/${lcCase.id}/updates`, { message: "Heard and adjourned today." });
  assert.equal((await ok("admin", "GET", "/api/admin/pending-updates")).pendingUpdates.length, 1);
});

test("restarting makes older cases private without touching LC's own", async () => {
  const { ensureChamberLockSchema } = require("./chamber-lock");
  const [old] = await sql("INSERT INTO cases (user_id, title, payload) VALUES ($1, 'Old own case', '{}') RETURNING id", [users.owner.id]);
  const [booked] = await sql("INSERT INTO cases (user_id, title, payload) VALUES ($1, 'Booked', '{\"bookingId\":\"b1\"}') RETURNING id", [users.owner.id]);
  await ensureChamberLockSchema((text, params) => pool.query(text, params));
  const flag = async (key) => (await sql("SELECT chamber_private FROM cases WHERE id = $1", [key]))[0].chamber_private;
  assert.deepEqual([await flag(old.id), await flag(booked.id)], [true, false]);
});

test("the chamber's identity is private, checked and stored encrypted", async () => {
  const url = "/api/my-chamber/identity";
  const png = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString("base64")}`;
  const good = { firmName: "ZQTITLE & Associates", advocateName: "Owner", addresses: ["Chamber 1", " "], primary: "#1A2B5C", accent: "#2e7d32", style: "side", logo: png, extra: "dropped" };
  assert.equal((await ok("owner", "GET", url)).suggested.email, "owner@lock.test");
  for (const bad of [{ firmName: "" }, { primary: "red" }, { logo: "data:image/svg+xml;base64,PHN2Zz4=" }, { logo: "https://x.test/a.png" }, { email: "nope" }, { addresses: ["a", "b", "c", "d", "e"] }]) {
    assert.equal((await call("owner", "PUT", url, { ...good, ...bad })).status, 400, JSON.stringify(bad));
  }
  const { identity } = await ok("owner", "PUT", url, good);
  assert.deepEqual([identity.primary, identity.addresses, identity.extra], ["#1a2b5c", ["Chamber 1"], undefined]);
  assert.deepEqual((await ok("owner", "GET", url)).identity, identity);
  assert.equal((await ok("stranger", "GET", url)).identity, null);
  for (const who of ["admin", "client"]) assert.equal((await call(who, "GET", url)).status, 403);
  assert.ok(!SECRETS.test((await sql("SELECT sealed FROM chamber_identity"))[0].sealed));
  await sweep("admin");
  await ok("owner", "DELETE", url);
  assert.equal((await ok("owner", "GET", url)).identity, null);
});

test("papers are stored encrypted, checked, and come back unchanged", async () => {
  const [stored] = await sql("SELECT sealed FROM chamber_papers WHERE id = $1", [paperId]);
  assert.ok(!Buffer.from(stored.sealed).includes("ZQPAPER"));
  const url = `/api/my-chamber/cases/${id}/papers/${paperId}`;
  const back = await fetch(`http://127.0.0.1:${PORT}${url}`, { headers: { Authorization: `Bearer ${users.owner.token}` } });
  assert.deepEqual(Buffer.from(await back.arrayBuffer()), PDF);
  assert.match(back.headers.get("content-disposition"), /^attachment/);
  assert.equal((await sendPaper("owner", id, Buffer.from("<html>"), "text/html")).status, 415);
  assert.equal((await sendPaper("owner", id, Buffer.from("<html> not a pdf"))).status, 400);
  assert.equal((await sendPaper("owner", id, Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)])).catch(() => ({ status: 413 }))).status, 413);
  await sql("INSERT INTO chamber_papers (case_id, file_name, kind, mime_type, size_bytes, sealed) VALUES ($1, 'big', 'Other', 'application/pdf', $2, '')", [id, 100 * 1024 * 1024 - 5]);
  assert.match((await (await sendPaper("owner", id, PDF)).json()).error, /full/);
  await sql("DELETE FROM chamber_papers WHERE file_name = 'big'");
  // A paper's id is no use through another case.
  const [other] = await sql("INSERT INTO cases (user_id, title, chamber_private) VALUES ($1, 'Other', true) RETURNING id", [users.stranger.id]);
  assert.equal((await call("stranger", "GET", `/api/my-chamber/cases/${other.id}/papers/${paperId}`)).status, 404);
  assert.ok((await call("owner", "GET", "/api/my-chamber/export")).text.includes("ZQPAPER order.pdf"));
});

test("recording a hearing moves LDOH and NDOH, and keeps the history", async () => {
  const { id: key } = await ok("owner", "POST", "/api/cases", { caseTitle: "ZQTITLE two", caseNumber: "ZQNUM/2", courtName: "Dwarka", nextDate: soon(-2) });
  const hearing = (body) => call("owner", "POST", `/api/my-chamber/cases/${key}/hearings`, body);
  const dates = async () => { const { brief } = await ok("owner", "GET", `/api/my-chamber/cases/${key}`); return [brief.lastDate, brief.nextDate]; };
  const day = (date = "") => ok("owner", "GET", `/api/my-chamber/day?date=${date}`);
  const has = (list) => list.some((item) => item.id === key);
  assert.ok(has((await day()).overdue), "a past date with no result is shown");
  for (const bad of [{ date: soon(1) }, { date: "2026-02-31" }, { outcome: "won" }, { nextDate: soon(-2) }, { outcome: "disposed", nextDate: soon(9) }, { nextPurpose: "lunch" }]) {
    assert.equal((await hearing({ date: soon(-2), outcome: "adjourned", ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await hearing({ date: soon(-2), outcome: "adjourned", nextDate: soon(3), nextPurpose: "evidence", note: "ZQNOTES adjourned" })).status, 201);
  assert.deepEqual(await dates(), [soon(-2), soon(3)]);
  assert.ok(!has((await day()).overdue) && has((await day()).coming) && has((await day(soon(3))).hearings) && has((await day(soon(-2))).hearings));
  assert.equal((await hearing({ date: soon(-30), outcome: "heard", nextDate: soon(-2) })).data.historyOnly, true);
  assert.deepEqual(await dates(), [soon(-2), soon(3)], "an older hearing does not disturb the dates");
  await hearing({ date: soon(-2), outcome: "part_heard", nextDate: soon(4) });
  assert.deepEqual(await dates(), [soon(-2), soon(4)], "the same date can be corrected");
  const page = await ok("owner", "GET", `/api/my-chamber/cases/${key}`);
  assert.deepEqual(page.hearings.map((item) => [item.date, item.outcome]), [[soon(-2), "part_heard"], [soon(-30), "heard"]]);

  await ok("owner", "POST", `/api/my-chamber/cases/${key}/tasks`, { title: "ZQTASK file reply", due: soon(1) });
  const [task] = (await day()).tasks.filter((item) => item.caseId === key);
  assert.equal(task.due, soon(1));
  await ok("owner", "PATCH", `/api/my-chamber/cases/${key}/tasks/${task.id}`, { done: true });
  assert.ok(!has((await day()).tasks.map((item) => ({ id: item.caseId }))));

  await hearing({ date: soon(0), outcome: "disposed" });
  assert.deepEqual(await dates(), [soon(0), null]);
  assert.ok(!has((await day()).undated));
  await sweep("admin");
  await sweep("stranger");
  await ok("owner", "DELETE", `/api/cases/${key}`);
});

test("invoices are numbered without gaps, frozen once issued, and private", async () => {
  const { financialYear } = require("./chamber-invoices");
  assert.deepEqual(["2026-03-31", "2026-04-01", "2027-01-01"].map(financialYear), ["2025-26", "2026-27", "2026-27"]);
  const base = "/api/my-chamber/invoices", today = soon(0), fy = financialYear(today);
  const good = { caseId: id, clientName: "ZQTITLE client", clientType: "business", date: today, taxNote: "note", items: [{ what: "ZQNOTES drafting", amount: "10000.50" }, { what: "Court fee", kind: "expense", amount: "500" }], advance: "500.50" };
  const draft = async (change) => (await ok("owner", "POST", base, { ...good, ...change })).invoice;
  for (const bad of [{ clientName: "" }, { items: [] }, { items: [{ what: "x", amount: "-5" }] }, { items: [{ what: "x", amount: "1.234" }] }, { advance: "99999" }, { date: "2026-02-31" }, { dueDate: "2020-01-01" }]) {
    assert.equal((await call("owner", "POST", base, { ...good, ...bad })).status, 400, JSON.stringify(bad));
  }
  const [other] = await sql("SELECT id FROM cases WHERE user_id = $1 LIMIT 1", [users.stranger.id]);
  assert.equal((await call("owner", "POST", base, { ...good, caseId: other.id })).status, 404, "another advocate's case cannot be named");
  const first = await draft();
  assert.deepEqual([first.total, first.balance, first.number], [1050050, 1000000, null]);
  assert.match((await call("owner", "POST", `${base}/${first.id}/issue`)).data.error, /letterhead/);
  await ok("owner", "PUT", "/api/my-chamber/identity", { firmName: "Firm", advocateName: "Owner", primary: "#112233", accent: "#445566" });
  for (const bad of [{ pan: "12" }, { ifsc: "x" }, { upi: "no" }, { prefix: "a b" }, { startAt: 0 }]) assert.equal((await call("owner", "PUT", "/api/my-chamber/invoice-settings", bad)).status, 400, JSON.stringify(bad));
  await ok("owner", "PUT", "/api/my-chamber/invoice-settings", { prefix: "rna", startAt: 7, accountNumber: "ZQNUM/1" });

  const more = await Promise.all([draft(), draft(), draft()]);
  const issued = await Promise.all([first, ...more].map((item) => ok("owner", "POST", `${base}/${item.id}/issue`)));
  assert.deepEqual(issued.map(({ invoice }) => invoice.number).sort(), [7, 8, 9, 10].map((n) => `RNA/${fy}/${String(n).padStart(3, "0")}`));
  assert.equal((await call("owner", "POST", `${base}/${first.id}/issue`)).status, 409);
  assert.equal((await call("owner", "PUT", `${base}/${first.id}`, good)).status, 409);
  assert.equal((await call("owner", "DELETE", `${base}/${first.id}`)).status, 409);
  assert.equal((await call("owner", "POST", `${base}/${(await draft({ date: soon(1) })).id}/issue`)).status, 400, "no future date");
  if (financialYear(soon(-1)) === fy) assert.match((await call("owner", "POST", `${base}/${(await draft({ date: soon(-1) })).id}/issue`)).data.error, /in order/);

  const pay = (body) => call("owner", "POST", `${base}/${first.id}/payments`, { date: today, mode: "UPI", ...body });
  assert.equal((await pay({ amount: "10000.01" })).status, 400, "not more than the balance");
  assert.equal((await pay({ amount: "" })).status, 400);
  const part = (await pay({ amount: "4000", tds: "1000" })).data.invoice;
  assert.equal(part.balance, 500000);
  assert.equal((await call("owner", "POST", `${base}/${first.id}/cancel`, { reason: "mistake" })).status, 409, "not while money is recorded");
  await ok("owner", "DELETE", `${base}/${first.id}/payments/${part.payments[0].id}`);
  assert.equal((await pay({ amount: "10000" })).data.invoice.payments[0].no, 2, "a receipt number is not used twice");
  assert.equal((await ok("owner", "POST", `${base}/${more[0].id}/cancel`, { reason: "wrong client" })).invoice.balance, 0);

  await ok("owner", "PUT", "/api/my-chamber/identity", { firmName: "New name", advocateName: "Owner", primary: "#112233", accent: "#445566" });
  assert.equal((await ok("owner", "GET", base)).invoices.find((item) => item.id === first.id).printed.letterhead.firmName, "Firm");
  assert.ok(!SECRETS.test((await sql("SELECT sealed FROM chamber_invoices UNION ALL SELECT sealed FROM chamber_invoice_settings")).map((row) => row.sealed).join()));
  assert.equal((await ok("stranger", "GET", base)).invoices.length, 0);
  assert.equal((await call("stranger", "POST", `${base}/${first.id}/payments`, { date: today, amount: "1" })).status, 404);
  for (const who of ["admin", "client"]) for (const [method, url] of [["GET", base], ["POST", `${base}/${first.id}/cancel`], ["PUT", "/api/my-chamber/invoice-settings"]]) assert.equal((await call(who, method, url, method === "GET" ? undefined : {})).status, 403);
  for (const who of ["admin", "stranger", "client"]) await sweep(who);
  const old = `${Number(fy.slice(0, 4)) - 1}-05-01`;
  assert.match((await ok("owner", "POST", `${base}/${(await draft({ date: old })).id}/issue`)).invoice.number, /\/001$/, "the first number is only for the year it was set in");
  assert.ok((await call("owner", "GET", "/api/my-chamber/export")).text.includes(issued[0].invoice.number));
});

test("a client sees only what the advocate shared, and only on their own case", async () => {
  const base = "/api/my-chamber/clients", share = `/api/my-chamber/cases/${id}/client`;
  /** A client's browser: it holds only the cookie. */
  const browser = () => {
    let cookie = "";
    return async (method, url, body) => {
      const response = await fetch(`http://127.0.0.1:${PORT}${url}`, { method, headers: { "Content-Type": "application/json", cookie }, body: body && JSON.stringify(body) });
      const set = response.headers.get("set-cookie");
      if (set) { assert.match(set, /HttpOnly; SameSite=Strict/); cookie = set.split(";")[0]; }
      const text = await response.text();
      return { status: response.status, text, data: /json/.test(response.headers.get("content-type")) ? JSON.parse(text) : null };
    };
  };
  const other = (await ok("owner", "POST", "/api/cases", { caseTitle: "ZQTITLE other matter", caseNumber: "ZQNUM/9", courtName: COURT })).id;
  const foreign = (await ok("stranger", "POST", "/api/cases", { caseTitle: "Stranger matter", caseNumber: "S/1", courtName: "Saket" })).id;
  for (const caseIds of [[], [foreign], [id, foreign], ["x"]]) assert.equal((await call("owner", "POST", base, { name: "ZQCLIENT One", caseIds })).status, 400);
  const made = await ok("owner", "POST", base, { name: "ZQCLIENT One", caseIds: [id] });
  const { code, loginId, password: first } = made;
  const second = (await sendPaper("owner", id, PDF, "application/pdf", "ZQPAPER private.pdf").then((r) => r.json())).id;
  await ok("owner", "POST", `${share}/updates`, { message: "ZQUPDATE the judge heard us" });
  assert.deepEqual((await ok("owner", "PUT", `${share}/papers/${paperId}`, { shared: true })).sharedPapers, [paperId]);

  // The sign-in page gives away a name and logo, nothing else.
  const visit = browser();
  const look = await visit("GET", `/api/my-case/look/${code}`);
  assert.deepEqual(Object.keys(look.data.firm).sort(), ["accent", "firmName", "logo", "logoHasName", "primary"]);
  assert.equal((await visit("GET", "/api/my-case/look/aaaaaaaaaaaa")).status, 404);
  const mine = `/api/my-case?code=${code}`;
  assert.equal((await visit("GET", mine)).status, 401);
  for (const body of [{ code, loginId, password: "wrong" }, { code: "aaaaaaaaaaaa", loginId, password: first }, { code, loginId: "AAAAAAAA", password: first }, {}]) assert.equal((await visit("POST", "/api/my-case/login", body)).status, 401);

  // First sign-in opens nothing until they choose their own password.
  assert.equal((await visit("POST", "/api/my-case/login", { code, loginId: loginId.toLowerCase(), password: first })).status, 200);
  assert.deepEqual((await visit("GET", mine)).data, { ok: true, mustChange: true });
  assert.equal((await visit("GET", `/api/my-case/papers/${paperId}`)).status, 403);
  for (const bad of ["short", first, `x${loginId}x`]) assert.equal((await visit("POST", "/api/my-case/password", { password: bad })).status, 400);
  const chosen = crypto.randomBytes(9).toString("base64url");
  const old = browser();
  await old("POST", "/api/my-case/login", { code, loginId, password: first });
  assert.equal((await visit("POST", "/api/my-case/password", { password: chosen })).status, 200);
  assert.equal((await old("GET", mine)).status, 401, "other devices are signed out");

  const page = await visit("GET", mine);
  assert.equal(page.data.cases.length, 1);
  assert.equal(page.data.cases[0].title, TITLE);
  assert.match(page.text, /ZQUPDATE the judge/);
  assert.deepEqual(page.data.cases[0].papers.map((paper) => paper.id), [paperId]);
  assert.ok(!/ZQ(DIARY|NOTES|TASK|STAGE)|other matter|private\.pdf/.test(page.text), "nothing that was not shared");
  assert.match((await visit("GET", `/api/my-case/papers/${paperId}`)).text, /ZQPAPER client/);
  assert.equal((await visit("GET", `/api/my-case/papers/${second}`)).status, 404);
  assert.equal((await visit("GET", "/api/my-case?code=aaaaaaaaaaaa")).status, 401);
  // A client's cookie opens nothing else on the site.
  for (const url of [...listAddresses(), `/api/my-chamber/cases/${id}`, `/api/cases/${id}`].filter((url) => !url.startsWith("/api/my-case"))) assert.ok(!SECRETS.test((await visit("GET", url)).text), url);
  assert.ok((await ok("owner", "GET", `/api/cases/${id}/privacy`)).record.some((item) => item.by === `Client ${loginId}` && !item.lc));

  // Nobody but the owner manages clients, and nothing is stored in plain words.
  assert.equal((await call("admin", "GET", base)).status, 403);
  assert.equal((await ok("stranger", "GET", base)).clients.length, 0);
  for (const [method, url, body] of [["POST", `${base}/${made.id}/password`, {}], ["PUT", `${base}/${made.id}`, { name: "x", caseIds: [foreign] }], ["DELETE", `${base}/${made.id}`]]) {
    assert.equal((await call("admin", method, url, body)).status, 403);
    assert.equal((await call("stranger", method, url, body)).status, 404);
  }
  for (const who of ["admin", "stranger", "client"]) await sweep(who);
  const stored = JSON.stringify([await sql("SELECT * FROM chamber_clients"), await sql("SELECT * FROM chamber_client_updates"), await sql("SELECT * FROM chamber_client_sessions")]);
  for (const word of ["ZQ", first, chosen]) assert.ok(!stored.includes(word));
  assert.equal((await sql("SELECT 1 FROM users WHERE name ~ 'ZQ'")).length, 0, "a client is never a Legal Connect user");
  const copy = (await call("owner", "GET", "/api/my-chamber/export")).text;
  assert.ok(copy.includes("ZQCLIENT One") && copy.includes("ZQUPDATE"));

  // Taking something back works at once.
  await ok("owner", "PUT", `${share}/papers/${paperId}`, { shared: false });
  assert.equal((await visit("GET", `/api/my-case/papers/${paperId}`)).status, 404);
  await ok("owner", "PUT", `${base}/${made.id}`, { name: "ZQCLIENT One", caseIds: [other] });
  assert.ok(!(await visit("GET", mine)).text.includes("ZQUPDATE"));
  const reset = await ok("owner", "POST", `${base}/${made.id}/password`, {});
  assert.equal((await visit("GET", mine)).status, 401);
  assert.equal((await visit("POST", "/api/my-case/login", { code, loginId, password: chosen })).status, 401);
  await sql("UPDATE chamber_clients SET password_set_at = now() - interval '8 days' WHERE id = $1", [made.id]);
  assert.match((await visit("POST", "/api/my-case/login", { code, loginId, password: reset.password })).data.error, /expired/);
  await sql("UPDATE chamber_clients SET password_set_at = now() WHERE id = $1", [made.id]);
  assert.equal((await visit("POST", "/api/my-case/login", { code, loginId, password: reset.password })).status, 200);
  await ok("owner", "DELETE", `${base}/${made.id}`);
  assert.equal((await visit("GET", mine)).status, 401);

  await ok("owner", "DELETE", `/api/cases/${other}`);

  // Guessing is cut off.
  const victim = await ok("owner", "POST", base, { name: "ZQCLIENT Two", caseIds: [id] });
  const tries = [];
  for (let i = 0; i < 11; i += 1) tries.push((await visit("POST", "/api/my-case/login", { code, loginId: victim.loginId, password: `guess${i}` })).status);
  assert.deepEqual([tries[0], tries.at(-1)], [401, 429]);
  await ok("owner", "POST", `${share}/updates`, { message: "ZQUPDATE kept until the case goes" });
});

test("LC admin can make a demo chamber, and remaking it clears the old one", async () => {
  const url = "/api/admin/demo-chamber";
  for (const who of ["owner", "client"]) assert.equal((await call(who, "POST", url, {})).status, 403);
  assert.equal((await call(null, "POST", url, {})).status, 403);
  const before = (await ok("owner", "GET", "/api/my-chamber/invoices")).invoices.length;
  const first = await ok("admin", "POST", url, {});
  const signIn = (made) => call(null, "POST", "/api/auth/strict/login", { email: made.email, password: made.password, role: "advocate" });
  users.demo = { token: (await signIn(first)).data.token };
  const today = await ok("demo", "GET", "/api/my-chamber/day");
  assert.equal(today.caseCount, 5);
  assert.equal(today.overdue.length, 1);
  assert.ok(today.undated.length === 1 && today.tasks.length === 2);
  const { invoices: [invoice] } = await ok("demo", "GET", "/api/my-chamber/invoices");
  assert.match(invoice.number, /^DEMO\/.*\/001$/);
  assert.equal(invoice.balance, 1625000);
  assert.equal((await call("demo", "POST", "/api/proxy-desk/bookings", {})).status >= 400, true);
  // The demo account is not verified, so it also stands for an advocate who has just joined.
  const typed = (await ok("demo", "POST", "/api/cases", { caseTitle: "Typed during the demo", caseNumber: "X/1", courtName: "Saket" })).id;
  await ok("demo", "PUT", `/api/cases/${typed}`, { courtName: "Rohini" });
  assert.equal((await call("demo", "PUT", `/api/cases/${id}`, { courtName: "Rohini" })).status, 403, "not someone else's case");
  assert.equal((await call("demo", "POST", "/api/chamber/members", { displayName: "x", email: "x@lock.test" })).status, 403, "team work still waits for verification");
  const second = await ok("admin", "POST", url, {});
  assert.notEqual(second.password, first.password);
  assert.equal((await call("demo", "GET", "/api/my-chamber/day")).status, 401, "the old login is signed out");
  assert.equal((await signIn(first)).status, 401);
  users.demo = { token: (await signIn(second)).data.token };
  assert.ok(!(await call("demo", "GET", "/api/my-chamber/export")).text.includes("Typed during the demo"));
  assert.equal((await ok("owner", "GET", "/api/my-chamber/invoices")).invoices.length, before, "other chambers are untouched");
  delete users.demo;
});

test("one reminder a day, India time, with no client names", async () => {
  const { createChamberWork } = require("./chamber-work");
  const sent = [];
  const work = createChamberWork({ db: { query: (text, params) => pool.query(text, params) }, notify: async (item) => sent.push(item), resolveRecipients: async (ids) => ids, portalUrl: (url) => url });
  const [row] = await sql("INSERT INTO cases (user_id, title, next_date, status, chamber_private) VALUES ($1, 'ZQTITLE three', '2031-05-06', 'Active', true) RETURNING id", [users.owner.id]);
  await work.sendReminders(new Date("2031-05-05T12:00:00Z")); // 5:30 pm in India
  assert.equal(sent.length, 0);
  await work.sendReminders(new Date("2031-05-05T12:40:00Z")); // 6:10 pm
  await work.sendReminders(new Date("2031-05-05T13:00:00Z"));
  await work.sendReminders(new Date("2031-05-06T01:40:00Z")); // 7:10 am on the day
  const mine = sent.filter((item) => item.recipients[0] === users.owner.id);
  assert.deepEqual(mine.map((item) => item.title), ["1 hearing tomorrow", "1 hearing today"]);
  assert.ok(!SECRETS.test(JSON.stringify(sent)));
  await sql("DELETE FROM cases WHERE id = $1", [row.id]);
});

test("the advocate can delete a case and nothing is left behind", async () => {
  await ok("owner", "DELETE", `/api/cases/${id}`);
  for (const [table, column] of [["cases", "id"], ["case_updates", "case_id"], ["case_hearing_assignments", "case_id"], ["chamber_tasks", "case_id"], ["chamber_access_log", "case_id"], ["chamber_papers", "case_id"], ["case_hearing_updates", "case_id"], ["chamber_client_cases", "case_id"], ["chamber_client_updates", "case_id"], ["reminder_jobs", "case_id"]]) {
    assert.equal((await sql(`SELECT 1 FROM ${table} WHERE ${column}::text = $1`, [id])).length, 0, table);
  }
  assert.equal((await sql("SELECT 1 FROM notifications WHERE message ~ 'ZQ'")).length, 0);
  const { invoices } = await ok("owner", "GET", "/api/my-chamber/invoices");
  assert.ok(invoices.length >= 4 && invoices.every((item) => item.caseId === null), "accounts are kept when a case is deleted");
});
