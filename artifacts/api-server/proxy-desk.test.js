const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createPglitePool } = require("./scripts/pglite-pool");
const { createProxyDesk, redact, tierFor, cancelQuote, fileBy } = require("./proxy-desk");

const HOUR = 3_600_000;
const PDF = Buffer.from("%PDF-1.4 test order").toString("base64");
const pool = createPglitePool();
const db = { pool, dbAvailable: true, query: (sql, params) => pool.query(sql, params) };
const notes = [];
const mails = [];
const sent = [];
const razorpay = { payments: [], refunds: [], refundCalls: 0, down: false };
const reply = (status, data) => ({ ok: status < 400, status, json: async () => data });
async function fakeRazorpay(url, init = {}) {
  if (razorpay.down) throw new Error("down");
  if (/\/orders\/.+\/payments$/.test(url)) return reply(200, { items: razorpay.payments.filter((p) => url.includes(p.order_id)) });
  if (/\/refunds$/.test(url)) return reply(200, { items: razorpay.refunds.filter((r) => url.includes(r.payment_id)) });
  if (/\/refund$/.test(url)) {
    razorpay.refundCalls += 1;
    const body = JSON.parse(init.body);
    const made = { id: `rfnd_${razorpay.refundCalls}`, payment_id: url.match(/payments\/([^/]+)/)[1], amount: body.amount, notes: body.notes, status: "processed" };
    razorpay.refunds.push(made);
    return reply(200, made);
  }
  throw new Error(`Unexpected call: ${url}`);
}
const deps = (config) => ({
  db, config, env: { LC_DESK_PHONES: "9811111111", LC_DESK_EMAILS: "Desk@lc.test, desk@lc.test, not-an-email" }, sendJson: (res, status, data) => { res.status = status; res.data = data; res.headersSent = true; },
  readBody: async (req) => req.body, getAuthUser: (req) => req.user, canSeeAll: (u) => u.role === "admin", isUuid: (v) => /^[0-9a-f-]{36}$/i.test(v || ""), isMasterTestUser: async (u) => Boolean(u.master),
  notify: async (n) => { notes.push(n); }, emailDesk: async (n) => { mails.push(n); return n.to.map(() => ({ ok: true })); }, portalUrl: (p) => p, writeAuditLog: async () => undefined,
  createRazorpayOrder: async ({ amount }) => ({ ok: true, order: { id: `order_${crypto.randomBytes(4).toString("hex")}`, amount: amount * 100 } }),
  verifyRazorpayPaymentSignature: (order, payment, signature) => signature === `${order}|${payment}`,
  encryptBuffer: (b) => b, decryptBuffer: (b) => Buffer.from(b), encryptText: (t) => `enc:${t}`, decryptText: (t) => t.slice(4), rateLimit: () => ({ allowed: true }), clientIp: () => "x",
  enrolmentMatches: async (_id, value) => !value.includes("WRONG"), fetchImpl: fakeRazorpay,
  alerts: { send: async (channel, to, template, vars) => { sent.push({ channel, to, template, vars }); return { ok: true, id: "1" }; }, status: () => ({}) },
});
const desk = createProxyDesk(deps({ nodeEnv: "test", razorpayKeyId: "rzp_test_x", razorpayKeySecret: "s", settlementAutoApprovalHours: 36 }));
const A = {}, B = {}, C = {}, ADMIN = {}, CLIENT = {};

