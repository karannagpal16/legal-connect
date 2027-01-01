/**
 * Mera Chamber confidentiality lock.
 *
 * A case an advocate adds is private to their chamber. Legal Connect (LC) staff
 * cannot open it. Two doors exist, and only the advocate holds the handle:
 *   - date help: LC sees the title, number, court and dates of that one case;
 *   - support:   LC can read that one case for one hour, and each look is recorded.
 *
 * guard() runs before every route, so a case route added later is locked from
 * the start. Lists have no case id in the address: they must filter on
 * cases.chamber_private or use withoutPrivate().
 */
const CASE_PATH = /\/(?:cases|hearings)\/([^/]+)/i;
const ORDER_PATH = /\/chamber\/orders\/([^/]+)/i;
const REVIEW_PATH = /^\/api\/admin\/(?:pending-)?updates\/([^/]+)\//i;
const BODY_CASE_PATHS = new Set(["/api/chamber/tasks", "/api/case-updates", "/api/reminders/ndoh/schedule", "/api/engagements/generate"]);
const SUPPORT_MINUTES = 60;
const PRIVATE_ERROR = "This case is private to the advocate's chamber. Legal Connect cannot open it.";

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
// PostgreSQL also accepts an id with its hyphens moved or missing, so compare every spelling as one.
const uuidOf = (value) => {
  const hex = String(value || "").replace(/-/g, "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(hex) ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") : null;
};
const dateOnly = (value) => (/^\d{4}-\d{2}-\d{2}/.test(String(value || "")) ? String(value).slice(0, 10) : null);

