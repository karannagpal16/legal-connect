/**
 * SMS and WhatsApp alerts for Proxy Hub.
 *
 * India only delivers business SMS that match a template registered on a DLT
 * platform, and WhatsApp only delivers business-started messages that match a
 * template approved by Meta. So every alert here is a fixed template with a few
 * short values. The wording below is what must be registered, word for word.
 *
 * DLT portals want at most 3 values per SMS template, each tagged as numeric or
 * alphanumeric, and check the real values against the tag. So SMS values are
 * reduced to letters, digits and spaces ("PH-1001" is sent as "PH1001").
 *
 * Alerts never carry case titles, message text or phone numbers.
 *
 * SMS providers:      msg91 (default for India) or twilio
 * WhatsApp providers: meta (WhatsApp Cloud API) or twilio
 * Nothing is sent, and nothing breaks, while a channel has no provider keys.
 */

const MAX_VALUE = 30; // DLT allows up to 30 characters in one variable.

/** {name} marks a value. The order of `vars` is the order of {{1}}, {{2}} on WhatsApp. */
const TEMPLATES = {
  payment_received: { vars: ["code"], text: "Legal Connect: Payment received for booking {code}. We are assigning a proxy counsel and will update you shortly." },
  proxy_assigned: { vars: ["code", "time"], text: "Legal Connect: A proxy counsel has been assigned to booking {code} for {time}. We are confirming their availability." },
  proxy_confirmed: { vars: ["code", "name", "time"], text: "Legal Connect: Booking {code} is confirmed. Adv. {name} will appear for you on {time}. Sign in for the court and enrolment details." },
  proxy_at_court: { vars: ["code", "court"], text: "Legal Connect: Your proxy counsel for booking {code} has reached {court}." },
  report_ready: { vars: ["code", "next_date"], text: "Legal Connect: The hearing report for booking {code} is ready. Next date: {next_date}. Sign in to read it." },
  order_added: { vars: ["code"], text: "Legal Connect: The order for booking {code} has been added. Sign in to download it." },
  lc_message: { vars: ["code"], text: "Legal Connect: You have a new message on booking {code}. Sign in to read and reply." },
  proxy_changed: { vars: ["code"], text: "Legal Connect: The proxy counsel for booking {code} is no longer available. We are arranging a replacement." },
  booking_cancelled: { vars: ["code"], text: "Legal Connect: Booking {code} has been cancelled. Sign in for details." },
  refund_sent: { vars: ["amount", "code", "ref"], text: "Legal Connect: A refund of Rs {amount} for booking {code} has been sent. Reference: {ref}." },
  work_offer: { vars: ["code", "court", "time"], text: "Legal Connect: Proxy work {code} at {court} on {time} is assigned to you. Sign in now to see the fee and reply before the offer expires." },
  hearing_reminder: { vars: ["code", "court", "time"], text: "Legal Connect: Reminder for booking {code} at {court} on {time}. Sign in and mark when you reach court." },
  report_due: { vars: ["code"], text: "Legal Connect: The hearing report or order for booking {code} is due. Sign in to submit it." },
  payout_sent: { vars: ["amount", "code", "ref"], text: "Legal Connect: Your fee of Rs {amount} for booking {code} has been paid. Reference: {ref}." },
  account_verified: { vars: ["name"], text: "Legal Connect: Adv. {name}, your account is verified. You can now book a proxy counsel and accept proxy work." },
  lc_action: { vars: ["what", "code"], text: "Legal Connect desk: {what}. Booking {code}. Sign in to act." },
};

const CHANNELS = ["sms", "whatsapp"];

/** Indian mobiles in any common form become +91XXXXXXXXXX. Other countries must start with +. */
function normalizeMobile(value) {
  const raw = String(value || "").trim();
  const digits = raw.replace(/\D/g, "");
  const local = digits.replace(/^(?:0091|91|0)(?=[6-9]\d{9}$)/, "");
  if (/^[6-9]\d{9}$/.test(local)) return `+91${local}`;
  if (raw.startsWith("+") && !digits.startsWith("91") && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return null;
}

function cleanValue(value) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim() || "-";
  return text.length > MAX_VALUE ? text.slice(0, MAX_VALUE).trim() : text;
}

function templateValues(key, vars = {}) {
  const template = TEMPLATES[key];
  if (!template) throw new Error(`Unknown alert template: ${key}`);
  return Object.fromEntries(template.vars.map((name) => [name, cleanValue(vars[name])]));
}

/** The same values with symbols removed, because operators can reject them in SMS. */
function smsValues(key, vars) {
  const plain = (value) => value
    .replace(/\bPH-(?=\d)/g, "PH")
    .replace(/(\d):00(?=\s*[ap]m\b)/gi, "$1")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim() || "NA";
  return Object.fromEntries(Object.entries(templateValues(key, vars)).map(([name, value]) => [name, plain(value)]));
}

/** The DLT tag for a value. */
const dltTag = (name) => (name === "amount" ? "{#numeric#}" : "{#alphanumeric#}");

function renderAlert(key, vars) {
  const values = smsValues(key, vars);
  return TEMPLATES[key].text.replace(/\{(\w+)\}/g, (_, name) => values[name]);
}

function parseMap(raw, name) {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    console.warn(`${name} is not valid JSON, so it is ignored.`);
    return {};
  }
}

