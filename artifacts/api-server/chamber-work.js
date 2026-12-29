/**
 * Mera Chamber daily work: the day's list, what happened in court (LDOH/NDOH),
 * papers and to-dos, for private cases only.
 *
 * chamber-lock.js guard() has already refused LC and strangers on every address
 * with a case id; fileFor() checks again and also keeps out team members who
 * were given only one hearing or task.
 */
const path = require("node:path");

const OUTCOMES = new Set(["heard", "adjourned", "part_heard", "order_reserved", "notice_issued", "not_reached", "disposed", "other"]);
const PURPOSES = new Set(["arguments", "final_arguments", "evidence", "cross_examination", "examination_in_chief", "reply", "rejoinder", "compliance", "filing", "orders", "miscellaneous", "other"]);
const PAPER_KINDS = new Set(["Order", "Pleading", "Evidence", "Vakalatnama", "Notice", "Other"]);
const MAX_PAPER_BYTES = 10 * 1024 * 1024;
const MAX_CHAMBER_BYTES = 100 * 1024 * 1024;
// A file must really be what its type says.
const PAPER_TYPES = {
  "application/pdf": "25504446",
  "image/jpeg": "ffd8ff",
  "image/png": "89504e470d0a1a0a",
  "application/msword": "d0cf11e0a1b11ae1",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "504b0304",
};
const CLOSED = /^(closed|disposed)$/i;

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const dateOnly = (value) => (/^\d{4}-\d{2}-\d{2}/.test(String(value || "")) ? String(value).slice(0, 10) : null);
const indiaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const addDays = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const cleanText = (value, max) => String(value ?? "").trim().slice(0, max);

