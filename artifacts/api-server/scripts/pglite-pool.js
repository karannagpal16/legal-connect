/**
 * Development only. A stand-in for pg's Pool that runs PostgreSQL inside Node
 * (PGlite), so tests and the local preview need no database server.
 * PGlite has one connection, so callers take turns.
 */
const { PGlite } = require("@electric-sql/pglite");
const { pgcrypto } = require("@electric-sql/pglite/contrib/pgcrypto");

function createPglitePool(dataDir = "memory://") {
  const lite = new PGlite(dataDir, { extensions: { pgcrypto } });
  let turn = Promise.resolve();
  const acquire = () => {
    let release;
    const previous = turn;
    turn = new Promise((resolve) => { release = resolve; });
    return previous.then(() => release);
  };
  const run = async (text, params = []) => {
    const result = await lite.query(text, params);
    return { ...result, rowCount: /^\s*(select|with)/i.test(text) ? result.rows.length : result.affectedRows ?? result.rows.length };
  };
  return {
    totalCount: 1, idleCount: 1, waitingCount: 0,
    on: () => undefined,
    end: () => lite.close(),
    async query(text, params) {
      const release = await acquire();
      try { return await run(text, params); } finally { release(); }
    },
    async connect() {
      const release = await acquire();
      return { query: run, release };
    },
  };
}

module.exports = { createPglitePool };