async function call(user, method, path, body) {
  const res = { headersSent: false, writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; }, end(data) { this.file = data; } };
  await desk.handle({ method, body, user, headers: {} }, res, new URL(`http://x/api/proxy-desk${path}`));
  return res;
}
async function ok(user, method, path, body) {
  const res = await call(user, method, path, body);
  assert.equal(res.status, 200, `${method} ${path}: ${JSON.stringify(res.data)}`);
  return res.data;
}
async function no(status, user, method, path, body) {
  const res = await call(user, method, path, body);
  assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(res.data)}`);
  return res.data?.error;
}
const post = (user, path, body = {}) => ok(user, "POST", path, body);
const at = (hours) => { const t = new Date(Date.now() + hours * HOUR + 5.5 * HOUR).toISOString(); return { date: t.slice(0, 10), time: t.slice(11, 16) }; };
let courts;
const court = (name) => courts.find((c) => c.name.startsWith(name)).id;

async function book(hours = 48, extra = {}) {
  const b = await post(A, "/bookings", { court_id: court("Saket"), work: "adjournment", case_title: "Sharma v. Verma", ...at(hours), ...extra });
  return b;
}
async function pay(b) {
  const order = await post(A, `/bookings/${b.id}/pay`);
  const payment = `pay_${crypto.randomBytes(4).toString("hex")}`;
  razorpay.payments.push({ id: payment, order_id: order.order_id, amount: order.amount, status: "captured" });
  return { order, payment, b: await post(A, `/bookings/${b.id}/paid`, { order_id: order.order_id, payment_id: payment, signature: `${order.order_id}|${payment}` }) };
}
async function confirmed(hours) {
  const { b, payment } = await pay(await book(hours));
  await post(ADMIN, `/admin/bookings/${b.id}/assign`, { proxy_id: B.id });
  return { payment, b: await post(B, `/bookings/${b.id}/accept`, { no_conflict: true }) };
}

test.before(async () => {
  await pool.query(`CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, email text, phone text, role text, account_status text, created_at timestamptz DEFAULT now())`);
  await pool.query(`CREATE TABLE profile_advocates (user_id uuid PRIMARY KEY, state_bar_council text, practice_courts text, years_practice integer, verification_status text)`);
  await pool.query(`CREATE TABLE identity_verifications (id uuid DEFAULT gen_random_uuid(), user_id uuid, role text, credential_kind text, status text, created_at timestamptz DEFAULT now())`);
  await pool.query(`CREATE TABLE tasks (posted_by text, accepted_by text, status text)`);
  for (const [who, name, role, phone, status] of [[A, "Ananya Sethi", "advocate", "9000000001", "approved"], [B, "Rohan Mehra", "advocate", "+91 90000 00002", "approved"], [C, "Kavya Rao", "advocate", "9000000003", "pending"], [ADMIN, "Desk", "admin", null], [CLIENT, "Client", "client", null]]) {
    const { id } = (await pool.query("INSERT INTO users (name, email, phone, role) VALUES ($1, $2, $3, $4) RETURNING id", [name, `${name.split(" ")[0]}@x.test`, phone, role])).rows[0];
    Object.assign(who, { id, name, role });
    if (role === "advocate") await pool.query("INSERT INTO profile_advocates VALUES ($1, 'Bar Council of Delhi', 'Saket', 8, $2)", [id, status]);
  }
  courts = (await ok(null, "GET", "/config")).courts;
  await post(A, "/profile", { enrol: "D/1/2014", phone: "9000000001", courts: [court("Dwarka")], sms_on: true, whatsapp_on: true });
  await post(B, "/profile", { enrol: "D/2/2016", phone: "9000000002", courts: [court("Saket")], sms_on: true, whatsapp_on: true });
});
test.after(() => pool.end());

test("contact details are removed and prices follow the hearing time", () => {
  assert.equal(redact("Call 98765 43210 or a@b.in or wa.me/919876543210"), "Call [contact removed] or [contact removed] or [contact removed]");
  assert.equal(redact("CS 1234/2026, item 45, 12-03-2026"), "CS 1234/2026, item 45, 12-03-2026");
  const nine = Date.parse("2027-01-04T09:00:00+05:30");
  assert.equal(tierFor(nine + 2 * HOUR, nine), "urgent");
  assert.equal(tierFor(nine + 6 * HOUR, nine), "priority");
  assert.equal(tierFor(nine + 25 * HOUR, nine), "standard");
  const base = { status: "confirmed", payment: "paid", total: 499, proxy_fee: 382, platform_fee: 99, gst: 18 };
  assert.equal(cancelQuote({ ...base, hearing_at: new Date(Date.now() + 30 * HOUR) }).refund, 499);
  assert.equal(cancelQuote({ ...base, hearing_at: new Date(Date.now() + 3 * HOUR) }).refund, 382);
  assert.equal(cancelQuote({ ...base, hearing_at: new Date(Date.now() - HOUR) }).allowed, false);
});

test("only the right people get in", async () => {
  await no(401, null, "GET", "/me");
  await no(403, CLIENT, "GET", "/me");
  await no(403, A, "GET", "/admin/money");
  assert.match(await no(403, C, "POST", "/bookings", {}), /verify/);
  assert.match(await no(400, C, "POST", "/profile", { enrol: "WRONG/1", phone: "9000000003", courts: [court("Saket")] }), /registered with/);
  const b = await book();
  await no(404, B, "GET", `/bookings/${b.id}`);
  await no(404, B, "POST", `/bookings/${b.id}/cancel`, {});
  await no(404, B, "POST", `/bookings/${b.id}/files`, { file: { name: "x.pdf", data: PDF } });
});

test("the whole journey, from booking to payout received", async () => {
  sent.length = 0;
  let b = await book(48, { instructions: "Counsel is before another court. My number is 9000000001." });
  assert.deepEqual([b.total, b.proxy_fee, b.platform_fee, b.gst, b.status], [499, 382, 99, 18, "draft"]);
  await post(A, `/bookings/${b.id}/files`, { file: { name: "ananya 9000000001.pdf", data: PDF } });
  await no(400, A, "POST", `/bookings/${b.id}/files`, { file: { name: "x.exe", data: Buffer.from("MZ....").toString("base64") } });

  const order = await post(A, `/bookings/${b.id}/pay`);
  assert.equal(order.amount, 49900);
  assert.equal((await post(A, `/bookings/${b.id}/pay`)).order_id, order.order_id, "paying again reuses the same order");
  await no(400, A, "POST", `/bookings/${b.id}/paid`, { order_id: order.order_id, payment_id: "pay_1", signature: "forged" });
  assert.match(await no(409, A, "POST", `/bookings/${b.id}/paid`, { order_id: order.order_id, payment_id: "pay_1", signature: `${order.order_id}|pay_1` }), /not confirmed/);
  razorpay.payments.push({ id: "pay_1", order_id: order.order_id, amount: 49900, status: "captured" });
  b = await post(A, `/bookings/${b.id}/paid`, { order_id: order.order_id, payment_id: "pay_1", signature: `${order.order_id}|pay_1` });
  assert.equal(b.status, "queued");
  assert.equal(await desk.onWebhook({ event: "payment.captured", orderId: order.order_id, paymentId: "pay_1", amountPaise: 49900 }), true);
  assert.equal(await desk.onWebhook({ event: "payment.captured", orderId: "order_else", paymentId: "p", amountPaise: 1 }), false);

  let a = await ok(ADMIN, "GET", `/bookings/${b.id}`);
  assert.equal(a.events.filter((e) => e.what.startsWith("Paid")).length, 1, "a repeated report does not pay twice");
  assert.deepEqual(a.candidates.map((x) => x.name), ["Rohan Mehra"], "unverified advocates and the booker are not offered");
  await post(ADMIN, `/admin/bookings/${b.id}/assign`, { proxy_id: B.id });

  let p = await ok(B, "GET", `/bookings/${b.id}`);
  assert.equal(p.instructions, undefined, "instructions open only after accepting");
  assert.equal(p.files.length, 0);
  assert.equal(JSON.stringify(p).includes("499"), false, "the proxy does not see what A paid");
  await no(400, B, "POST", `/bookings/${b.id}/accept`, {});
  p = await post(B, `/bookings/${b.id}/accept`, { no_conflict: true });
  assert.match(p.instructions, /\[contact removed\]/);
  assert.equal(p.files[0].name, "Paper 1");
  assert.equal(JSON.stringify(p).includes("9000000001"), false);
  b = await ok(A, "GET", `/bookings/${b.id}`);
  assert.deepEqual(b.proxy, { name: "Rohan Mehra", enrol: "D/2/2016", council: "Bar Council of Delhi" });

  await post(A, `/bookings/${b.id}/messages`, { body: "Are you free? Call 9000000001" });
  p = await ok(B, "GET", `/bookings/${b.id}`);
  assert.equal(p.messages.length, 0, "nothing crosses before LC forwards it");
  const [m] = (await ok(ADMIN, "GET", "/admin/relay")).messages;
  assert.equal(m.flagged, true);
  await no(422, ADMIN, "POST", `/admin/messages/${m.id}`, { action: "share", body: m.body });
  await post(ADMIN, `/admin/messages/${m.id}`, { action: "share", body: "Are you free?" });
  await no(409, ADMIN, "POST", `/admin/messages/${m.id}`, { action: "share", body: "Again" });
  p = await ok(B, "GET", `/bookings/${b.id}`);
  assert.deepEqual([p.messages[0].from, p.messages[0].body], ["Booking advocate, via LC", "Are you free?"]);

  await post(B, `/bookings/${b.id}/progress`, { to: "reached" });
  await post(B, `/bookings/${b.id}/progress`, { to: "in_court" });
  await no(400, B, "POST", `/bookings/${b.id}/report`, { outcome: "Adjourned", next_date: "2027-02-10", note: "Matter adjourned on our request." });
  await post(B, `/bookings/${b.id}/files`, { file: { name: "order.pdf", data: PDF } });
  await post(B, `/bookings/${b.id}/report`, { outcome: "Adjourned", next_date: "2027-02-10", note: "Matter adjourned. My number 9000000002." });
  b = await ok(A, "GET", `/bookings/${b.id}`);
  assert.deepEqual([b.report, b.orders.length], [undefined, 0], "A sees nothing until LC checks it");
  await no(422, ADMIN, "POST", `/admin/bookings/${b.id}/report`, { note: "Adjourned. 9000000002" });
  await post(ADMIN, `/admin/bookings/${b.id}/report`, { note: "Adjourned on our request." });
  b = await ok(A, "GET", `/bookings/${b.id}`);
  assert.deepEqual([b.report.next_date, b.report.note, b.orders[0].name], ["2027-02-10", "Adjourned on our request.", "Order 1"]);
  assert.equal(String((await call(A, "GET", `/files/${b.orders[0].id}`)).file), "%PDF-1.4 test order");
  assert.equal((await call(C, "GET", `/files/${b.orders[0].id}`)).status, 404);
  // The Android app downloads through a short-lived link that needs no sign-in.
  const saveLink = async (user) => (await post(user, `/files/${b.orders[0].id}/link`)).url.replace("/api/proxy-desk", "");
  const saved = await call(null, "GET", await saveLink(A));
  assert.equal(String(saved.file), "%PDF-1.4 test order");
  assert.match(saved.headers["Content-Disposition"], /^attachment/);
  await no(404, null, "GET", await saveLink(C));
  await no(403, null, "GET", `/files/${b.orders[0].id}/save?t=made-up`);
  await no(403, null, "GET", (await saveLink(A)).replace(/files\/\d+/, "files/99999"));

  await post(A, `/bookings/${b.id}/confirm`);
  assert.match(await no(409, ADMIN, "POST", `/admin/bookings/${b.id}/payout`, { ref: "UTR12345" }), /UPI/);
  await post(B, "/profile", { enrol: "D/2/2016", phone: "9000000002", courts: [court("Saket")], upi: "rohan@okbank", sms_on: true, whatsapp_on: true });
  a = await ok(ADMIN, "GET", `/bookings/${b.id}`);
  assert.deepEqual([a.payout, a.upi], ["due", "rohan@okbank"]);
  await post(ADMIN, `/admin/bookings/${b.id}/payout`, { ref: "UTR12345" });
  await no(409, ADMIN, "POST", `/admin/bookings/${b.id}/payout`, { ref: "UTR99999" });
  assert.equal((await post(B, `/bookings/${b.id}/payout-reply`, { received: true })).payout, "received");

  await new Promise((resolve) => setTimeout(resolve, 100));
  await desk.deliver();
  const got = (to, template) => sent.filter((s) => s.to === to && s.template === template && s.vars.code === b.code).map((s) => s.channel).sort();
  for (const t of ["payment_received", "proxy_assigned", "proxy_confirmed", "proxy_at_court", "report_ready"]) assert.deepEqual(got("+919000000001", t), ["sms", "whatsapp"], t);
  for (const t of ["work_offer", "lc_message", "payout_sent"]) assert.deepEqual(got("+919000000002", t), ["sms", "whatsapp"], t);
  assert.ok(sent.some((s) => s.to === "+919811111111" && s.vars.what === "Assign a proxy"), "the desk phone is told about new paid work");
  assert.equal(JSON.stringify(sent).includes("Sharma"), false, "case titles never go out by SMS or WhatsApp");
});

test("LC gets an email for every booking step that matters, at admin accounts and extra inboxes", async () => {
  const got = new Set(mails.map((m) => m.title));
  for (const title of ["New paid booking: assign a proxy", "Proxy confirmed", "Report to check", "Payout due"]) assert.ok(got.has(title), title);
  assert.deepEqual(mails[0].to, ["desk@lc.test"]);
  const toAdmins = notes.filter((n) => n.recipients.some((r) => r.role === "admin"));
  assert.ok(toAdmins.find((n) => n.title === "Payout due").sendEmail);
  assert.equal(toAdmins.find((n) => n.title === "Payout received").sendEmail, false);
  await post(ADMIN, "/test-alert");
  assert.equal(mails.at(-1).title, "Test alert from Proxy Hub");
  assert.equal(mails.at(-1).to.length, 2);
});

test("decline, silence and withdrawal all bring the booking back to LC", async () => {
  const { b } = await pay(await book(72));
  const assign = () => post(ADMIN, `/admin/bookings/${b.id}/assign`, { proxy_id: B.id });
  const status = async () => (await ok(ADMIN, "GET", `/bookings/${b.id}`)).status;
  await assign();
  await no(409, ADMIN, "POST", `/admin/bookings/${b.id}/assign`, { proxy_id: B.id });
  await post(B, `/bookings/${b.id}/decline`, { reason: "Not free" });
  assert.equal(await status(), "queued");
  await assign();
  await pool.query("UPDATE ph_offers SET expires_at = now() - interval '1 minute' WHERE status = 'offered'");
  await no(409, B, "POST", `/bookings/${b.id}/accept`, { no_conflict: true });
  await desk.sweep();
  assert.equal(await status(), "queued");
  await assign();
  await post(B, `/bookings/${b.id}/accept`, { no_conflict: true });
  const other = (await pay(await book(72.5, { court_id: court("Rohini") }))).b;
  assert.match(await no(409, ADMIN, "POST", `/admin/bookings/${other.id}/assign`, { proxy_id: B.id }), /clashing/);
  await post(B, `/bookings/${b.id}/withdraw`, { reason: "Taken unwell today" });
  assert.equal(await status(), "queued");
  await no(404, B, "GET", `/bookings/${b.id}`);
  await post(A, `/bookings/${b.id}/cancel`, {});
  await post(A, `/bookings/${other.id}/cancel`, {});
});

test("a refund is sent once, even after a failure or a lost reply", async () => {
  const { b, payment } = await confirmed(6);
  const c = await post(A, `/bookings/${b.id}/cancel`, { reason: "Settled" });
  const expected = c.proxy_fee;
  assert.deepEqual([c.status, c.refunded, c.refund_status], ["cancelled", expected, "due"]);
  razorpay.down = true;
  assert.equal((await post(ADMIN, `/admin/bookings/${b.id}/refund-send`)).refund_status, "due");
  razorpay.down = false;
  const calls = razorpay.refundCalls;
  const done = await post(ADMIN, `/admin/bookings/${b.id}/refund-send`);
  assert.equal(done.refund_status, "sent");
  assert.equal(razorpay.refunds.at(-1).amount, expected * 100);
  await no(409, ADMIN, "POST", `/admin/bookings/${b.id}/refund-send`);
  await pool.query("UPDATE ph_bookings SET refund_status = 'due' WHERE id = $1", [b.id]);
  await post(ADMIN, `/admin/bookings/${b.id}/refund-send`);
  assert.equal(razorpay.refundCalls, calls + 1, "an earlier refund for the same booking is found, not repeated");
  assert.ok(payment);
});

test("a payment is matched when the browser closes, and refunded when it comes too late", async () => {
  const b = await book(50);
  const order = await post(A, `/bookings/${b.id}/pay`);
  razorpay.payments.push({ id: "pay_quiet", order_id: order.order_id, amount: 49900, status: "captured" });
  await pool.query("UPDATE ph_orders SET created_at = now() - interval '5 minutes', checked_at = now() - interval '5 minutes' WHERE order_id = $1", [order.order_id]);
  await desk.sweep();
  assert.equal((await ok(A, "GET", `/bookings/${b.id}`)).status, "queued");
  await post(A, `/bookings/${b.id}/cancel`, {});

  const late = await book(50);
  const order2 = await post(A, `/bookings/${late.id}/pay`);
  await post(A, `/bookings/${late.id}/cancel`, {});
  await desk.onWebhook({ event: "payment.captured", orderId: order2.order_id, paymentId: "pay_wrong", amountPaise: 100 });
  assert.equal((await ok(A, "GET", `/bookings/${late.id}`)).payment, "unpaid");
  await desk.onWebhook({ event: "payment.captured", orderId: order2.order_id, paymentId: "pay_late", amountPaise: 49900 });
  const after = await ok(A, "GET", `/bookings/${late.id}`);
  assert.deepEqual([after.status, after.refund_status, after.refunded], ["cancelled", "due", 499]);
});

test("orders can follow later, be sent back, and arrive after the booking is closed", async () => {
  const { b } = await confirmed(30);
  for (const to of ["reached", "in_court"]) await post(B, `/bookings/${b.id}/progress`, { to });
  await post(B, `/bookings/${b.id}/report`, { outcome: "Heard", note: "Heard at length today.", order: "later" });
  await post(ADMIN, `/admin/bookings/${b.id}/report`, { note: "Heard at length today." });
  await pool.query("UPDATE ph_bookings SET report_shared_at = now() - interval '40 hours' WHERE id = $1", [b.id]);
  sent.length = 0;
  await desk.sweep();
  assert.equal((await ok(ADMIN, "GET", `/bookings/${b.id}`)).payout, "due", "confirmed automatically");
  assert.ok(sent.some((s) => s.template === "report_due" && s.to === "+919000000002"));
  await post(B, `/bookings/${b.id}/files`, { file: { name: "wrong.pdf", data: PDF } });
  let [f] = (await ok(ADMIN, "GET", "/admin/relay")).files;
  await post(ADMIN, `/admin/files/${f.id}`, { action: "return", note: "Wrong page" });
  assert.equal((await ok(B, "GET", `/bookings/${b.id}`)).order_due, true);
  await post(B, `/bookings/${b.id}/files`, { file: { name: "right.pdf", data: PDF } });
  [f] = (await ok(ADMIN, "GET", "/admin/relay")).files;
  await post(ADMIN, `/admin/files/${f.id}`, { action: "share" });
  assert.deepEqual((await ok(A, "GET", `/bookings/${b.id}`)).orders.map((x) => x.status), ["shared"]);
});

test("a no-show can be reviewed and refunded; an unfilled booking is refunded by itself", async () => {
  const { b } = await confirmed(26);
  await no(409, A, "POST", `/bookings/${b.id}/issue`, { reason: "The proxy did not appear." });
  await pool.query("UPDATE ph_bookings SET hearing_at = now() - interval '1 hour' WHERE id = $1", [b.id]);
  await post(A, `/bookings/${b.id}/issue`, { reason: "The proxy did not appear." });
  await post(ADMIN, `/admin/bookings/${b.id}/resolve`, { outcome: "refund", note: "The proxy did not appear." });
  const done = await ok(A, "GET", `/bookings/${b.id}`);
  assert.deepEqual([done.status, done.refunded, done.refund_status], ["closed", 499, "due"]);
  const { b: open } = await pay(await book(26));
  await pool.query("UPDATE ph_bookings SET hearing_at = now() - interval '1 minute' WHERE id = $1", [open.id]);
  await desk.sweep();
  assert.deepEqual([(await ok(A, "GET", `/bookings/${open.id}`)).status, (await ok(A, "GET", `/bookings/${open.id}`)).refund_status], ["cancelled", "due"]);
});

test("the price moves up if an unpaid booking is paid on the day, and test payments are impossible in production", async () => {
  const b = await book(48);
  await pool.query("UPDATE ph_bookings SET hearing_at = now() + interval '2 hours' WHERE id = $1", [b.id]);
  assert.match(await no(409, A, "POST", `/bookings/${b.id}/pay`), /₹1299/);
  assert.equal((await post(A, `/bookings/${b.id}/pay`)).amount, 129900);
  const live = createProxyDesk(deps({ nodeEnv: "production" }));
  const res = { headersSent: false };
  await live.handle({ method: "POST", body: {}, user: A, headers: {} }, res, new URL(`http://x/api/proxy-desk/bookings/${b.id}/paid`));
  assert.equal(res.status, 503);
});

