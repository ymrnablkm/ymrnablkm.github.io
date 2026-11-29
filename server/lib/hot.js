// 热门排行：30 天一期，按北京时间对齐，榜单结果持久化在 D1
//
// 规则：
//   - 每个周期固定 30 天，边界由锚点（北京时间 2026-01-01 00:00）向后推算，与部署时间无关；
//   - 每期榜单在周期开始后首次被读取（或定时任务触发）时生成一次，生成结果存入 hot_rankings；
//   - 参与排名的文章：发布时间落在「本次生成榜单时刻」往前 30 天内，超过 30 天的一律不参与；
//   - 排序依据：同一 30 天窗口内的有效阅读量（不同访客数，同一访客同一期只计一次）；
//   - 首次生成（hot_rankings 为空）时没有历史周期数据，用文章总阅读数做一次初始化，
//     之后的每一期都只使用周期阅读量，历史总阅读数照常保留、不受影响。

export const HOT_PERIOD_DAYS = 30;
export const HOT_LIMIT = 10;
export const HOT_ANCHOR = '2026-01-01';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const HOT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS view_periods (
     slug TEXT NOT NULL,
     visitor TEXT NOT NULL,
     period_start TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (slug, visitor, period_start)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_view_periods_period ON view_periods (period_start, slug)`,
  `CREATE INDEX IF NOT EXISTS idx_view_periods_created ON view_periods (created_at)`,
  `CREATE TABLE IF NOT EXISTS hot_rankings (
     period_start TEXT PRIMARY KEY,
     period_end TEXT NOT NULL,
     generated_at TEXT NOT NULL,
     mode TEXT NOT NULL DEFAULT 'period',
     items TEXT NOT NULL
   )`,
];

// 任意时刻 → 北京时间日期字符串（YYYY-MM-DD）
export function toBeijingDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function dayIndex(dateString) {
  return Math.floor(Date.parse(`${dateString}T00:00:00Z`) / DAY_MS);
}

export function addDays(dateString, days) {
  return new Date((dayIndex(dateString) + days) * DAY_MS).toISOString().slice(0, 10);
}

// 当前周期：start/end 为北京时间日期，prevStart/prevEnd 为用于排名统计的上一周期
export function periodFor(now = new Date()) {
  const today = toBeijingDate(now);
  const offset = dayIndex(today) - dayIndex(HOT_ANCHOR);
  const index = Math.floor(offset / HOT_PERIOD_DAYS);
  const start = addDays(HOT_ANCHOR, index * HOT_PERIOD_DAYS);
  const end = addDays(start, HOT_PERIOD_DAYS);
  return {
    start,
    end,
    nextUpdate: end,
    prevStart: addDays(start, -HOT_PERIOD_DAYS),
    prevEnd: start,
    days: HOT_PERIOD_DAYS,
  };
}

// 记录周期阅读量：同一访客同一篇文章，每期只计一次
export async function recordPeriodView(db, { slug, visitor, periodStart, createdAt }) {
  await db
    .prepare(
      `INSERT OR IGNORE INTO view_periods (slug, visitor, period_start, created_at) VALUES (?, ?, ?, ?)`
    )
    .bind(slug, visitor, periodStart, createdAt)
    .run();
}

const schemaCache = new WeakMap();

function ensureHotSchema(db) {
  let ready = schemaCache.get(db);
  if (!ready) {
    ready = db.batch(HOT_SCHEMA.map((sql) => db.prepare(sql))).catch((error) => {
      schemaCache.delete(db);
      throw error;
    });
    schemaCache.set(db, ready);
  }
  return ready;
}

function parseItems(text) {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch (error) {
    return [];
  }
}

function byNewest(a, b) {
  if (a.date === b.date) return 0;
  return a.date < b.date ? 1 : -1;
}

// 生成/读取当前周期榜单
// posts: [{ slug, title, date: 'YYYY-MM-DD' }]，由构建产物 hot-manifest.json 提供
export async function ensureHotRanking(db, { now = new Date(), posts = null } = {}) {
  await ensureHotSchema(db);
  const period = periodFor(now);

  const saved = await db
    .prepare('SELECT period_start, period_end, generated_at, mode, items FROM hot_rankings WHERE period_start = ?')
    .bind(period.start)
    .first();

  if (saved) {
    return {
      generated: false,
      pending: false,
      period: { ...period, nextUpdate: saved.period_end },
      mode: saved.mode || 'period',
      generatedAt: saved.generated_at,
      items: parseItems(saved.items),
    };
  }

  // 没有文章清单时无法判断发布时间是否在 30 天内，先不落库，下次请求再试
  if (!Array.isArray(posts)) {
    return { generated: false, pending: true, period, mode: '', generatedAt: '', items: [] };
  }

  const totalRow = await db.prepare('SELECT COUNT(*) AS total FROM hot_rankings').first();
  const isFirst = !(totalRow && Number(totalRow.total) > 0);

  // 统计窗口：以「本次生成榜单的时刻」为终点，往前 30 天（含今天）
  const windowEnd = addDays(toBeijingDate(now), 1);
  const windowStart = addDays(windowEnd, -HOT_PERIOD_DAYS);
  const windowStartIso = new Date(Date.parse(`${windowStart}T00:00:00Z`) - BEIJING_OFFSET_MS).toISOString();

  let rows;
  if (isFirst) {
    // 首次生成：此前没有周期数据，用历史总阅读数做一次初始化
    rows = ((await db.prepare('SELECT slug, views FROM view_counts').all()).results) || [];
  } else {
    // 周期阅读量 = 窗口内访问过该文章的不同访客数（同一访客同一期只计一次）
    rows = (
      (await db
        .prepare('SELECT slug, COUNT(DISTINCT visitor) AS views FROM view_periods WHERE created_at >= ? GROUP BY slug')
        .bind(windowStartIso)
        .all()).results
    ) || [];
  }
  const counts = new Map(rows.map((row) => [row.slug, Number(row.views) || 0]));

  const items = posts
    .filter((post) => post && post.slug && /^\d{4}-\d{2}-\d{2}/.test(String(post.date || '')))
    .map((post) => ({ ...post, date: String(post.date).slice(0, 10) }))
    .filter((post) => post.date >= windowStart && post.date < windowEnd)
    .map((post) => ({
      slug: post.slug,
      title: post.title || post.slug,
      views: counts.get(post.slug) || 0,
      date: post.date,
    }))
    .sort((a, b) => b.views - a.views || byNewest(a, b))
    .slice(0, HOT_LIMIT)
    .map((item, index) => ({ rank: index + 1, slug: item.slug, title: item.title, views: item.views }));

  const mode = isFirst ? 'bootstrap' : 'period';
  const generatedAt = new Date(now).toISOString();

  await db
    .prepare(
      `INSERT OR IGNORE INTO hot_rankings (period_start, period_end, generated_at, mode, items)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(period.start, period.end, generatedAt, mode, JSON.stringify(items))
    .run();

  // 并发请求时以先落库的为准
  const finalRow = await db
    .prepare('SELECT period_end, generated_at, mode, items FROM hot_rankings WHERE period_start = ?')
    .bind(period.start)
    .first();

  return {
    generated: true,
    pending: false,
    period: { ...period, nextUpdate: (finalRow && finalRow.period_end) || period.end },
    mode: (finalRow && finalRow.mode) || mode,
    generatedAt: (finalRow && finalRow.generated_at) || generatedAt,
    items: parseItems(finalRow && finalRow.items ? finalRow.items : JSON.stringify(items)),
  };
}
