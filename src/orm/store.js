// Redis storage engine.
//
// Layout (PREFIX defaults to "qt"):
//   qt:t:<table>        HASH  id -> JSON row
//   qt:v:<table>        HASH  id -> row version (integer, used for optimistic locking)
//   qt:u:<table>:<name> HASH  unique value -> id (unique indexes)
//   qt:ver              HASH  table -> change counter (lets every process know when its cache is stale)
//
// All writes go through one Lua script so a batch of row writes is atomic, checked against
// the row versions the caller read, and unique-constraint safe.

const Redis = require('ioredis');
require('dotenv').config();

const PREFIX = process.env.REDIS_PREFIX || 'qt';
const tableKey = (t) => `${PREFIX}:t:${t}`;
const versionKey = (t) => `${PREFIX}:v:${t}`;
const VER_KEY = `${PREFIX}:ver`;

const COMMIT_LUA = `
local prefix = ARGV[1]
local n = tonumber(ARGV[2])
local p = 3
local ops = {}
for i = 1, n do
  local op = {}
  op.t = ARGV[p]; op.id = ARGV[p + 1]; op.ev = tonumber(ARGV[p + 2]); op.mode = ARGV[p + 3]; op.j = ARGV[p + 4]
  local ns = tonumber(ARGV[p + 5]); p = p + 6
  op.us = {}
  for k = 1, ns do op.us[k] = { ARGV[p], ARGV[p + 1] }; p = p + 2 end
  local nd = tonumber(ARGV[p]); p = p + 1
  op.ud = {}
  for k = 1, nd do op.ud[k] = { ARGV[p], ARGV[p + 1] }; p = p + 2 end
  ops[i] = op
end
local claimed = {}
for i, op in ipairs(ops) do
  if op.ev >= 0 then
    local cur = redis.call('HGET', prefix .. ':v:' .. op.t, op.id)
    local curv = 0
    if cur then curv = tonumber(cur) end
    if curv ~= op.ev then return 'V|' .. op.t .. '|' .. op.id end
  end
  for _, u in ipairs(op.us) do
    local uk = prefix .. ':u:' .. op.t .. ':' .. u[1]
    local owner = redis.call('HGET', uk, u[2])
    local ck = uk .. '|' .. u[2]
    if (owner and owner ~= op.id) or (claimed[ck] and claimed[ck] ~= op.id) then
      return 'U|' .. op.t .. '|' .. u[1]
    end
    claimed[ck] = op.id
  end
end
for i, op in ipairs(ops) do
  local dk = prefix .. ':t:' .. op.t
  local vk = prefix .. ':v:' .. op.t
  for _, u in ipairs(op.ud) do
    local uk = prefix .. ':u:' .. op.t .. ':' .. u[1]
    if redis.call('HGET', uk, u[2]) == op.id then redis.call('HDEL', uk, u[2]) end
  end
  if op.mode == 'del' then
    redis.call('HDEL', dk, op.id)
    redis.call('HDEL', vk, op.id)
  else
    redis.call('HSET', dk, op.id, op.j)
    redis.call('HINCRBY', vk, op.id, 1)
  end
  for _, u in ipairs(op.us) do
    local uk = prefix .. ':u:' .. op.t .. ':' .. u[1]
    redis.call('HSET', uk, u[2], op.id)
  end
  redis.call('HINCRBY', prefix .. ':ver', op.t, 1)
end
return 'OK'
`;

let client = null;

const getRedis = () => {
  if (client) return client;
  if (process.env.REDIS_MOCK === '1') {
    const RedisMock = require('ioredis-mock');
    client = new RedisMock();
  } else {
    const url = process.env.REDIS_URL || process.env.KV_URL || process.env.UPSTASH_REDIS_URL;
    if (!url) {
      throw new Error('REDIS_URL is not set. Add your Vercel/Upstash Redis connection string to .env');
    }
    client = new Redis(url, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: false,
      keepAlive: 10000, // Keep TLS socket warm to avoid ~6s reconnect penalties
      tls: url.startsWith('rediss://') ? {} : undefined,
    });
    client.on('error', (err) => console.error('[redis] connection error:', err.message));
  }
  client.defineCommand('qtCommit', { numberOfKeys: 0, lua: COMMIT_LUA });
  return client;
};

// In-process cache with single-flight deduplication + stale-while-revalidate (SWR).
// Remote Redis (e.g. Upstash over TLS) has high per-command RTT (~1s in some regions), so:
//   - Cached tables are served from RAM instantly (0 ms).
//   - When older than CACHE_TTL_MS, a single background refresh checks qt:ver and reloads only if changed.
//   - Concurrent cold reads for the same table share a single in-flight Promise (no duplicate HGETALLs).
//   - Writes made by this process invalidate the table immediately so local changes show up right away.
//   - Write correctness NEVER depends on the cache: commitOps checks real row versions in Lua.
const CACHE_TTL_MS = Number(process.env.REDIS_CACHE_TTL_MS ?? 60000);
const cache = new Map();
const inFlight = new Map();

