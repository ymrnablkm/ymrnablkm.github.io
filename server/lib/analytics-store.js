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
  `CREATE TABLE IF NOT EXISTS stat_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL,
     updated_at TEXT NOT NULL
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

      // uv 用独立去重表回填，并写回 stat_days（今日访问/本月访问/累计访问都依赖这个值）
      const uvRow = await db
        .prepare('SELECT COUNT(*) AS uv FROM stat_day_visitors WHERE date = ?')
        .bind(today)
        .first();
      const uv = Number(uvRow && uvRow.uv) || 0;

      const row = await db
        .prepare(
          `INSERT INTO stat_days (date, pv, uv, mobile, desktop, updated_at)
           VALUES (?, 1, ?, ?, ?, ?)
           ON CONFLICT(date) DO UPDATE SET
             pv = pv + 1,
             uv = MAX(uv, ?),
             mobile = mobile + ?,
             desktop = desktop + ?,
             updated_at = excluded.updated_at
           RETURNING pv, uv`
        )
        .bind(today, uv, isMobile ? 1 : 0, isMobile ? 0 : 1, now, uv, isMobile ? 1 : 0, isMobile ? 0 : 1)
        .first();

      return { pv: Number(row && row.pv) || 1, uv: Number(row && row.uv) || uv };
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

    // 当月去重访客列表（用于与 KV 历史做合并去重）
    async listMonthVisitors(monthStart) {
      await ensureSchema();
      const result = await db
        .prepare('SELECT DISTINCT visitor FROM stat_day_visitors WHERE date >= ? LIMIT 20000')
        .bind(monthStart)
        .all();
      return ((result && result.results) || []).map((row) => String(row.visitor));
    },

    // 当月去重访客数（同一设备/浏览器一个月内只计一次）
    async getMonthVisitors(monthStart) {
      await ensureSchema();
      const row = await db
        .prepare('SELECT COUNT(DISTINCT visitor) AS uv FROM stat_day_visitors WHERE date >= ?')
        .bind(monthStart)
        .first();
      return Number(row && row.uv) || 0;
    },

    // 全部历史的每日去重访问人数之和
    async getTotalUv() {
      await ensureSchema();
      const row = await db.prepare('SELECT COALESCE(SUM(uv), 0) AS total FROM stat_days').first();
      return Number(row && row.total) || 0;
    },

    async getMeta(key) {
      await ensureSchema();
      const row = await db.prepare('SELECT value FROM stat_meta WHERE key = ?').bind(key).first();
      return row ? String(row.value) : null;
    },

    async setMeta(key, value) {
      await ensureSchema();
      await db
        .prepare(
          `INSERT INTO stat_meta (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(key, String(value), new Date().toISOString())
        .run();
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

      // ---------- 网站访问（设备/浏览器去重） ----------
      // 今日 = 当日去重访客；本月 = 当月去重访客（同月多次访问只计一次）；累计 = 每日去重访问人数之和
      const todayDate = dates[dates.length - 1];
      const monthStart = `${todayDate.slice(0, 7)}-01`;
      const monthHashes = new Set();
      for (let i = 0; i < dates.length; i++) {
        if (dates[i] < monthStart) continue;
        // D1 有数据的日期不用 KV 的哈希，避免同一天重复
        const d1Day = d1Map.get(dates[i]);
        if (d1Day && d1Day.uv > 0) continue;
        for (const hash of parseDay(kvRaws[i]).v) monthHashes.add(hash);
      }

      let totalVisits = 0;
      let legacyBase = 0;
      if (db) {
        try {
          const d1 = createD1Daily(db);
          const [d1Total, monthList, cachedBase] = await Promise.all([
            d1.getTotalUv(),
            d1.listMonthVisitors(monthStart),
            d1.getMeta('legacy_uv_base'),
          ]);
          for (const hash of monthList) monthHashes.add(hash);

          // D1 上线前的 KV 历史每日去重人数只累加一次并冻结，保证累计访问不会因窗口滑动而减少
          let base = Number(cachedBase) || 0;
          if (cachedBase === null || cachedBase === undefined || cachedBase === '') {
            const firstD1Date = [...d1Map.keys()].sort()[0] || todayDate;
            base = 0;
            for (let i = 0; i < dates.length; i++) {
              if (dates[i] >= firstD1Date) break;
              base += parseDay(kvRaws[i]).uv;
            }
            await d1.setMeta('legacy_uv_base', base).catch(() => {});
          }
          legacyBase = base;

          // D1 没有、但 KV 有记录的日期（部署衔接期）补进累计
          let kvOnlyUv = 0;
          for (let i = 0; i < dates.length; i++) {
            const d1Day = d1Map.get(dates[i]);
            if (!d1Day || d1Day.uv === 0) kvOnlyUv += parseDay(kvRaws[i]).uv;
          }
          totalVisits = d1Total + base + kvOnlyUv;
        } catch (error) {
          console.warn('[analytics] 访问量查询失败，退回按日汇总：', error && error.message);
          totalVisits = sum(all, 'uv');
        }
      } else {
        totalVisits = sum(all, 'uv');
      }

      const todayUv = daily[daily.length - 1]?.uv || 0;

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
        // 网站整体访问：与文章阅读、下载三套口径互相独立
        visits: {
          today: todayUv,
          month: monthHashes.size,
          total: Math.max(totalVisits, sum(all, 'uv')),
          legacyBase,
          daily: daily.map((item) => ({ date: item.date, count: item.uv })),
        },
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
