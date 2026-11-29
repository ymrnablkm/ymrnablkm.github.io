// 热门排行：自然月周期，每月 1 号（北京时间 00:00）换期，榜单结果持久化在 D1
//
// 规则：
//   - 换期时刻：每月 1 号 00:00（UTC+8）。一期内所有访问者读取的都是同一份已生成的榜单；
//   - 首期由第一次生成时创建，按需求有效期至下一个月的 1 号之后（生产环境由数据行记录为准）；
//   - 每期榜单在换期时刻由定时任务（/api/hot/roll）或换期后首次访问生成一次，结果写入 hot_rankings；
//   - 参与排名的文章：生成月份往前第二个自然月内发布（即排除上一个自然月及更早发布的文章）；
//   - 排序依据：同一自然月窗口内的有效阅读量（不同访客数，同一访客同一期只计一次）；
//   - 首次生成（hot_rankings 为空）时没有历史周期数据，用文章总阅读数做一次初始化，
//     之后每期只使用周期阅读量；历史总阅读数照常保留、不受影响。

export const HOT_LIMIT = 10;
// 首次生成时的参与窗口（最近 30 天）
const BOOTSTRAP_WINDOW_DAYS = 30;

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

function daysBetween(from, to) {
  return dayIndex(to) - dayIndex(from);
}

export function addDays(dateString, days) {
  return new Date((dayIndex(dateString) + days) * DAY_MS).toISOString().slice(0, 10);
}

// 自然月首日（YYYY-MM-01）
export function monthStartOf(dateString) {
  return `${String(dateString).slice(0, 7)}-01`;
}

export function addMonths(dateString, months) {
  const [year, month] = monthStartOf(dateString).split('-').map(Number);
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = ((index % 12) + 12) % 12 + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
}

// 当前所属自然月（北京时间）
export function periodFor(now = new Date()) {
  const start = monthStartOf(toBeijingDate(now));
  const end = addMonths(start, 1);
  return { start, end, nextUpdate: end, days: daysBetween(start, end) };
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

function beijingMidnightIso(dateString) {
  return new Date(Date.parse(`${dateString}T00:00:00Z`) - BEIJING_OFFSET_MS).toISOString();
}

function shapePeriod(start, end) {
  return { start, end, nextUpdate: end, days: daysBetween(start, end) };
}

// 生成/读取当前有效榜单
// posts: [{ slug, title, date: 'YYYY-MM-DD' }]，由构建产物 hot-manifest.json 提供
export async function ensureHotRanking(db, { now = new Date(), posts = null } = {}) {
  await ensureHotSchema(db);
  const today = toBeijingDate(now);

  const latest = await db
    .prepare(
      'SELECT period_start, period_end, generated_at, mode, items FROM hot_rankings ORDER BY period_start DESC LIMIT 1'
    )
    .first();

  // 未到换期时间：直接返回上一期已生成的榜单，任何人都不会改变它
  if (latest && today < latest.period_end) {
    return {
      generated: false,
      pending: false,
      period: shapePeriod(latest.period_start, latest.period_end),
      mode: latest.mode || 'period',
      generatedAt: latest.generated_at,
      items: parseItems(latest.items),
    };
  }

  let start = latest ? latest.period_end : periodFor(now).start;
  // 若站点长期没有访问，落后超过一个月时直接对齐到当月，避免逐次补期
  if (start < periodFor(now).start) start = periodFor(now).start;
  const end = addMonths(start, 1);
  const isFirst = !latest;

  // 没有文章清单时无法判断发布时间，先不落库，下次请求再试
  if (!Array.isArray(posts)) {
    return { generated: false, pending: true, period: shapePeriod(start, end), mode: '', generatedAt: '', items: [] };
  }

  // 参与排名的窗口：生成月份往前第二个自然月（即排除上一个自然月内发布的文章）
  const poolStart = isFirst ? addDays(today, 1 - BOOTSTRAP_WINDOW_DAYS) : addMonths(start, -2);
  const poolEnd = isFirst ? addDays(today, 1) : addMonths(start, -1);

  let rows;
  if (isFirst) {
    // 首次生成：此前没有周期数据，用历史总阅读数做一次初始化
    rows = ((await db.prepare('SELECT slug, views FROM view_counts').all()).results) || [];
  } else {
    // 周期阅读量 = 窗口内访问过该文章的不同访客数（同一访客同一期只计一次）
    rows = (
      (await db
        .prepare(
          'SELECT slug, COUNT(DISTINCT visitor) AS views FROM view_periods WHERE created_at >= ? AND created_at < ? GROUP BY slug'
        )
        .bind(beijingMidnightIso(poolStart), beijingMidnightIso(poolEnd))
        .all()).results
    ) || [];
  }
  const counts = new Map(rows.map((row) => [row.slug, Number(row.views) || 0]));

  const items = posts
    .filter((post) => post && post.slug && /^\d{4}-\d{2}-\d{2}/.test(String(post.date || '')))
    .map((post) => ({ ...post, date: String(post.date).slice(0, 10) }))
    .filter((post) => post.date >= poolStart && post.date < poolEnd)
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
    .bind(start, end, generatedAt, mode, JSON.stringify(items))
    .run();

  // 并发请求时以先落库的为准
  const finalRow = await db
    .prepare('SELECT period_end, generated_at, mode, items FROM hot_rankings WHERE period_start = ?')
    .bind(start)
    .first();

  return {
    generated: true,
    pending: false,
    period: shapePeriod(start, (finalRow && finalRow.period_end) || end),
    mode: (finalRow && finalRow.mode) || mode,
    generatedAt: (finalRow && finalRow.generated_at) || generatedAt,
    items: parseItems(finalRow && finalRow.items ? finalRow.items : JSON.stringify(items)),
  };
}
