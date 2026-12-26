// 访问统计存储：KV（生产）+ 内存（本地开发）
//
// 写入量控制：每次页面访问只写 1 个键（当日汇总），避免占满 KV 免费额度（1000 写/天）。
//   stat:day:<YYYY-MM-DD> → {"pv":n,"uv":n,"m":n,"d":n,"v":["访客哈希"...]}
// 兼容旧数据：
//   stat:pvtotal / stat:uvall / stat:uv:<date>:<vid> / stat:uvall:<vid> 只读不写，
//   累计值取「按日累加」与「旧累计键」中的较大值，历史数据不会丢失。

const MAX_DAY_HASHES = 5000;

function hashVisitor(visitorId) {
  const source = String(visitorId || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    h1 = ((h1 ^ code) * 16777619) >>> 0;
    h2 = (h2 + Math.imul(code, i + 7)) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

function beijingDate(offsetDays = 0) {
  const ts = Date.now() + 8 * 3600 * 1000 + offsetDays * 86400 * 1000;
  return new Date(ts).toISOString().slice(0, 10);
}

function parseDay(raw) {
  const empty = { pv: 0, uv: 0, m: 0, d: 0, v: [] };
  if (!raw) return empty;
  try {
    const data = JSON.parse(raw);
    const uvs = Array.isArray(data.v) ? data.v.map(String) : [];
    const pv = Number(data.pv) || 0;
    const m = Number(data.m) || 0;
    const d = Number(data.d) || 0;
    return { pv, uv: uvs.length || Number(data.uv) || 0, m, d, v: uvs };
  } catch (error) {
    return empty;
  }
}

function createMemoryBackend() {
  const map = new Map();
  return {
    async get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async put(key, value) {
      map.set(key, value);
    },
  };
}

function createKvBackend(kv) {
  return {
    async get(key) {
      return kv.get(key);
    },
    async put(key, value) {
      await kv.put(key, value);
    },
  };
}

// ---------- Cloudflare D1 按日聚合（主存储，不再受 KV 写入额度影响） ----------
const D1_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS stat_days (
     date TEXT PRIMARY KEY,
     pv INTEGER NOT NULL DEFAULT 0,
     uv INTEGER NOT NULL DEFAULT 0,
     mobile INTEGER NOT NULL DEFAULT 0,
     desktop INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS stat_day_visitors (
     date TEXT NOT NULL,
     visitor TEXT NOT NULL,
     PRIMARY KEY (date, visitor)
   )`,
];

function createD1Daily(db) {
  let schemaReady = null;
  const ensureSchema = () => {
    if (!schemaReady) {
      schemaReady = db
        .batch(D1_SCHEMA.map((sql) => db.prepare(sql)))
        .catch((error) => {
          schemaReady = null;
          throw error;
        });
    }
    return schemaReady;
  };

  return {
    async recordVisit({ visitorId, isMobile }) {
      await ensureSchema();
      const today = beijingDate(0);
      const now = new Date().toISOString();
      const visitor = hashVisitor(visitorId);

      await db
        .prepare('INSERT OR IGNORE INTO stat_day_visitors (date, visitor) VALUES (?, ?)')
        .bind(today, visitor)
        .run();

      const row = await db
        .prepare(
          `INSERT INTO stat_days (date, pv, uv, mobile, desktop, updated_at)
           VALUES (?, 1, 0, ?, ?, ?)
           ON CONFLICT(date) DO UPDATE SET
             pv = pv + 1,
             mobile = mobile + ?,
             desktop = desktop + ?,
             updated_at = excluded.updated_at
           RETURNING pv, uv`
        )
        .bind(today, isMobile ? 1 : 0, isMobile ? 0 : 1, now, isMobile ? 1 : 0, isMobile ? 0 : 1)
        .first();

      // uv 用独立表的去重访客数回填
      const uvRow = await db
        .prepare('SELECT COUNT(*) AS uv FROM stat_day_visitors WHERE date = ?')
        .bind(today)
        .first();

      return { pv: Number(row && row.pv) || 1, uv: Number(uvRow && uvRow.uv) || 0 };
    },

    async getDays(minDate) {
      await ensureSchema();
      const result = await db
        .prepare('SELECT date, pv, uv, mobile, desktop FROM stat_days WHERE date >= ?')
        .bind(minDate)
        .all();
      const map = new Map();
      for (const raw of (result && result.results) || []) {
        map.set(String(raw.date), {
          pv: Number(raw.pv) || 0,
          uv: Number(raw.uv) || 0,
          m: Number(raw.mobile) || 0,
          d: Number(raw.desktop) || 0,
        });
      }
      return map;
    },
  };
}

function buildStore({ kvBackend, db, kind }) {
  return {
    kind,

    async recordVisit({ visitorId, isMobile }) {
      let result = null;

      if (db) {
        try {
          result = await createD1Daily(db).recordVisit({ visitorId, isMobile });
        } catch (error) {
          console.warn('[analytics] D1 写入失败：', error && error.message);
        }
      }

      if (kvBackend) {
        // KV 作为历史数据源与镜像，写入失败（额度耗尽）不影响 D1 的统计
        try {
          const today = beijingDate(0);
          const key = `stat:day:${today}`;
          const day = parseDay(await kvBackend.get(key));
          day.pv += 1;
          if (isMobile) day.m += 1;
          else day.d += 1;
          const visitor = hashVisitor(visitorId);
          if (!day.v.includes(visitor) && day.v.length < MAX_DAY_HASHES) day.v.push(visitor);
          day.uv = day.v.length;
          await kvBackend.put(key, JSON.stringify(day));
          if (!result) result = { pv: day.pv, uv: day.uv };
        } catch (error) {
          /* KV 写入失败时忽略，D1 已经留痕 */
        }
      }

      return result || { pv: 0, uv: 0 };
    },

    async getOverview(days = 30) {
      const range = Math.min(Math.max(days, 7), 90);
      const span = Math.max(range, 90);

      const dates = [];
      for (let offset = span - 1; offset >= 0; offset--) dates.push(beijingDate(-offset));

      const [kvRaws, d1Map] = await Promise.all([
        kvBackend ? Promise.all(dates.map((date) => kvBackend.get(`stat:day:${date}`))) : Promise.resolve([]),
        db ? createD1Daily(db).getDays(dates[0]).catch(() => new Map()) : Promise.resolve(new Map()),
      ]);

      // 两个来源记录的是同一批访问：逐日取较大值，既不会重复计数，也不会因为某一路写入失败而丢数据
      const all = dates.map((date, index) => {
        const kvDay = kvBackend ? parseDay(kvRaws[index]) : { pv: 0, uv: 0, m: 0, d: 0, v: [] };
        const d1Day = d1Map.get(date) || { pv: 0, uv: 0, m: 0, d: 0 };
        return {
          date,
          pv: Math.max(kvDay.pv, d1Day.pv),
          uv: Math.max(kvDay.uv, d1Day.uv),
          m: Math.max(kvDay.m, d1Day.m),
          d: Math.max(kvDay.d, d1Day.d),
        };
      });

      const daily = all.slice(all.length - range);
      const sum = (list, key) => list.reduce((acc, item) => acc + (item[key] || 0), 0);

      // 兼容旧累计键：取按日累加与旧累计值中的较大者，确保历史数据不减少
      const [legacyPvRaw, legacyUvRaw] = await Promise.all([
        kvBackend ? kvBackend.get('stat:pvtotal') : Promise.resolve(null),
        kvBackend ? kvBackend.get('stat:uvall') : Promise.resolve(null),
      ]);
      const legacyPv = parseInt(legacyPvRaw || '0', 10) || 0;
      const legacyUv = parseInt(legacyUvRaw || '0', 10) || 0;
      const dailyPv = sum(all, 'pv');
      const dailyUv = sum(all, 'uv');

      return {
        source: kind,
        daily,
        totalPv: Math.max(legacyPv, dailyPv),
        totalUv: Math.max(legacyUv, dailyUv),
        today: {
          pv: daily[daily.length - 1]?.pv || 0,
          uv: daily[daily.length - 1]?.uv || 0,
        },
        yesterday: {
          pv: daily[daily.length - 2]?.pv || 0,
          uv: daily[daily.length - 2]?.uv || 0,
        },
        last7: { pv: sum(all.slice(-7), 'pv'), uv: sum(all.slice(-7), 'uv') },
        last30: { pv: sum(all.slice(-30), 'pv'), uv: sum(all.slice(-30), 'uv') },
        devices: { mobile: sum(all, 'm'), desktop: sum(all, 'd') },
      };
    },
  };
}

export function createAnalyticsStore(env) {
  if (env && env.ANALYTICS_STORE) return env.ANALYTICS_STORE;
  const db = (env && (env.VIEWS_DB || env.STATS_DB)) || null;
  const kv = (env && env.VIEWS_KV) || null;
  if (db && kv) return buildStore({ db, kvBackend: createKvBackend(kv), kind: 'd1+kv' });
  if (db) return buildStore({ db, kvBackend: null, kind: 'd1' });
  if (kv) return buildStore({ db: null, kvBackend: createKvBackend(kv), kind: 'kv' });
  // 本地开发：内存后端（dev-server 单进程），保证今日/近 30 天在本地可验证
  return buildStore({ db: null, kvBackend: createMemoryBackend(), kind: 'memory' });
}