function createChamberLock({ db, sendJson, readBody, getAuthUser, canSeeAll, canAccessStoredCase, resolveDatabaseUserId, isUuid, notify, resolveRecipients, resolveAdminRecipients, portalUrl, presentCase, listInvoices, listClients, clientUpdates, deleteStoredFile }) {
  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;

  async function loadCase(id) {
    const key = uuidOf(id);
    if (!db.dbAvailable || !key) return null;
    return (await rows("SELECT * FROM cases WHERE id = $1 LIMIT 1", [key]))[0] || null;
  }

  async function isPrivate(id) {
    return Boolean((await loadCase(id))?.chamber_private);
  }

  /** 'owner', 'counsel' (given the case), 'team' (given a hearing or task on it), or null. */
  async function partyRole(authUser, row) {
    const userId = authUser && await resolveDatabaseUserId(authUser);
    if (!userId || !isUuid(String(userId))) return null;
    if (String(row.user_id) === String(userId)) return "owner";
    // Everyone else must still be an active member of the owner's chamber.
    const [link] = await rows(
      `SELECT EXISTS (SELECT 1 FROM case_assignments a WHERE a.case_id = $1 AND a.advocate_id = $2 AND a.status = 'active') AS counsel,
              EXISTS (SELECT 1 FROM case_hearing_assignments h WHERE h.case_id = $1 AND h.chamber_id = c.id AND h.assigned_to = $2)
              OR EXISTS (SELECT 1 FROM chamber_tasks t WHERE t.case_id = $1 AND t.chamber_id = c.id AND t.assigned_to = $2) AS team
       FROM chambers c JOIN chamber_members m ON m.chamber_id = c.id
       WHERE c.owner_id = $3 AND m.user_id = $2 AND m.status = 'active' LIMIT 1`,
      [row.id, userId, row.user_id],
    );
    return link?.counsel ? "counsel" : link?.team ? "team" : null;
  }

  async function record(caseId, actor, action, detail) {
    const lc = Boolean(actor && canSeeAll(actor));
    await db.query(
      "INSERT INTO chamber_access_log (case_id, actor_id, actor_name, actor_side, action, detail) VALUES ($1, $2, $3, $4, $5, $6)",
      [caseId, isUuid(String(actor?.id || "")) ? actor.id : null, actor?.name || (lc ? "Legal Connect" : "Chamber"), lc ? "lc" : "chamber", action, detail],
    );
  }

  /** Drops rows about private cases from something LC (or everyone) can list. */
  async function withoutPrivate(items, caseIdOf) {
    const ids = [...new Set(items.map(caseIdOf).map(uuidOf).filter(Boolean))];
    if (!ids.length) return items;
    const hidden = new Set((await rows("SELECT id FROM cases WHERE chamber_private AND id = ANY($1::uuid[])", [ids])).map((row) => String(row.id)));
    return items.filter((item) => !hidden.has(uuidOf(caseIdOf(item))));
  }

  /** LC never receives an alert or email about a private case. */
  async function allowedRecipients(list, caseId) {
    const row = await loadCase(caseId);
    if (!row?.chamber_private) return { list, isPrivate: false };
    return { isPrivate: true, list: list.filter((person) => !canSeeAll(person) || String(person.userId || person.id) === String(row.user_id)) };
  }

  async function caseIdFor(req, url) {
    const path = url.pathname;
    const direct = path.match(CASE_PATH);
    if (direct) return direct[1];
    const order = uuidOf(path.match(ORDER_PATH)?.[1]);
    if (order) return (await rows("SELECT case_id FROM case_hearing_orders WHERE id = $1", [order]))[0]?.case_id;
    const review = uuidOf(path.match(REVIEW_PATH)?.[1]);
    if (review) return (await rows("SELECT case_id FROM case_updates WHERE id = $1 UNION ALL SELECT case_id FROM case_update_replies WHERE id = $1", [review]))[0]?.case_id;
    if (req.method === "POST" && BODY_CASE_PATHS.has(path)) {
      const body = await readBody(req);
      return body?.caseId || body?.case_id;
    }
    return null;
  }

  /** Runs before every /api route. Returns { status, body } to block, or null to continue. */
  async function guard(req, url) {
    if (!db.dbAvailable) return null;
    const authUser = getAuthUser(req);
    if (!authUser) return null;

    // Changing an advocate's email would let LC reset their password and walk in as them.
    const account = uuidOf(url.pathname.match(/^\/api\/users\/([^/]+)$/)?.[1]);
    if (account && req.method === "PUT" && canSeeAll(authUser)) {
      const body = await readBody(req);
      if (body.email || body.phone) {
        const [target] = await rows("SELECT email, phone FROM users WHERE id = $1 AND EXISTS (SELECT 1 FROM cases WHERE user_id = $1 AND chamber_private)", [account]);
        const digits = (value) => String(value || "").replace(/\D/g, "").slice(-10);
        if (target && ((body.email && String(body.email).trim().toLowerCase() !== String(target.email || "").toLowerCase()) || (body.phone && digits(body.phone) !== digits(target.phone)))) {
          return { status: 409, body: { ok: false, code: "CHAMBER_PRIVATE", error: "This advocate has a private chamber, so Legal Connect cannot change their sign-in email or phone." } };
        }
      }
      return null;
    }

    const row = await loadCase(await caseIdFor(req, url));
    if (!row) return null;
    if (!row.chamber_private) {
      // A task may only point at a case its author can open.
      if (url.pathname === "/api/chamber/tasks" && !(await canAccessStoredCase(authUser, row))) return { status: 404, body: { ok: false, error: "Case not found." } };
      return null;
    }
    const role = await partyRole(authUser, row);
    if (!role) return canSeeAll(authUser)
      ? { status: 403, body: { ok: false, code: "CHAMBER_PRIVATE", error: PRIVATE_ERROR } }
      : { status: 404, body: { ok: false, error: "Case not found." } };
    if (role === "team" && url.pathname === "/api/case-updates") return { status: 403, body: { ok: false, error: "Ask the chamber owner to share this case with you first." } };
    return null;
  }

  const dateView = (row) => ({ id: row.id, title: row.title, caseNumber: row.case_number, court: row.court, lastDate: dateOnly(row.last_date), nextDate: dateOnly(row.next_date) });

  async function handle(req, res, url) {
    const path = url.pathname;
    const ours = /^\/api\/(cases\/|workspaces\/advocate\/cases\/|my-chamber\/|admin\/(date-help|support-view)(\/|$))/.test(path);
    if (!ours || !db.dbAvailable) return false;
    const authUser = getAuthUser(req);
    if (!authUser) return false;
    const done = (status, body) => { sendJson(res, status, body); return true; };

    if (path.startsWith("/api/admin/")) return handleLc(req, path, authUser, done);
    if (path === "/api/my-chamber/export" && req.method === "GET") return exportChamber(res, authUser, done);

    const match = path.match(/^\/api\/(?:workspaces\/advocate\/)?cases\/([^/]+)(?:\/(.+))?$/);
    const row = match && await loadCase(match[1]);
    if (!row?.chamber_private) return false;
    const role = await partyRole(authUser, row); // guard() has already refused everyone else
    const part = match[2] || "";
    const full = role === "owner" || role === "counsel";
    const ownerOnly = () => done(403, { ok: false, error: "Only the chamber owner can do this." });

    if (part === "privacy" && ["GET", "PUT"].includes(req.method)) {
      if (role !== "owner") return ownerOnly();
      if (req.method === "PUT") await savePrivacy(authUser, row, await readBody(req));
      return done(200, await privacy(row.id));
    }
    if (!part && req.method === "DELETE") return role === "owner" ? removeCase(row, done) : ownerOnly();
    // Someone given one hearing or task works from that; they do not get the whole file.
    if (!full) return done(403, { ok: false, error: "Ask the chamber owner to share this case with you first." });
    if (!part && req.method === "GET") return done(200, presentCase(row));

    if (part === "updates" && req.method === "POST") {
      const body = await readBody(req);
      const message = String(body.message || body.update || "").trim();
      if (message.length < 3 || message.length > 8000) return done(400, { ok: false, error: "Write between 3 and 8,000 characters." });
      return done(201, { ok: true, private: true, update: await addNote(row.id, authUser, body.updateType || body.type || "progress", message) });
    }
    if (part === "status" && path.startsWith("/api/workspaces/") && req.method === "PATCH") {
      const stage = String((await readBody(req)).stage || "").trim();
      if (!stage || stage.length > 80) return done(400, { ok: false, error: "A valid case stage is required." });
      const [updated] = await rows(
        "UPDATE cases SET status = $2, payload = COALESCE(payload, '{}'::jsonb) || $3::jsonb, updated_at = now() WHERE id = $1 RETURNING *",
        [row.id, stage === "Disposed" ? "Closed" : row.status || "Active", JSON.stringify({ stage, statusUpdatedAt: new Date().toISOString() })],
      );
      await addNote(row.id, authUser, "stage_update", `Stage changed to ${stage}.`);
      return done(200, { ok: true, private: true, matter: presentCase(updated), syncedAt: new Date().toISOString() });
    }
    // These older routes pass through LC, or do not keep the file, so they stay shut for private cases.
    if (part === "communications" || /^updates\/.+\/replies$/.test(part)) return done(409, { ok: false, error: "Client messages are not open for private cases yet." });
    if (part === "documents" && req.method === "POST") return done(409, { ok: false, error: "Open the case and add the paper there. Papers on private cases are stored encrypted." });
    return false;
  }

  async function addNote(caseId, author, type, message) {
    return (await rows(
      "INSERT INTO case_updates (case_id, update_type, message, payload, status, author_id, author_role) VALUES ($1, $2, $3, '{}'::jsonb, 'chamber_only', $4, 'advocate') RETURNING *",
      [caseId, String(type).slice(0, 60), message, String(await resolveDatabaseUserId(author))],
    ))[0];
  }

  async function privacy(caseId) {
    const row = await loadCase(caseId);
    const log = await rows("SELECT actor_name, actor_side, action, detail, created_at FROM chamber_access_log WHERE case_id = $1 ORDER BY created_at DESC LIMIT 100", [caseId]);
    const open = row.lc_support_until && new Date(row.lc_support_until) > new Date();
    return {
      ok: true, private: true, dateHelp: row.lc_date_help, supportUntil: open ? row.lc_support_until : null,
      record: log.map((item) => ({ by: item.actor_side === "lc" ? `Legal Connect (${item.actor_name})` : item.actor_name, lc: item.actor_side === "lc", action: item.action, detail: item.detail, at: item.created_at })),
    };
  }

  async function savePrivacy(authUser, row, body) {
    const tellLc = async (title, message, targetUrl) => notify({
      eventType: "chamber_help_requested", title, message, recipients: await resolveAdminRecipients(), payload: { targetUrl }, ctaLabel: "Open", ctaUrl: portalUrl(targetUrl),
    });
    if (typeof body.dateHelp === "boolean" && body.dateHelp !== row.lc_date_help) {
      await db.query("UPDATE cases SET lc_date_help = $2 WHERE id = $1", [row.id, body.dateHelp]);
      await record(row.id, authUser, body.dateHelp ? "date_help_on" : "date_help_off", body.dateHelp ? "Date help turned on. Legal Connect can see the title, number, court and dates." : "Date help turned off.");
      if (body.dateHelp) await tellLc("Date help requested", "An advocate asked Legal Connect to help with the dates of a case.", "/admin/date-help");
    }
    if (typeof body.support === "boolean") {
      await db.query(`UPDATE cases SET lc_support_until = CASE WHEN $2 THEN now() + interval '${SUPPORT_MINUTES} minutes' END WHERE id = $1`, [row.id, body.support]);
      await record(row.id, authUser, body.support ? "support_on" : "support_off", body.support ? "Allowed Legal Connect to read this case for one hour." : "Support access closed.");
      if (body.support) await tellLc("Support access opened", "An advocate let Legal Connect read a case for one hour.", "/admin/date-help");
    }
  }

  async function handleLc(req, path, authUser, done) {
    if (!canSeeAll(authUser)) return done(403, { ok: false, error: "Admin access required." });
    if (path === "/api/admin/date-help" && req.method === "GET") {
      const cases = await rows("SELECT * FROM cases WHERE chamber_private AND lc_date_help ORDER BY next_date NULLS FIRST, title");
      const support = await rows("SELECT * FROM cases WHERE chamber_private AND lc_support_until > now() ORDER BY lc_support_until");
      return done(200, { ok: true, cases: cases.map(dateView), support: support.map((row) => ({ id: row.id, title: row.title, until: row.lc_support_until })) });
    }
    const match = path.match(/^\/api\/admin\/(date-help|support-view)\/([^/]+)$/);
    const row = match && await loadCase(match[2]);
    const refused = () => done(403, { ok: false, code: "CHAMBER_PRIVATE", error: PRIVATE_ERROR });

    if (match?.[1] === "date-help" && req.method === "PUT") {
      if (!row?.chamber_private || !row.lc_date_help) return refused();
      const body = await readBody(req);
      const before = dateView(row);
      const next = body.nextDate === undefined ? before.nextDate : String(body.nextDate || "") || null;
      let last = body.lastDate === undefined ? before.lastDate : String(body.lastDate || "") || null;
      if ((next && !isDate(next)) || (last && !isDate(last))) return done(400, { ok: false, error: "Enter real dates." });
      if (next && last && next <= last) return done(400, { ok: false, error: "The next date must be after the last date." });
      const [updated] = await rows("UPDATE cases SET last_date = $2, next_date = $3, updated_at = now() WHERE id = $1 AND lc_date_help RETURNING *", [row.id, last, next]);
      if (!updated) return refused();
      const detail = `Dates changed. Last date: ${before.lastDate || "none"} → ${last || "none"}. Next date: ${before.nextDate || "none"} → ${next || "none"}.`;
      await record(row.id, authUser, "lc_dates_changed", detail);
      await notify({
        eventType: "chamber_dates_updated", title: "Legal Connect updated a date", message: `${row.title}: next date ${next || "not fixed"}. Please check it against the order sheet.`,
        recipients: await resolveRecipients([row.user_id]), payload: { caseId: row.id, targetUrl: "/advocate/cases" }, ctaLabel: "Open my cases", ctaUrl: portalUrl("/advocate/cases"), priority: "high",
      });
      return done(200, { ok: true, case: dateView(updated) });
    }
    if (match?.[1] === "support-view" && req.method === "GET") {
      if (!row?.chamber_private || !(new Date(row.lc_support_until || 0) > new Date())) return refused();
      // Recorded first: if the record cannot be written, nothing is shown.
      await record(row.id, authUser, "lc_opened", "Legal Connect opened this case with your one-hour permission.");
      const notes = await rows("SELECT update_type, message, created_at FROM case_updates WHERE case_id = $1 ORDER BY created_at DESC LIMIT 100", [row.id]);
      return done(200, { ok: true, until: row.lc_support_until, case: { ...dateView(row), status: row.status, notes: row.notes }, updates: notes });
    }
    return done(404, { ok: false, error: "Not found." });
  }

  async function removeCase(row, done) {
    const files = await rows("SELECT storage_key, provider FROM case_documents WHERE case_id = $1 AND storage_key NOT LIKE 'inline:%' AND storage_key NOT LIKE 'booking-attachment:%'", [row.id]);
    const pending = await rows("SELECT storage_key, 's3' AS provider FROM case_hearing_orders WHERE case_id = $1 AND document_id IS NULL", [row.id]);
    for (const file of [...files, ...pending]) {
      if (!(await deleteStoredFile(file).catch(() => false))) return done(502, { ok: false, error: "A stored paper could not be deleted, so the case was kept. Please try again." });
    }
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      // These tables are not tied to the case by the database, so they are cleared by hand.
      for (const [table, where] of [
        ["case_update_replies", "case_id = $1::uuid"], ["case_updates", "case_id = $1::uuid"], ["chamber_tasks", "case_id = $1::uuid"],
        ["reminder_jobs", "case_id = $1::text"], ["engagement_agreements", "case_id = $1::text"], ["notifications", "payload->>'caseId' = $1::text"],
        ["receipts", "payload->>'caseId' = $1::text"], ["platform_events", "targets->>'caseId' = $1::text"],
      ]) {
        const found = await client.query("SELECT to_regclass($1) IS NOT NULL AS yes", [table]);
        if (found.rows[0].yes) await client.query(`DELETE FROM ${table} WHERE ${where}`, [String(row.id)]);
      }
      await client.query("DELETE FROM cases WHERE id = $1", [row.id]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return done(200, { ok: true, deleted: true });
  }

  async function exportChamber(res, authUser, done) {
    const userId = await resolveDatabaseUserId(authUser);
    if (!userId || String(authUser.role) !== "advocate") return done(403, { ok: false, error: "Advocate access required." });
    const cases = await rows("SELECT * FROM cases WHERE user_id = $1 AND chamber_private ORDER BY title", [userId]);
    const ids = cases.map((row) => row.id);
    const about = (table, columns, order) => rows(`SELECT case_id, ${columns} FROM ${table} WHERE case_id = ANY($1::uuid[]) ORDER BY ${order}`, [ids]);
    const [notes, hearings, tasks, papers, fees, log] = [
      await about("case_updates", "created_at, message", "created_at"),
      await about("case_hearing_updates", "hearing_date, outcome, next_hearing_date, court_directions, internal_note", "hearing_date"),
      await about("chamber_tasks", "title, details, assignee_name, status, due_at", "created_at"),
      [...await about("case_documents", "file_name, category, created_at", "created_at"), ...await about("chamber_papers", "file_name, kind AS category, created_at", "created_at")],
      await about("case_fees", "label, amount, status, due_date", "created_at"),
      await about("chamber_access_log", "created_at, actor_name, actor_side, detail", "created_at"),
    ];
    const clients = await listClients(userId);
    const updates = await clientUpdates(ids);
    const show = (value) => escapeHtml(value instanceof Date ? value.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : value ?? "");
    const table = (title, list, heads, cells) => (list.length ? `<h3>${title}</h3><table><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr>${list.map((item) => `<tr>${cells(item).map((cell) => `<td>${show(cell)}</td>`).join("")}</tr>`).join("")}</table>` : "");
    const sections = cases.map((row) => {
      const mine = (list) => list.filter((item) => item.case_id === row.id);
      return `<section><h2>${escapeHtml(row.title)}</h2><p>${escapeHtml(row.case_number)} · ${escapeHtml(row.court)} · ${escapeHtml(row.status)}<br>Last date: ${dateOnly(row.last_date) || "none"} · Next date: ${dateOnly(row.next_date) || "none"}</p>${row.notes ? `<p class="n">${escapeHtml(row.notes)}</p>` : ""}${
        table("Diary", mine(notes), ["When", "Note"], (n) => [n.created_at, n.message])}${
        table("Clients with a login", clients.filter((item) => item.caseIds.includes(row.id)), ["Name", "ID"], (c) => [c.name, c.loginId])}${
        table("Updates to the client", updates.filter((item) => item.caseId === row.id), ["When", "Update"], (u) => [u.at, u.message])}${
        table("Hearings", mine(hearings), ["Date", "Outcome", "Next date", "Directions", "Note"], (h) => [h.hearing_date, h.outcome, h.next_hearing_date, h.court_directions, h.internal_note])}${
        table("Work", mine(tasks), ["Task", "Details", "Given to", "Status", "Due"], (t) => [t.title, t.details, t.assignee_name, t.status, t.due_at])}${
        table("Papers (list only)", mine(papers), ["File", "Kind", "Added"], (p) => [p.file_name, p.category, p.created_at])}${
        table("Fees", mine(fees), ["Item", "Amount", "Status", "Due"], (f) => [f.label, f.amount, f.status, f.due_date])}${
        table("Access record", mine(log), ["When", "Who", "What"], (l) => [l.created_at, l.actor_side === "lc" ? `Legal Connect (${l.actor_name})` : l.actor_name, l.detail])}</section>`;
    });
    const rupees = (paise) => (paise / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });
    sections.push(table("Invoices", (await listInvoices(userId)).filter((item) => item.status !== "draft"), ["Number", "Date", "Client", "For", "Total", "Balance", "Status"],
      (i) => [i.number, i.date, i.clientName, i.items.map((line) => `${line.what}: ${rupees(line.amount)}`).join("\n"), rupees(i.total), rupees(i.balance), i.status]));
    const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>My chamber</title><style>body{font:15px/1.5 Georgia,serif;max-width:900px;margin:32px auto;padding:0 16px}section{border-top:2px solid #222;margin-top:28px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:6px;text-align:left;vertical-align:top;white-space:pre-wrap}.n{white-space:pre-wrap}</style><h1>My chamber</h1><p>${cases.length} private ${cases.length === 1 ? "case" : "cases"}, copied on ${show(new Date())}.</p>${sections.join("")}</html>`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": 'attachment; filename="my-chamber.html"', "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    res.end(html);
    return true;
  }

  /** Used to clear the demo chamber. Returns the status. */
  const removeWholeCase = (row) => removeCase(row, (status) => status);

  return { guard, handle, removeWholeCase, loadCase, isPrivate, partyRole, record, withoutPrivate, allowedRecipients };
}

/** Called by db.js on every start. Safe to repeat: it only ever makes cases more private. */
async function ensureChamberLockSchema(query) {
  await query("ALTER TABLE cases ADD COLUMN IF NOT EXISTS chamber_private boolean NOT NULL DEFAULT false");
  await query("ALTER TABLE cases ADD COLUMN IF NOT EXISTS lc_date_help boolean NOT NULL DEFAULT false");
  await query("ALTER TABLE cases ADD COLUMN IF NOT EXISTS lc_support_until timestamptz");
  await query("ALTER TABLE cases ADD COLUMN IF NOT EXISTS last_date text");
  await query(`CREATE TABLE IF NOT EXISTS chamber_access_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    actor_id uuid, actor_name text, actor_side text NOT NULL, action text NOT NULL, detail text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await query("CREATE INDEX IF NOT EXISTS chamber_access_log_case_idx ON chamber_access_log (case_id, created_at DESC)");
  // Cases advocates added themselves, that LC never booked or assigned, were always theirs.
  await query(`UPDATE cases c SET chamber_private = true
    WHERE NOT chamber_private AND c.payload->>'bookingId' IS NULL AND COALESCE(c.payload->>'assignedTo', '') = ''
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = c.user_id AND u.role = 'advocate')
      AND NOT EXISTS (SELECT 1 FROM case_assignments a WHERE a.case_id = c.id)`);
  await query("UPDATE case_updates SET status = 'chamber_only' WHERE status = 'pending_lc_review' AND case_id IN (SELECT id FROM cases WHERE chamber_private)");
}

module.exports = { createChamberLock, ensureChamberLockSchema };