const day = (n) => new Date(Date.now() + 5.5 * HOUR + n * 24 * HOUR).toISOString().slice(0, 10);
const FILING = { work: "counter_filing", efiling_no: "REF/9876543210", limitation_ok: true };
const told = (user, title) => notes.filter((n) => JSON.stringify(n).includes(user.id) && JSON.stringify(n).includes(title)).length;

test("the filing deadline counts working days", () => {
  assert.equal(fileBy("2027-01-04", 7), "2027-01-13", "Monday, over one weekend");
  assert.equal(fileBy("2027-01-08", 7), "2027-01-19", "Friday");
  assert.equal(fileBy("2027-01-09", 7), "2027-01-19", "Saturday");
  assert.equal(fileBy("2026-12-28", 7), "2027-01-06", "over the new year");
});

test("counter filing: originals, deadline alerts, stamped receipt and payout", async () => {
  const body = { court_id: court("Saket"), case_title: "Rao v. Rao", ...at(48), ...FILING, accepted_on: day(0) };
  assert.match(await no(400, A, "POST", "/bookings", { ...body, accepted_on: "" }), /accepted your e-filing/);
  await no(400, A, "POST", "/bookings", { ...body, accepted_on: "2026-02-31" });
  assert.match(await no(400, A, "POST", "/bookings", { ...body, accepted_on: day(1) }), /E-file first/);
  assert.match(await no(400, A, "POST", "/bookings", { ...body, limitation_ok: false }), /limitation/);
  await no(422, A, "POST", "/bookings", { ...body, efiling_no: "call 9876543210" });
  let b = (await pay(await post(A, "/bookings", body))).b;
  assert.equal(b.filing.file_by, fileBy(day(0), 7));
  const assign = async () => { await post(ADMIN, `/admin/bookings/${b.id}/assign`, { proxy_id: B.id }); return post(B, `/bookings/${b.id}/accept`, { no_conflict: true }); };
  let p = await assign();
  assert.equal(p.filing.efiling_no, FILING.efiling_no, "the e-filing number is not masked");
  await no(409, B, "POST", `/bookings/${b.id}/progress`, { to: "reached" });
  await no(404, C, "POST", `/bookings/${b.id}/originals`, { tracking: "DTDC 1" }).catch(() => no(403, C, "POST", `/bookings/${b.id}/originals`, { tracking: "DTDC 1" }));
  await no(422, A, "POST", `/bookings/${b.id}/originals`, { tracking: "Ring 98765 43210" });
  await no(422, A, "POST", `/bookings/${b.id}/originals`, { tracking: "Ring 98765 43210" });
  await post(A, `/bookings/${b.id}/originals`, { tracking: "Blue Dart 98765432101" });
  assert.equal((await ok(B, "GET", `/bookings/${b.id}`)).filing.tracking, "Blue Dart 98765432101");
  await no(400, B, "POST", `/bookings/${b.id}/originals`, {});
  await post(B, `/bookings/${b.id}/originals`, { checked: true });
  await no(409, A, "POST", `/bookings/${b.id}/originals`, { tracking: "again" });

  await post(ADMIN, `/admin/bookings/${b.id}/release`, { reason: "Proxy is unwell" });
  b = await ok(A, "GET", `/bookings/${b.id}`);
  assert.deepEqual([b.filing.received_at, b.filing.tracking, b.filing.efiling_no], [undefined, undefined, FILING.efiling_no], "a new proxy does not have the originals");
  await assign();
  await post(A, `/bookings/${b.id}/originals`, { tracking: "By hand" });
  await post(B, `/bookings/${b.id}/originals`, { checked: true });

  await desk.sweep();
  assert.equal(told(A, "Filing deadline is close"), 0);
  await pool.query("UPDATE ph_bookings SET filing = jsonb_set(filing, '{file_by}', to_jsonb($2::text)) WHERE id = $1", [b.id, day(2)]);
  await desk.sweep(); await desk.sweep();
  assert.deepEqual([told(A, "Filing deadline is close"), told(B, "Filing deadline is close")], [1, 1], "each side hears once");

  await post(B, `/bookings/${b.id}/progress`, { to: "reached" });
  await post(B, `/bookings/${b.id}/progress`, { to: "in_court" });
  const report = { outcome: "Filed", diary_no: "DN/9876543210", note: "Accepted at the counter, no objections.", next_date: day(3) };
  await no(400, B, "POST", `/bookings/${b.id}/report`, { ...report, outcome: "Adjourned" });
  await no(400, B, "POST", `/bookings/${b.id}/report`, { ...report, diary_no: "" });
  await no(400, B, "POST", `/bookings/${b.id}/report`, { ...report, next_date: "2027-02-31" });
  assert.match(await no(400, B, "POST", `/bookings/${b.id}/report`, report), /stamped receipt/);
  await post(B, `/bookings/${b.id}/files`, { file: { name: "receipt.pdf", data: PDF } });
  await post(B, `/bookings/${b.id}/report`, report);
  assert.equal((await ok(A, "GET", `/bookings/${b.id}`)).report, undefined, "LC checks it first");
  await post(ADMIN, `/admin/bookings/${b.id}/report`, { action: "share", note: report.note });
  b = await post(A, `/bookings/${b.id}/confirm`);
  assert.deepEqual([b.status, b.report.diary_no, b.orders.length], ["closed", "DN/9876543210", 1]);
  assert.equal((await ok(ADMIN, "GET", `/bookings/${b.id}`)).payout, "due");
});

