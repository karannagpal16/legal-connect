/**
 * Mera Chamber client logins: an advocate's own clients see their own case.
 *
 * These are not Legal Connect accounts. They live in their own tables with
 * their own sign-in, so LC's user list, password resets and roles never touch
 * them. A client sees the title, number, court and dates of the cases given to
 * them, plus only the updates and papers the advocate chose to share. Diary
 * notes, hearing notes, to-dos and invoices are never sent.
 */
const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // nothing that looks like something else
const COOKIE = "chamber_client";
const SESSION_DAYS = 14;
const FIRST_PASSWORD_DAYS = 7;
const MAX_CLIENTS = 500;
const MINUTES_15 = 15 * 60 * 1000;

const code = (length) => Array.from({ length }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join("");
const sha = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const dateOnly = (value) => (/^\d{4}-\d{2}-\d{2}/.test(String(value || "")) ? String(value).slice(0, 10) : null);
const oneLine = (value) => String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
const fail = (error, status = 400) => Object.assign(new Error(error), { clientStatus: status });

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${(await scrypt(password, salt, 64)).toString("hex")}`;
}
async function matches(password, stored) {
  // An unknown ID takes the same time as a wrong password, so IDs cannot be guessed by timing.
  const [salt, hash] = (stored || `${"0".repeat(32)}:${"0".repeat(128)}`).split(":");
  return crypto.timingSafeEqual(await scrypt(String(password).slice(0, 200), salt, 64), Buffer.from(hash, "hex")) && Boolean(stored);
}

function createChamberClients({ db, sendJson, readBody, getAuthUser, resolveDatabaseUserId, isUuid, lock, encryptText, decryptText, decryptBuffer, rateLimit, clientIp, secureCookies }) {
  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;

  async function inTransaction(work) {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(async (sql, params) => (await client.query(sql, params)).rows);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  // ---- The advocate's side ----

  async function listClients(ownerId) {
    const clients = await rows(
      `SELECT c.id, c.login_id, c.sealed_name, c.must_change, c.last_login_at, COALESCE(array_agg(l.case_id) FILTER (WHERE l.case_id IS NOT NULL), '{}') AS case_ids
       FROM chamber_clients c LEFT JOIN chamber_client_cases l ON l.client_id = c.id WHERE c.owner_id = $1 GROUP BY c.id`, [ownerId]);
    return clients.map((row) => ({ id: row.id, name: decryptText(row.sealed_name), loginId: row.login_id, waiting: row.must_change, lastLogin: row.last_login_at, caseIds: row.case_ids }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async function overview(ownerId) {
    const [link] = await rows("SELECT code FROM chamber_client_links WHERE owner_id = $1", [ownerId]);
    const cases = await rows("SELECT id, title, case_number FROM cases WHERE user_id = $1 AND chamber_private ORDER BY title", [ownerId]);
    return { ok: true, code: link?.code || null, clients: await listClients(ownerId), cases: cases.map((row) => ({ id: row.id, label: [row.title, row.case_number].filter(Boolean).join(", ") })) };
  }

  async function cleanClient(ownerId, body) {
    const name = oneLine(body.name);
    if (!name || name.length > 120) throw fail("Enter the client's name.");
    const caseIds = [...new Set((Array.isArray(body.caseIds) ? body.caseIds : []).map(String))];
    if (!caseIds.length) throw fail("Choose at least one case for this client.");
    const mine = caseIds.every(isUuid) ? await rows("SELECT id FROM cases WHERE user_id = $1 AND chamber_private AND id = ANY($2::uuid[])", [ownerId, caseIds]) : [];
    if (mine.length !== caseIds.length) throw fail("Choose cases from your own chamber.");
    return { name, caseIds };
  }

  const firstPassword = () => [code(4), code(4), code(4)].join("-").toLowerCase();

  async function manage(req, path, ownerId, authUser) {
    const [, id, part] = path.match(/^\/api\/my-chamber\/clients(?:\/([^/]+))?(?:\/(password))?$/);
    if (!id && req.method === "GET") return [200, await overview(ownerId)];
    if (!id && req.method === "POST") {
      const { name, caseIds } = await cleanClient(ownerId, await readBody(req));
      const [{ count }] = await rows("SELECT count(*)::int AS count FROM chamber_clients WHERE owner_id = $1", [ownerId]);
      if (count >= MAX_CLIENTS) throw fail(`A chamber can have up to ${MAX_CLIENTS} client logins.`, 409);
      const password = firstPassword(), loginId = code(8), hash = await hashPassword(password);
      const clientId = await inTransaction(async (query) => {
        await query("INSERT INTO chamber_client_links (owner_id, code) VALUES ($1, $2) ON CONFLICT (owner_id) DO NOTHING", [ownerId, code(12).toLowerCase()]);
        const [client] = await query("INSERT INTO chamber_clients (owner_id, login_id, sealed_name, password_hash, password_set_at) VALUES ($1, $2, $3, $4, now()) RETURNING id", [ownerId, loginId, encryptText(name), hash]);
        await query("INSERT INTO chamber_client_cases (client_id, case_id) SELECT $1, unnest($2::uuid[])", [client.id, caseIds]);
        return client.id;
      });
      for (const caseId of caseIds) await lock.record(caseId, authUser, "client_added", `Gave client login ${loginId} access to this case.`);
      return [201, { ok: true, id: clientId, loginId, password, ...await overview(ownerId) }];
    }
    const [client] = isUuid(String(id || "")) ? await rows("SELECT * FROM chamber_clients WHERE id = $1 AND owner_id = $2", [id, ownerId]) : [];
    if (!client) throw fail("Client not found.", 404);

    if (part && req.method === "POST") {
      const password = firstPassword(), hash = await hashPassword(password);
      await inTransaction(async (query) => {
        await query("UPDATE chamber_clients SET password_hash = $2, must_change = true, password_set_at = now() WHERE id = $1", [client.id, hash]);
        await query("DELETE FROM chamber_client_sessions WHERE client_id = $1", [client.id]);
      });
      return [200, { ok: true, loginId: client.login_id, password, ...await overview(ownerId) }];
    }
    if (!part && req.method === "PUT") {
      const { name, caseIds } = await cleanClient(ownerId, await readBody(req));
      const { added, removed } = await inTransaction(async (query) => {
        await query("UPDATE chamber_clients SET sealed_name = $2 WHERE id = $1", [client.id, encryptText(name)]);
        return {
          removed: await query("DELETE FROM chamber_client_cases WHERE client_id = $1 AND NOT (case_id = ANY($2::uuid[])) RETURNING case_id", [client.id, caseIds]),
          added: await query("INSERT INTO chamber_client_cases (client_id, case_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING RETURNING case_id", [client.id, caseIds]),
        };
      });
      for (const row of added) await lock.record(row.case_id, authUser, "client_added", `Gave client login ${client.login_id} access to this case.`);
      for (const row of removed) await lock.record(row.case_id, authUser, "client_removed", `Removed client login ${client.login_id} from this case.`);
      return [200, await overview(ownerId)];
    }
    if (!part && req.method === "DELETE") {
      const linked = await rows("SELECT case_id FROM chamber_client_cases WHERE client_id = $1", [client.id]);
      await db.query("DELETE FROM chamber_clients WHERE id = $1", [client.id]);
      for (const row of linked) await lock.record(row.case_id, authUser, "client_removed", `Deleted client login ${client.login_id}.`);
      return [200, await overview(ownerId)];
    }
    throw fail("Not found.", 404);
  }

  const updatesOf = async (caseIds) => (await rows("SELECT id, case_id, sealed, created_at FROM chamber_client_updates WHERE case_id = ANY($1::uuid[]) ORDER BY created_at DESC", [caseIds]))
    .map((row) => ({ id: row.id, caseId: row.case_id, message: decryptText(row.sealed), at: row.created_at }));

  /** What one case shows its client. */
  async function onCase(req, match, ownerId, authUser) {
    const [, caseId, kind, itemId] = match;
    const row = await lock.loadCase(caseId);
    const role = row?.chamber_private ? await lock.partyRole(authUser, row) : null;
    if (!role) throw fail("Case not found.", 404);
    if (role !== "owner") throw fail("Only the chamber owner can share with the client.", 403);

    if (kind === "updates" && !itemId && req.method === "POST") {
      const message = String((await readBody(req)).message || "").trim();
      if (message.length < 3 || message.length > 4000) throw fail("Write between 3 and 4,000 characters.");
      await db.query("INSERT INTO chamber_client_updates (case_id, sealed) VALUES ($1, $2)", [row.id, encryptText(message)]);
    } else if (kind === "updates" && isUuid(itemId || "") && req.method === "DELETE") {
      await db.query("DELETE FROM chamber_client_updates WHERE id = $1 AND case_id = $2", [itemId, row.id]);
    } else if (kind === "papers" && isUuid(itemId || "") && req.method === "PUT") {
      const shared = (await readBody(req)).shared === true;
      const [paper] = await rows("UPDATE chamber_papers SET client_visible = $3 WHERE id = $1 AND case_id = $2 RETURNING file_name", [itemId, row.id, shared]);
      if (!paper) throw fail("Paper not found.", 404);
      await lock.record(row.id, authUser, shared ? "paper_shared" : "paper_unshared", `${shared ? "Shared" : "Stopped sharing"} the paper "${paper.file_name}" with the client.`);
    } else if (kind || req.method !== "GET") throw fail("Not found.", 404);

    const papers = await rows("SELECT id FROM chamber_papers WHERE case_id = $1 AND client_visible", [row.id]);
    return [200, {
      ok: true, clients: (await listClients(ownerId)).filter((item) => item.caseIds.includes(row.id)).map(({ id, name }) => ({ id, name })),
      updates: await updatesOf([row.id]), sharedPapers: papers.map((paper) => paper.id),
    }];
  }

  // ---- The client's side ----

  async function firm(ownerId, full) {
    const [row] = await rows("SELECT u.name, i.sealed FROM users u LEFT JOIN chamber_identity i ON i.owner_id = u.id WHERE u.id = $1", [ownerId]);
    const look = row?.sealed ? JSON.parse(decryptText(row.sealed)) : { firmName: row?.name || "Your advocate", advocateName: row?.name || "" };
    const shown = { firmName: look.firmName, logo: look.logo || null, logoHasName: Boolean(look.logoHasName), primary: look.primary || "#172133", accent: look.accent || "#b18938" };
    // Before sign-in the page shows a name and logo only, so it cannot be read as an advertisement.
    return full ? { ...shown, advocateName: look.advocateName, phone: look.phone || "", email: look.email || "", addresses: look.addresses || [] } : shown;
  }

  const setCookie = (res, value, days) => res.setHeader("Set-Cookie", `${COOKIE}=${value}; Path=/api/my-case; HttpOnly; SameSite=Strict; Max-Age=${days * 86400}${secureCookies ? "; Secure" : ""}`);
  const tokenOf = (req) => String(req.headers.cookie || "").split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || "";

  async function startSession(res, clientId, query = rows) {
    const token = crypto.randomBytes(32).toString("base64url");
    await query(`INSERT INTO chamber_client_sessions (token_hash, client_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`, [sha(token), clientId]);
    setCookie(res, token, SESSION_DAYS);
  }

  async function signIn(req, res) {
    const body = await readBody(req);
    const loginId = String(body.loginId || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
    const wrong = "The ID or password is not right. Ask your advocate's chamber if you need a new password.";
    if (!rateLimit(`chamber-client-ip:${clientIp(req)}`, { windowMs: MINUTES_15, max: 60 }).allowed || !rateLimit(`chamber-client:${loginId}`, { windowMs: MINUTES_15, max: 10 }).allowed) {
      throw fail("Too many tries. Wait 15 minutes and try again.", 429);
    }
    const [client] = await rows(
      `SELECT c.*, c.must_change AND c.password_set_at < now() - interval '${FIRST_PASSWORD_DAYS} days' AS expired
       FROM chamber_clients c JOIN chamber_client_links l ON l.owner_id = c.owner_id WHERE c.login_id = $1 AND l.code = $2`, [loginId, String(body.code || "").toLowerCase()]);
    if (!(await matches(String(body.password || ""), client?.password_hash))) throw fail(wrong, 401);
    if (client.expired) throw fail("This first password has expired. Ask your advocate's chamber for a new one.", 401);
    await db.query("DELETE FROM chamber_client_sessions WHERE expires_at < now()");
    await startSession(res, client.id);
    await db.query("UPDATE chamber_clients SET last_login_at = now() WHERE id = $1", [client.id]);
    return [200, { ok: true }];
  }

  async function currentClient(req) {
    const token = tokenOf(req);
    if (!token) return null;
    return (await rows(
      `SELECT c.*, l.code FROM chamber_client_sessions s JOIN chamber_clients c ON c.id = s.client_id JOIN chamber_client_links l ON l.owner_id = c.owner_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`, [sha(token)]))[0] || null;
  }

  // Asked again on every request, so a case taken away disappears at once.
  const casesOf = (client) => rows(
    `SELECT c.* FROM cases c JOIN chamber_client_cases l ON l.case_id = c.id
     WHERE l.client_id = $1 AND c.user_id = $2 AND c.chamber_private ORDER BY c.next_date NULLS LAST, c.title`, [client.id, client.owner_id]);

  async function myCases(client) {
    const list = await casesOf(client);
    const ids = list.map((row) => row.id);
    const updates = await updatesOf(ids);
    const papers = await rows("SELECT id, case_id, file_name, kind, size_bytes, created_at FROM chamber_papers WHERE client_visible AND case_id = ANY($1::uuid[]) ORDER BY created_at DESC", [ids]);
    return [200, {
      ok: true, name: decryptText(client.sealed_name), today: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }), firm: await firm(client.owner_id, true),
      cases: list.map((row) => ({
        id: row.id, title: row.title || "Your case", caseNumber: row.case_number || null, court: row.court || null,
        lastDate: dateOnly(row.last_date), nextDate: dateOnly(row.next_date), closed: /^(closed|disposed)$/i.test(row.status || ""),
        updates: updates.filter((item) => item.caseId === row.id).map(({ id, message, at }) => ({ id, message, at })),
        papers: papers.filter((item) => item.case_id === row.id).map((item) => ({ id: item.id, name: item.file_name, kind: item.kind, size: item.size_bytes, at: item.created_at })),
      })),
    }];
  }

  async function changePassword(req, res, client) {
    const body = await readBody(req);
    const password = String(body.password || "");
    if (!client.must_change) {
      if (!rateLimit(`chamber-client-change:${client.id}`, { windowMs: MINUTES_15, max: 10 }).allowed) throw fail("Too many tries. Wait 15 minutes and try again.", 429);
      if (!(await matches(String(body.current || ""), client.password_hash))) throw fail("Your present password is not right.");
    }
    if (password.length < 8 || password.length > 128) throw fail("Use between 8 and 128 characters.");
    if (password.toUpperCase().includes(client.login_id) || (await matches(password, client.password_hash))) throw fail("Choose a new password that is not your ID or your old password.");
    const hash = await hashPassword(password);
    await inTransaction(async (query) => {
      // If the chamber reset the password in the meantime, theirs wins.
      const changed = await query("UPDATE chamber_clients SET password_hash = $2, must_change = false, password_set_at = now() WHERE id = $1 AND password_hash = $3 RETURNING id", [client.id, hash, client.password_hash]);
      if (!changed[0]) throw fail("Your password was changed by the chamber. Sign in again.", 401);
      await query("DELETE FROM chamber_client_sessions WHERE client_id = $1", [client.id]);
      await startSession(res, client.id, query);
    });
    return [200, { ok: true }];
  }

  async function sendPaper(res, client, paperId) {
    const ids = (await casesOf(client)).map((row) => row.id);
    const [paper] = isUuid(paperId) ? await rows("SELECT * FROM chamber_papers WHERE id = $1 AND client_visible AND case_id = ANY($2::uuid[])", [paperId, ids]) : [];
    if (!paper) throw fail("Paper not found.", 404);
    const data = decryptBuffer(paper.sealed);
    await lock.record(paper.case_id, { name: `Client ${client.login_id}` }, "client_downloaded", `Downloaded the paper "${paper.file_name}".`);
    res.writeHead(200, {
      "Content-Type": paper.mime_type, "Content-Length": data.length, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(paper.file_name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    });
    res.end(data);
    return null;
  }

  async function clientSide(req, res, url, path) {
    const look = path.match(/^\/api\/my-case\/look\/([a-z0-9]{12})$/);
    if (look && req.method === "GET") {
      const [link] = await rows("SELECT owner_id FROM chamber_client_links WHERE code = $1", [look[1]]);
      if (!link) throw fail("This link is not right. Ask your advocate's chamber for it again.", 404);
      return [200, { ok: true, firm: await firm(link.owner_id, false) }];
    }
    if (path === "/api/my-case/login" && req.method === "POST") return signIn(req, res);
    if (path === "/api/my-case/logout" && req.method === "POST") {
      await db.query("DELETE FROM chamber_client_sessions WHERE token_hash = $1", [sha(tokenOf(req))]);
      setCookie(res, "", 0);
      return [200, { ok: true }];
    }
    const client = await currentClient(req);
    if (!client) throw fail("Please sign in.", 401);
    if (path === "/api/my-case/password" && req.method === "POST") return changePassword(req, res, client);
    if (path === "/api/my-case" && req.method === "GET") {
      // Someone with two advocates is signed in to one chamber at a time.
      if (String(url.searchParams.get("code") || "") !== client.code) throw fail("Please sign in.", 401);
      if (client.must_change) return [200, { ok: true, mustChange: true }];
      return myCases(client);
    }
    if (client.must_change) throw fail("Choose your own password first.", 403);
    const paper = path.match(/^\/api\/my-case\/papers\/([^/]+)$/);
    if (paper && req.method === "GET") return sendPaper(res, client, paper[1]);
    throw fail("Not found.", 404);
  }

  async function handle(req, res, url) {
    const path = url.pathname;
    const onOneCase = path.match(/^\/api\/my-chamber\/cases\/([^/]+)\/client(?:\/(updates|papers)(?:\/([^/]+))?)?$/);
    const managing = /^\/api\/my-chamber\/clients(\/[^/]+(\/password)?)?$/.test(path);
    const theirs = /^\/api\/my-case(\/|$)/.test(path);
    if ((!onOneCase && !managing && !theirs) || !db.dbAvailable || req.method === "OPTIONS") return false;
    try {
      let answer;
      if (theirs) answer = await clientSide(req, res, url, path);
      else {
        const authUser = getAuthUser(req);
        if (!authUser) throw fail("Login is required.", 401);
        const ownerId = String(authUser.role) === "advocate" ? await resolveDatabaseUserId(authUser) : null;
        if (!ownerId) throw fail("Advocate access required.", 403);
        answer = onOneCase ? await onCase(req, onOneCase, ownerId, authUser) : await manage(req, path, ownerId, authUser);
      }
      if (answer) {
        res.setHeader("Cache-Control", "private, no-store");
        sendJson(res, ...answer);
      }
    } catch (error) {
      if (!error.clientStatus) throw error;
      sendJson(res, error.clientStatus, { ok: false, error: error.message });
    }
    return true;
  }

  return { handle, listClients, updatesOf };
}

async function ensureChamberClientSchema(query) {
  await query("ALTER TABLE chamber_papers ADD COLUMN IF NOT EXISTS client_visible boolean NOT NULL DEFAULT false");
  await query(`CREATE TABLE IF NOT EXISTS chamber_client_links (
    owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, code text NOT NULL UNIQUE
  )`);
  await query(`CREATE TABLE IF NOT EXISTS chamber_clients (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    login_id text NOT NULL UNIQUE, sealed_name text NOT NULL, password_hash text NOT NULL,
    must_change boolean NOT NULL DEFAULT true, password_set_at timestamptz NOT NULL DEFAULT now(),
    last_login_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await query(`CREATE TABLE IF NOT EXISTS chamber_client_cases (
    client_id uuid NOT NULL REFERENCES chamber_clients(id) ON DELETE CASCADE,
    case_id uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE, PRIMARY KEY (client_id, case_id)
  )`);
  await query(`CREATE TABLE IF NOT EXISTS chamber_client_sessions (
    token_hash text PRIMARY KEY, client_id uuid NOT NULL REFERENCES chamber_clients(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL
  )`);
  await query(`CREATE TABLE IF NOT EXISTS chamber_client_updates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), case_id uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    sealed text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await query("CREATE INDEX IF NOT EXISTS chamber_clients_owner_idx ON chamber_clients (owner_id)");
  await query("CREATE INDEX IF NOT EXISTS chamber_client_cases_case_idx ON chamber_client_cases (case_id)");
  await query("CREATE INDEX IF NOT EXISTS chamber_client_updates_case_idx ON chamber_client_updates (case_id, created_at DESC)");
}

module.exports = { createChamberClients, ensureChamberClientSchema };