function createChamberWork({ db, sendJson, readBody, readRawBody, getAuthUser, resolveDatabaseUserId, isUuid, lock, presentCase, notify, resolveRecipients, portalUrl, encryptBuffer, decryptBuffer }) {
  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;

  const brief = (row) => ({
    id: row.id, title: row.title || "Untitled case", caseNumber: row.case_number || null, court: row.court || null,
    room: row.payload?.courtRoomNo || row.payload?.room || null, purpose: row.payload?.hearingPurpose || null,
    lastDate: dateOnly(row.last_date), nextDate: dateOnly(row.next_date), mine: row.chamber_private === true,
    outcome: row.outcome || null,
  });

  async function day(url, userId, done) {
    const today = indiaToday();
    const asked = String(url.searchParams.get("date") || "");
    const date = isDate(asked) ? asked : today;
    const cases = await rows(
      `SELECT c.*, h.outcome FROM cases c
       LEFT JOIN LATERAL (SELECT outcome FROM case_hearing_updates u WHERE u.case_id = c.id AND u.hearing_date = $2::date ORDER BY u.created_at DESC LIMIT 1) h ON true
       WHERE (c.chamber_private AND (c.user_id = $1 OR (
           EXISTS (SELECT 1 FROM case_assignments a WHERE a.case_id = c.id AND a.advocate_id = $1 AND a.status = 'active')
           AND EXISTS (SELECT 1 FROM chambers ch JOIN chamber_members m ON m.chamber_id = ch.id WHERE ch.owner_id = c.user_id AND m.user_id = $1 AND m.status = 'active'))))
         OR (NOT c.chamber_private AND (COALESCE(c.payload->>'assignedTo', '') = $1::text
           OR EXISTS (SELECT 1 FROM case_assignments a WHERE a.case_id = c.id AND a.advocate_id = $1 AND a.status = 'active')))
       ORDER BY c.court, c.title`,
      [userId, date],
    );
    const list = cases.map(brief);
    const open = list.filter((item, index) => !CLOSED.test(cases[index].status || ""));
    const byDate = (a, b) => a.nextDate.localeCompare(b.nextDate);
    const tasks = await rows(
      `SELECT t.id, t.title, t.case_id, c.title AS case_title, to_char(t.due_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS due
       FROM chamber_tasks t LEFT JOIN cases c ON c.id = t.case_id
       WHERE t.assigned_to = $1 AND t.status <> 'completed' ORDER BY t.due_at NULLS LAST, t.created_at LIMIT 100`,
      [userId],
    );
    const [team] = await rows(
      `SELECT EXISTS (SELECT 1 FROM chamber_members m JOIN chambers c ON c.id = m.chamber_id
         WHERE m.status = 'active' AND (m.user_id = $1 OR (c.owner_id = $1 AND m.user_id IS NOT NULL AND m.user_id <> $1))) AS yes`,
      [userId],
    );
    return done(200, {
      ok: true, date, today, hasTeam: team.yes, caseCount: list.length,
      hearings: list.filter((item) => item.nextDate === date || item.outcome),
      overdue: open.filter((item) => item.mine && item.nextDate && item.nextDate < today).sort(byDate),
      coming: open.filter((item) => item.nextDate > date && item.nextDate <= addDays(date, 7)).sort(byDate),
      undated: open.filter((item) => item.mine && !item.nextDate),
      tasks: tasks.map((task) => ({ id: task.id, title: task.title, caseId: task.case_id, caseTitle: task.case_title, due: task.due })),
    });
  }

  async function casePage(row, role) {
    const [hearings, notes, papers, tasks] = [
      await rows(
        `SELECT DISTINCT ON (hearing_date) to_char(hearing_date, 'YYYY-MM-DD') AS date, outcome, to_char(next_hearing_date, 'YYYY-MM-DD') AS "nextDate", next_purpose AS "nextPurpose", internal_note AS note, court_directions AS directions
         FROM case_hearing_updates WHERE case_id = $1 ORDER BY hearing_date DESC, created_at DESC`, [row.id]),
      await rows("SELECT id, update_type AS type, message, created_at AS at FROM case_updates WHERE case_id = $1 ORDER BY created_at DESC LIMIT 200", [row.id]),
      await rows("SELECT id, file_name AS name, kind, mime_type AS type, size_bytes AS size, created_at AS at FROM chamber_papers WHERE case_id = $1 ORDER BY created_at DESC", [row.id]),
      await rows("SELECT id, title, status = 'completed' AS done, assignee_name AS who, to_char(due_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS due FROM chamber_tasks WHERE case_id = $1 ORDER BY (status = 'completed'), due_at NULLS LAST, created_at DESC LIMIT 200", [row.id]),
    ];
    return { ok: true, role, today: indiaToday(), closed: CLOSED.test(row.status || ""), brief: brief(row), case: presentCase(row), hearings, notes, papers, tasks };
  }

  async function chamberOf(ownerId) {
    await db.query("INSERT INTO chambers (owner_id, name) SELECT id, COALESCE(name, 'My') || '''s Chamber' FROM users WHERE id = $1 ON CONFLICT (owner_id) DO NOTHING", [ownerId]);
    return (await rows("SELECT id FROM chambers WHERE owner_id = $1", [ownerId]))[0].id;
  }

  /** Records what happened on one date, then moves the case's last and next dates. */
  async function saveHearing(row, userId, body, done) {
    const bad = (error) => done(400, { ok: false, error });
    const date = String(body.date || "");
    const outcome = String(body.outcome || "");
    const nextDate = String(body.nextDate || "") || null;
    const purpose = String(body.nextPurpose || "") || null;
    const note = cleanText(body.note, 4000) || null;
    if (!isDate(date)) return bad("Enter the date of hearing.");
    if (date > indiaToday()) return bad("This date has not come yet. Record it after the hearing.");
    if (!OUTCOMES.has(outcome)) return bad("Choose what happened.");
    if (nextDate && !isDate(nextDate)) return bad("Enter a real next date.");
    if (nextDate && nextDate <= date) return bad("The next date must be after this hearing.");
    if (nextDate && outcome === "disposed") return bad("A disposed case has no next date.");
    if (purpose && !PURPOSES.has(purpose)) return bad("Choose a purpose from the list.");

    const chamberId = await chamberOf(row.user_id);
    const client = await db.pool.connect();
    let saved;
    try {
      await client.query("BEGIN");
      const now = (await client.query("SELECT last_date, next_date, status FROM cases WHERE id = $1 FOR UPDATE", [row.id])).rows[0];
      const slot = (await client.query(
        `INSERT INTO case_hearing_assignments (case_id, chamber_id, hearing_date, assigned_to, assigned_by, status, assigned_at)
         VALUES ($1, $2, $3::date, $4, $4, 'completed', now())
         ON CONFLICT (case_id, hearing_date) DO UPDATE SET status = 'completed', updated_at = now() RETURNING id`,
        [row.id, chamberId, date, userId],
      )).rows[0];
      await client.query(
        `INSERT INTO case_hearing_updates (case_id, chamber_id, hearing_assignment_id, hearing_date, outcome, next_hearing_date, next_purpose, internal_note, order_status, source, entered_by, supersedes_id)
         VALUES ($1, $2, $3, $4::date, $5, $6::date, $7, $8, 'not_available', 'manual', $9, (SELECT id FROM case_hearing_updates WHERE hearing_assignment_id = $3 ORDER BY created_at DESC LIMIT 1))`,
        [row.id, chamberId, slot.id, date, outcome, nextDate, purpose, note, userId],
      );
      const last = dateOnly(now.last_date);
      const current = dateOnly(now.next_date);
      // Adding an older hearing to the history must not disturb today's dates.
      if (!last || date >= last) {
        const next = outcome === "disposed" ? null : nextDate || (current && current > date ? current : null);
        saved = (await client.query(
          `UPDATE cases SET last_date = $2, next_date = $3, status = $4, payload = COALESCE(payload, '{}'::jsonb) || $5::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
          [row.id, date, next, outcome === "disposed" ? "Disposed" : CLOSED.test(now.status || "") ? "Active" : now.status, JSON.stringify({ hearingPurpose: next ? purpose : null })],
        )).rows[0];
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return done(201, { ok: true, historyOnly: !saved });
  }

  async function addPaper(req, row, userId, done) {
    const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!PAPER_TYPES[type]) return done(415, { ok: false, error: "Add a PDF, Word, JPG or PNG file." });
    const tooLarge = () => done(413, { ok: false, error: "Each paper must be 10 MB or smaller." });
    if (Number(req.headers["content-length"] || 0) > MAX_PAPER_BYTES) return tooLarge();
    const data = await readRawBody(req, MAX_PAPER_BYTES).catch((error) => { if (error.statusCode === 413) return null; throw error; });
    if (!data) return tooLarge();
    if (!data.subarray(0, 8).toString("hex").startsWith(PAPER_TYPES[type])) return done(400, { ok: false, error: "This file is damaged or is not the type it says it is." });
    const [used] = await rows("SELECT COALESCE(sum(p.size_bytes), 0)::bigint AS total FROM chamber_papers p JOIN cases c ON c.id = p.case_id WHERE c.user_id = $1", [row.user_id]);
    if (Number(used.total) + data.length > MAX_CHAMBER_BYTES) return done(413, { ok: false, error: "Your chamber's 100 MB of paper storage is full. Delete papers you no longer need." });
    const sealed = encryptBuffer(data);
    if (sealed === data) return done(503, { ok: false, error: "Papers cannot be stored safely right now, so nothing was saved." });
    let name = String(req.headers["x-file-name"] || "Paper");
    try { name = decodeURIComponent(name); } catch { /* keep as sent */ }
    name = path.basename(name).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 180) || "Paper";
    const kind = PAPER_KINDS.has(String(req.headers["x-paper-kind"])) ? String(req.headers["x-paper-kind"]) : "Other";
    const [paper] = await rows(
      "INSERT INTO chamber_papers (case_id, uploaded_by, file_name, kind, mime_type, size_bytes, sealed) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [row.id, userId, name, kind, type, data.length, sealed],
    );
    return done(201, { ok: true, id: paper.id });
  }

  async function onePaper(req, res, row, role, authUser, userId, paperId, done) {
    const [paper] = isUuid(paperId) ? await rows("SELECT * FROM chamber_papers WHERE id = $1 AND case_id = $2", [paperId, row.id]) : [];
    if (!paper) return done(404, { ok: false, error: "Paper not found." });
    if (req.method === "DELETE") {
      if (role !== "owner" && String(paper.uploaded_by) !== String(userId)) return done(403, { ok: false, error: "Only the chamber owner can delete this paper." });
      await db.query("DELETE FROM chamber_papers WHERE id = $1", [paper.id]);
      await lock.record(row.id, authUser, "paper_deleted", `Deleted the paper "${paper.file_name}".`);
      return done(200, { ok: true });
    }
    const data = decryptBuffer(paper.sealed);
    res.writeHead(200, {
      "Content-Type": paper.mime_type, "Content-Length": data.length, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(paper.file_name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    });
    res.end(data);
    return true;
  }

  async function handle(req, res, url) {
    const match = url.pathname.match(/^\/api\/my-chamber\/cases\/([^/]+)(?:\/(hearings|papers|tasks)(?:\/([^/]+))?)?$/);
    if ((!match && url.pathname !== "/api/my-chamber/day") || !db.dbAvailable) return false;
    const done = (status, body) => { sendJson(res, status, body); return true; };
    const authUser = getAuthUser(req);
    if (!authUser) return done(401, { ok: false, error: "Login is required." });
    const userId = String(authUser.role) === "advocate" ? await resolveDatabaseUserId(authUser) : null;
    if (!userId) return done(403, { ok: false, error: "Advocate access required." });
    if (url.pathname === "/api/my-chamber/day") return req.method === "GET" ? day(url, userId, done) : false;

    const [, caseId, part, itemId] = match;
    const row = await lock.loadCase(caseId);
    const role = row?.chamber_private ? await lock.partyRole(authUser, row) : null;
    if (!role) return done(404, { ok: false, error: "Case not found." });
    if (role === "team") return done(403, { ok: false, error: "Ask the chamber owner to share this case with you first." });

    const action = `${req.method} ${part || ""}${itemId ? "/one" : ""}`;
    if (action === "GET ") return done(200, await casePage(row, role));
    if (action === "POST hearings") return saveHearing(row, userId, await readBody(req), done);
    if (action === "POST papers") return addPaper(req, row, userId, done);
    if (["GET papers/one", "DELETE papers/one"].includes(action)) return onePaper(req, res, row, role, authUser, userId, itemId, done);
    if (action === "POST tasks") {
      const body = await readBody(req);
      const title = cleanText(body.title, 200);
      const due = String(body.due || "") || null;
      if (!title) return done(400, { ok: false, error: "Write what needs doing." });
      if (due && !isDate(due)) return done(400, { ok: false, error: "Enter a real date." });
      await db.query(
        `INSERT INTO chamber_tasks (chamber_id, case_id, title, assigned_to, assignee_name, due_at, created_by) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $4)`,
        [await chamberOf(row.user_id), row.id, title, userId, authUser.name || "Me", due && `${due}T18:00:00+05:30`],
      );
      return done(201, { ok: true });
    }
    if (action === "PATCH tasks/one" && isUuid(itemId)) {
      const finished = (await readBody(req)).done === true;
      const changed = await rows(
        "UPDATE chamber_tasks SET status = $3, completed_at = CASE WHEN $4 THEN now() END, updated_at = now() WHERE id = $1 AND case_id = $2 RETURNING id",
        [itemId, row.id, finished ? "completed" : "assigned", finished],
      );
      return changed[0] ? done(200, { ok: true }) : done(404, { ok: false, error: "Task not found." });
    }
    return done(404, { ok: false, error: "Not found." });
  }

  /**
   * One message a day, not one per case: at 6 pm for tomorrow and 7 am for today, India time.
   * It gives counts only, because the same words go out by email.
   */
  async function sendReminders(now = new Date()) {
    const today = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const hour = Number(now.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }));
    const kind = hour >= 18 && hour < 22 ? "evening" : hour >= 7 && hour < 11 ? "morning" : null;
    if (!kind) return 0;
    const date = kind === "evening" ? addDays(today, 1) : today;
    const people = await rows(
      `SELECT user_id, count(*) FILTER (WHERE left(next_date, 10) = $1)::int AS hearings, count(*) FILTER (WHERE next_date ~ '^\\d{4}-\\d{2}-\\d{2}' AND left(next_date, 10) < $2)::int AS overdue
       FROM cases WHERE chamber_private AND lower(COALESCE(status, '')) NOT IN ('closed', 'disposed') GROUP BY user_id`,
      [date, today],
    );
    let sent = 0;
    for (const person of people) {
      if (!person.hearings && !(kind === "evening" && person.overdue)) continue;
      const [claimed] = await rows("INSERT INTO chamber_reminders_sent (user_id, kind, for_date) VALUES ($1, $2, $3::date) ON CONFLICT DO NOTHING RETURNING user_id", [person.user_id, kind, date]);
      if (!claimed) continue;
      const count = (number, word) => `${number} ${word}${number === 1 ? "" : "s"}`;
      const day = kind === "evening" ? "tomorrow" : "today";
      const parts = [person.hearings && `You have ${count(person.hearings, "hearing")} ${day}.`, person.overdue && `${count(person.overdue, "case")} ${person.overdue === 1 ? "needs" : "need"} the result of a past hearing.`];
      await notify({
        eventType: "chamber_day_reminder", title: person.hearings ? `${count(person.hearings, "hearing")} ${day}` : "Hearings to update", message: parts.filter(Boolean).join(" "),
        recipients: await resolveRecipients([person.user_id]), payload: { targetUrl: "/advocate" }, sendEmail: true, ctaLabel: "Open Today", ctaUrl: portalUrl("/advocate"), priority: "high",
      });
      sent += 1;
    }
    return sent;
  }

  function start() {
    setInterval(() => { if (db.dbAvailable) sendReminders().catch((error) => console.error("Chamber reminders failed:", error.message)); }, 10 * 60_000).unref();
  }

  return { handle, sendReminders, start };
}

async function ensureChamberWorkSchema(query) {
  await query(`CREATE TABLE IF NOT EXISTS chamber_papers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
    file_name text NOT NULL, kind text NOT NULL, mime_type text NOT NULL, size_bytes integer NOT NULL,
    sealed bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await query(`CREATE TABLE IF NOT EXISTS chamber_reminders_sent (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind text NOT NULL, for_date date NOT NULL,
    sent_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, kind, for_date)
  )`);
  await query("CREATE INDEX IF NOT EXISTS chamber_papers_case_idx ON chamber_papers (case_id, created_at DESC)");
}

module.exports = { createChamberWork, ensureChamberWorkSchema };