test("a next date is reminded once, and the same proxy can be asked for", async () => {
  const RealDate = Date;
  const noon = Date.parse(`${day(0)}T12:00:00+05:30`);
  const { b } = await confirmed(48);
  await pool.query("UPDATE ph_bookings SET case_title = 'Next v. Date', status = 'closed', report_shared_at = now(), report = $2 WHERE id = $1", [b.id, JSON.stringify({ outcome: "Adjourned", next_date: day(4), shared_note: "x" })]);
  const title = "/advocate/proxy?again=" + b.id;
  const sweepAt = async (time) => {
    global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [time])); } static now() { return time; } };
    try { await desk.sweep(); } finally { global.Date = RealDate; }
  };
  await sweepAt(noon);
  assert.equal(told(A, title), 0, "four days before");
  await pool.query("UPDATE ph_bookings SET report = jsonb_set(report, '{next_date}', to_jsonb($2::text)) WHERE id = $1", [b.id, day(3)]);
  await sweepAt(noon - 10 * HOUR);
  assert.equal(told(A, title), 0, "not at night");
  await sweepAt(noon); await sweepAt(noon);
  assert.equal(told(A, title), 1);

  await pool.query("UPDATE ph_bookings SET nudged = '' WHERE id = $1", [b.id]);
  const again = (await pay(await book(1, { case_title: "next v. date", date: day(3), time: "10:00", prefer_from: b.id }))).b;
  await sweepAt(noon);
  assert.equal(told(A, title), 1, "no reminder once that date is booked");
  const [first] = (await ok(ADMIN, "GET", `/bookings/${again.id}`)).candidates;
  assert.deepEqual([first.id, first.notes[0]], [B.id, "The advocate asked for this proxy"]);
  assert.equal((await pool.query("SELECT prefer_id FROM ph_bookings WHERE id = $1", [(await book(48, { prefer_from: 999999 })).id])).rows[0].prefer_id, null);
});