function createAlertSender({ env = process.env, fetchImpl = fetch } = {}) {
  const smsIds = parseMap(env.SMS_TEMPLATE_IDS, "SMS_TEMPLATE_IDS");
  const waIds = parseMap(env.WHATSAPP_TEMPLATES, "WHATSAPP_TEMPLATES");
  const twilio = Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN);
  const twilioWa = env.TWILIO_WHATSAPP_FROM || env.TWILIO_WHATSAPP_NUMBER;
  const ready = {
    msg91: Boolean(env.MSG91_AUTH_KEY),
    twilioSms: twilio && Boolean(env.TWILIO_FROM_NUMBER || env.TWILIO_MESSAGING_SERVICE_SID),
    meta: Boolean(env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID),
    twilioWa: twilio && Boolean(twilioWa),
  };
  const smsProvider = ready.msg91 ? "msg91" : ready.twilioSms ? "twilio" : null;
  const waProvider = ready.meta ? "meta" : ready.twilioWa ? "twilio" : null;

  async function request(url, headers, body) {
    let response;
    try {
      response = await fetchImpl(url, { method: "POST", headers, body, signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      return { ok: false, retry: true, error: `Could not reach the provider (${error?.name || "network error"})` };
    }
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, retry: response.status === 429 || response.status >= 500, status: response.status, data };
  }

  async function viaTwilio(to, from, extra) {
    const params = new URLSearchParams({ To: to, ...from, ...extra });
    const result = await request(
      `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`,
      {
        Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      params.toString(),
    );
    if (!result.data) return result;
    return result.ok ? { ok: true, id: result.data.sid || null } : { ok: false, retry: result.retry, error: result.data.message || `Twilio error ${result.status}` };
  }

  async function sendSms(to, key, vars) {
    if (smsProvider === "msg91") {
      if (!smsIds[key]) return { ok: false, skip: true, error: `No approved SMS template ID for "${key}" yet` };
      const result = await request(
        "https://control.msg91.com/api/v5/flow",
        { authkey: env.MSG91_AUTH_KEY, "Content-Type": "application/json" },
        JSON.stringify({ template_id: String(smsIds[key]), recipients: [{ mobiles: to.replace("+", ""), ...smsValues(key, vars) }] }),
      );
      if (!result.data) return result;
      // MSG91 can answer HTTP 200 with type "error".
      if (result.ok && result.data.type !== "error") return { ok: true, id: result.data.request_id || result.data.message || null };
      return { ok: false, retry: result.retry, error: String(result.data.message || `MSG91 error ${result.status}`) };
    }
    if (smsProvider === "twilio") {
      const from = env.TWILIO_MESSAGING_SERVICE_SID ? { MessagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID } : { From: env.TWILIO_FROM_NUMBER };
      return viaTwilio(to, from, { Body: renderAlert(key, vars) });
    }
    return { ok: false, skip: true, error: "SMS is not connected yet" };
  }

  async function sendWhatsApp(to, key, vars) {
    const values = templateValues(key, vars);
    if (waProvider === "meta") {
      const result = await request(
        `https://graph.facebook.com/${env.WHATSAPP_API_VERSION || "v23.0"}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
        { Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, "Content-Type": "application/json" },
        JSON.stringify({
          messaging_product: "whatsapp",
          to: to.replace("+", ""),
          type: "template",
          template: {
            name: waIds[key] || `ph_${key}`,
            language: { code: env.WHATSAPP_TEMPLATE_LANGUAGE || "en" },
            components: [{ type: "body", parameters: TEMPLATES[key].vars.map((name) => ({ type: "text", text: values[name] })) }],
          },
        }),
      );
      if (!result.data) return result;
      if (result.ok) return { ok: true, id: result.data.messages?.[0]?.id || null };
      return { ok: false, retry: result.retry, error: String(result.data.error?.message || `WhatsApp error ${result.status}`) };
    }
    if (waProvider === "twilio") {
      if (!waIds[key]) return { ok: false, skip: true, error: `No approved WhatsApp template for "${key}" yet` };
      const from = String(twilioWa).startsWith("whatsapp:") ? String(twilioWa) : `whatsapp:${twilioWa}`;
      const variables = Object.fromEntries(TEMPLATES[key].vars.map((name, index) => [String(index + 1), values[name]]));
      return viaTwilio(`whatsapp:${to}`, { From: from }, { ContentSid: String(waIds[key]), ContentVariables: JSON.stringify(variables) });
    }
    return { ok: false, skip: true, error: "WhatsApp is not connected yet" };
  }

  return {
    send: (channel, to, key, vars) => (channel === "whatsapp" ? sendWhatsApp(to, key, vars) : sendSms(to, key, vars)),
    status: () => ({
      sms: { connected: Boolean(smsProvider), provider: smsProvider, missing: smsProvider === "msg91" ? Object.keys(TEMPLATES).filter((key) => !smsIds[key]) : [] },
      whatsapp: { connected: Boolean(waProvider), provider: waProvider, missing: waProvider === "twilio" ? Object.keys(TEMPLATES).filter((key) => !waIds[key]) : [] },
    }),
  };
}

module.exports = { TEMPLATES, CHANNELS, normalizeMobile, dltTag, templateValues, smsValues, renderAlert, createAlertSender };