const fetchTableFromRedis = (table) => {
  if (inFlight.has(table)) return inFlight.get(table);

  const p = (async () => {
    const r = getRedis();
    const cached = cache.get(table);

    // If we already have a cached snapshot and TTL > 0, check the table version first.
    if (cached && CACHE_TTL_MS > 0) {
      const ver = String((await r.hget(VER_KEY, table)) || '0');
      if (cached.ver === ver) {
        cached.checkedAt = Date.now();
        return cached;
      }
      const [data, vers] = await Promise.all([
        r.hgetall(tableKey(table)),
        r.hgetall(versionKey(table)),
      ]);
      const rows = new Map();
      const versions = new Map();
      for (const [id, json] of Object.entries(data || {})) {
        rows.set(id, JSON.parse(json));
        versions.set(id, parseInt((vers || {})[id] || '1', 10));
      }
      const entry = { ver, checkedAt: Date.now(), rows, vers: versions };
      cache.set(table, entry);
      return entry;
    }

    // Cold miss (or TTL=0): fetch ver + data + versions in parallel (1 RTT instead of 2).
    const [verRaw, data, vers] = await Promise.all([
      r.hget(VER_KEY, table),
      r.hgetall(tableKey(table)),
      r.hgetall(versionKey(table)),
    ]);
    const ver = String(verRaw || '0');
    const rows = new Map();
    const versions = new Map();
    for (const [id, json] of Object.entries(data || {})) {
      rows.set(id, JSON.parse(json));
      versions.set(id, parseInt((vers || {})[id] || '1', 10));
    }
    const entry = { ver, checkedAt: Date.now(), rows, vers: versions };
    cache.set(table, entry);
    return entry;
  })().finally(() => {
    inFlight.delete(table);
  });

  inFlight.set(table, p);
  return p;
};

const loadTable = async (table) => {
  const now = Date.now();
  const cached = cache.get(table);

  if (CACHE_TTL_MS > 0 && cached) {
    if (now - cached.checkedAt >= CACHE_TTL_MS && !inFlight.has(table)) {
      // Stale-while-revalidate: serve RAM instantly and refresh in background.
      fetchTableFromRedis(table).catch((err) => {
        console.warn(`[redis] background refresh failed for ${table}:`, err.message);
      });
    }
    return cached;
  }

  return fetchTableFromRedis(table);
};

// Pre-warm a list of tables concurrently (e.g. on server startup).
const warmTables = async (tables = []) => {
  await Promise.allSettled(tables.map((t) => fetchTableFromRedis(t)));
};

const makeError = (name, message, extra = {}) => {
  const err = new Error(message);
  err.name = name;
  Object.assign(err, extra);
  return err;
};

// ops: [{ t, id, ev, mode: 'set'|'del', json, us: [[name,value]], ud: [[name,value]] }]
const commitOps = async (ops) => {
  if (!ops.length) return;
  const args = [PREFIX, String(ops.length)];
  for (const op of ops) {
    args.push(op.t, op.id, String(op.ev), op.mode, op.json || '');
    args.push(String(op.us.length));
    op.us.forEach(([k, v]) => args.push(k, v));
    args.push(String(op.ud.length));
    op.ud.forEach(([k, v]) => args.push(k, v));
  }
  const res = await getRedis().qtCommit(...args);
  // Invalidate modified tables so this process sees fresh data immediately.
  const touched = [...new Set(ops.map((op) => op.t))];
  if (res === 'OK') {
    touched.forEach((t) => cache.delete(t));
    // Re-warm touched tables in the background right away (when caching is enabled).
    if (CACHE_TTL_MS > 0) {
      warmTables(touched).catch(() => {});
    }
    return;
  }
  touched.forEach((t) => cache.delete(t)); // our view was stale: force a fresh read before any retry
  const [kind, table, what] = String(res).split('|');
  if (kind === 'U') {
    throw makeError('SequelizeUniqueConstraintError', `${what} must be unique`, {
      errors: [{ message: `${what} must be unique`, path: what, type: 'unique violation' }],
      fields: { [what]: true },
    });
  }
  throw makeError(
    'SequelizeOptimisticLockError',
    `Another request changed this ${table} record at the same time. Please retry.`
  );
};

const clearCache = () => {
  cache.clear();
  inFlight.clear();
};

const ping = async () => {
  await getRedis().ping();
  return true;
};

module.exports = {
  getRedis,
  loadTable,
  warmTables,
  commitOps,
  clearCache,
  ping,
  makeError,
  tableKey,
  versionKey,
  PREFIX,
  VER_KEY,
};
