const test = require("node:test");
const assert = require("node:assert/strict");
const { TEMPLATES, smsValues, normalizeMobile, renderAlert, createAlertSender } = require("./proxy-alerts");

const reply = (status, data) => ({ ok: status < 400, status, json: async () => data });
function sender(env, status = 200, data = {}) {
  const calls = [];
  const alerts = createAlertSender({ env, fetchImpl: async (url, init) => { calls.push({ url, init }); return reply(status, data); } });
  return { alerts, calls };
}

test("Indian mobile numbers are normalised however they were typed", () => {
  for (const value of ["9876543210", "09876543210", "+91 98765 43210", "91-9876543210", "0091 9876543210"]) assert.equal(normalizeMobile(value), "+919876543210");
  assert.equal(normalizeMobile("+44 7700 900123"), "+447700900123");
  for (const value of ["", null, "12345", "1234567890", "+91 12345 67890"]) assert.equal(normalizeMobile(value), null);
});

test("every template uses each of its values once and long values are cut to the DLT limit", () => {
  for (const [key, template] of Object.entries(TEMPLATES)) {
    assert.deepEqual([...template.text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]), template.vars, key);
    assert.ok(!/[{}]$/.test(template.text), `${key} must not end with a value`);
  }
  assert.ok(renderAlert("proxy_at_court", { code: "PH-1001", court: "x".repeat(60) }).includes(` ${"x".repeat(30)}.`));
});

test("SMS follows the DLT rules: at most 3 values, and only letters, digits and spaces in them", () => {
  for (const [key, template] of Object.entries(TEMPLATES)) assert.ok(template.vars.length <= 3, key);
  assert.deepEqual(smsValues("proxy_confirmed", { code: "PH-1001", name: "R. K. Mehra", time: "Tue, 29 Dec, 10:00 am" }), { code: "PH1001", name: "R K Mehra", time: "Tue 29 Dec 10 am" });
  assert.equal(smsValues("hearing_reminder", { code: "PH-1001", court: "Saket", time: "29 Dec, 10:30 am" }).time, "29 Dec 10 30 am");
  assert.equal(smsValues("payout_sent", { amount: 382, code: "PH-1", ref: null }).ref, "NA");
});

test("nothing is sent while no provider is connected", async () => {
  const { alerts, calls } = sender({});
  for (const channel of ["sms", "whatsapp"]) assert.equal((await alerts.send(channel, "+919876543210", "lc_message", { code: "PH-1001" })).skip, true);
  assert.equal(calls.length, 0);
});

test("MSG91 gets the approved template ID and named values, and its HTTP 200 errors count as failures", async () => {
  const env = { MSG91_AUTH_KEY: "k", SMS_TEMPLATE_IDS: '{"lc_message":"flow1"}' };
  const good = sender(env, 200, { type: "success", message: "req1" });
  assert.deepEqual(await good.alerts.send("sms", "+919876543210", "lc_message", { code: "PH-1001" }), { ok: true, id: "req1" });
  assert.deepEqual(JSON.parse(good.calls[0].init.body), { template_id: "flow1", recipients: [{ mobiles: "919876543210", code: "PH1001" }] });
  assert.equal((await good.alerts.send("sms", "+919876543210", "report_due", { code: "PH-1001" })).skip, true);
  assert.equal((await sender(env, 200, { type: "error", message: "bad" }).alerts.send("sms", "+919876543210", "lc_message", {})).ok, false);
});

test("WhatsApp Cloud API gets the template name with values in order", async () => {
  const { alerts, calls } = sender({ WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "55" }, 200, { messages: [{ id: "wamid.1" }] });
  assert.deepEqual(await alerts.send("whatsapp", "+919876543210", "refund_sent", { ref: "R1", amount: 499, code: "PH-1001" }), { ok: true, id: "wamid.1" });
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.template.name, "ph_refund_sent");
  assert.deepEqual(body.template.components[0].parameters.map((p) => p.text), ["499", "PH-1001", "R1"]);
});

test("Twilio works for both channels, and outages are retried but rejections are not", async () => {
  const env = { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM_NUMBER: "+15550001111", TWILIO_WHATSAPP_FROM: "+15550002222", WHATSAPP_TEMPLATES: '{"lc_message":"HX1"}' };
  const { alerts, calls } = sender(env, 201, { sid: "SM1" });
  assert.equal((await alerts.send("sms", "+919876543210", "lc_message", { code: "PH-1001" })).id, "SM1");
  assert.equal((await alerts.send("whatsapp", "+919876543210", "lc_message", { code: "PH-1001" })).id, "SM1");
  const wa = new URLSearchParams(calls[1].init.body);
  assert.equal(wa.get("To"), "whatsapp:+919876543210");
  assert.equal(wa.get("ContentVariables"), '{"1":"PH-1001"}');
  assert.equal((await sender(env, 503, {}).alerts.send("sms", "+919876543210", "lc_message", {})).retry, true);
  assert.equal((await sender(env, 400, { message: "bad number" }).alerts.send("sms", "+919876543210", "lc_message", {})).retry, false);
});
