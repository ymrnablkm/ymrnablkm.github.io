// 统计数据的备份导出与恢复（D1 + KV）
//
// 原则：
//   1) 只导出与网站统计相关的表与键（浏览量、下载量、周期统计、热门榜、按日访问汇总）；
//   2) 读取失败直接抛错，绝不静默生成“缺数据但看起来成功”的备份；
//   3) 恢复时先整体校验再写入；缺少对应存储绑定（D1/KV）时明确阻止，而不是静默跳过。
import { D1_SCHEMA as VIEWS_SCHEMA } from './views-store.js';
import { HOT_SCHEMA } from './hot.js';
import { D1_SCHEMA as DOWNLOADS_SCHEMA } from './downloads-store.js';

export const STATS_DIR = 'statistics';
const PAGE_SIZE = 2000;
const MAX_ROWS_PER_TABLE = 50000;
const MAX_KV_KEYS = 20000;
const WRITE_BATCH = 50;

const TABLES = [
  {
    name: 'view_counts',
    db: 'views',
    sql: 'SELECT slug, views, updated_at FROM view_counts ORDER BY slug',
    upsert: `INSERT INTO view_counts (slug, views, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(slug) DO UPDATE SET views = excluded.views, updated_at = excluded.updated_at`,
  },
  {
    name: 'view_seen',
    db: 'views',
    sql: 'SELECT slug, visitor, created_at FROM view_seen ORDER BY slug, visitor',
    upsert: `INSERT OR IGNORE INTO view_seen (slug, visitor, created_at) VALUES (?, ?, ?)`,
  },
  {
    name: 'view_periods',
    db: 'views',
    sql: 'SELECT slug, visitor, period_start, created_at FROM view_periods ORDER BY slug, period_start, visitor',
    upsert: `INSERT OR IGNORE INTO view_periods (slug, visitor, period_start, created_at) VALUES (?, ?, ?, ?)`,
  },
  {
    name: 'hot_rankings',
    db: 'views',
    sql: 'SELECT period_start, period_end, generated_at, mode, items FROM hot_rankings ORDER BY period_start',
    upsert: `INSERT INTO hot_rankings (period_start, period_end, generated_at, mode, items) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(period_start) DO UPDATE SET period_end = excluded.period_end,
               generated_at = excluded.generated_at, mode = excluded.mode, items = excluded.items`,
  },
  {
    name: 'download_counts',
    db: 'downloads',
    sql: 'SELECT slug, download_count, updated_at FROM download_counts ORDER BY slug',
    upsert: `INSERT INTO download_counts (slug, download_count, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(slug) DO UPDATE SET download_count = excluded.download_count, updated_at = excluded.updated_at`,
  },
  {
    name: 'download_hits',
    db: 'downloads',
    sql: 'SELECT slug, visitor_id, created_at FROM download_hits ORDER BY slug, visitor_id',
    upsert: `INSERT OR IGNORE INTO download_hits (slug, visitor_id, created_at) VALUES (?, ?, ?)`,
  },
];

// KV 中与网站统计相关的键前缀；seen:/dlseen:/uv: 是短期去重标记，不属于统计数据
const KV_PREFIXES = ['stat:day:', 'view:', 'download:', 'stat:pvtotal', 'stat:uvall'];

function viewsDb(env) {
  return (env && (env.VIEWS_DB || env.STATS_DB)) || null;
}

function downloadsDb(env) {
  return (env && (env.DOWNLOADS_DB || env.VIEWS_DB || env.STATS_DB)) || null;
}

function dbFor(env, kind) {
  return kind === 'downloads' ? downloadsDb(env) : viewsDb(env);
}

function isMissingTable(error) {
  return /no such table|does not exist/i.test(String((error && error.message) || error));
}

async function selectAll(db, sql) {
  const rows = [];
  let offset = 0;
  let truncated = false;
  for (;;) {
    const result = await db.prepare(`${sql} LIMIT ? OFFSET ?`).bind(PAGE_SIZE, offset).all();
    const batch = (result && result.results) || [];
    for (const row of batch) {
      if (rows.length >= MAX_ROWS_PER_TABLE) {
        truncated = true;
        break;
      }
      rows.push({ ...row });
    }
    if (truncated || batch.length < PAGE_SIZE) break;
    offset += batch.length;
  }
  return { rows, truncated };
}

async function dumpKv(kv) {
  const values = {};
  const stats = { bound: true, keys: 0, bytes: 0, truncated: false, prefixes: KV_PREFIXES };
  outer: for (const prefix of KV_PREFIXES) {
    let cursor;
    do {
      const page = await kv.list({ prefix, cursor, limit: 1000 });
      for (const key of page.keys || []) {
        if (stats.keys >= MAX_KV_KEYS) {
          stats.truncated = true;
          break outer;
        }
        const text = await kv.get(key.name);
        if (text === null || text === undefined) continue;
        values[key.name] = String(text);
        stats.keys += 1;
        stats.bytes += String(text).length + key.name.length;
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  }
  return { values, stats };
}

// 收集统计数据，返回可写入备份包的文件列表与摘要
export async function collectStatistics(env) {
  const files = [];
  const summary = {
    collectedAt: new Date().toISOString(),
    d1: { bound: false, tables: {} },
    kv: { bound: false, keys: 0, bytes: 0, truncated: false },
    totals: { views: 0, downloads: 0, visitors: 0, periods: 0, hotRankings: 0 },
    truncated: false,
    notes: [],
  };

  for (const table of TABLES) {
    const db = dbFor(env, table.db);
    if (!db) {
      summary.d1.tables[table.name] = { available: false, rows: 0, reason: '当前环境未绑定 D1' };
      continue;
    }
    summary.d1.bound = true;
    let result;
    try {
      result = await selectAll(db, table.sql);
    } catch (error) {
      if (!isMissingTable(error)) {
        throw new Error(`读取统计表 ${table.name} 失败，备份已中止：${error.message || error}`);
      }
      summary.d1.tables[table.name] = { available: false, rows: 0, reason: '统计表尚未创建' };
      continue;
    }
    summary.d1.tables[table.name] = { available: true, rows: result.rows.length, truncated: result.truncated };
    if (result.truncated) {
      summary.truncated = true;
      summary.notes.push(`统计表 ${table.name} 超过 ${MAX_ROWS_PER_TABLE} 行，本次只导出了前 ${MAX_ROWS_PER_TABLE} 行`);
    }
    if (table.name === 'view_counts') {
      summary.totals.views = result.rows.reduce((sum, row) => sum + (Number(row.views) || 0), 0);
    }
    if (table.name === 'view_seen') summary.totals.visitors = result.rows.length;
    if (table.name === 'view_periods') summary.totals.periods = result.rows.length;
    if (table.name === 'hot_rankings') summary.totals.hotRankings = result.rows.length;
    if (table.name === 'download_counts') {
      summary.totals.downloads = result.rows.reduce((sum, row) => sum + (Number(row.download_count) || 0), 0);
    }
    files.push({
      name: `${STATS_DIR}/d1-${table.name}.json`,
      text: JSON.stringify({ table: table.name, exportedAt: summary.collectedAt, rows: result.rows }, null, 0),
    });
  }

  if (env && env.VIEWS_KV) {
    const { values, stats } = await dumpKv(env.VIEWS_KV);
    summary.kv = { ...stats, bound: true };
    if (stats.truncated) {
      summary.truncated = true;
      summary.notes.push(`KV 统计键超过 ${MAX_KV_KEYS} 个，本次只导出了前 ${MAX_KV_KEYS} 个`);
    }
    files.push({
      name: `${STATS_DIR}/kv-stat.json`,
      text: JSON.stringify({ exportedAt: summary.collectedAt, prefixes: KV_PREFIXES, values }, null, 0),
    });
  } else {
    summary.kv = { bound: false, keys: 0, bytes: 0, truncated: false };
  }

  if (!summary.d1.bound && !summary.kv.bound) {
    summary.notes.push('当前环境既未绑定 D1 也未绑定 KV，统计数据仅存在于进程内存，无法备份（恢复时也不会伪造）');
  }

  files.unshift({
    name: `${STATS_DIR}/summary.json`,
    text: JSON.stringify(summary, null, 2),
  });

  return { files, summary };
}

// 把 statistics/*.json 解析成待写入结构（只解析与校验，不写库）
export function parseStatisticsFiles(textByName) {
  const summaryText = textByName.get(`${STATS_DIR}/summary.json`);
  if (!summaryText) return null;

  let summary;
  try {
    summary = JSON.parse(summaryText);
  } catch (error) {
    throw new Error('统计数据摘要文件损坏（summary.json）');
  }

  const tables = {};
  for (const table of TABLES) {
    const raw = textByName.get(`${STATS_DIR}/d1-${table.name}.json`);
    if (!raw) continue;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`统计数据文件损坏（d1-${table.name}.json）`);
    }
    if (!parsed || parsed.table !== table.name || !Array.isArray(parsed.rows)) {
      throw new Error(`统计数据文件结构不正确（d1-${table.name}.json）`);
    }
    for (const row of parsed.rows) {
      if (!row || typeof row.slug !== 'string' || !row.slug) {
        throw new Error(`统计数据行不合法（d1-${table.name}.json）`);
      }
    }
    tables[table.name] = parsed.rows;
  }

  let kv = null;
  const kvText = textByName.get(`${STATS_DIR}/kv-stat.json`);
  if (kvText) {
    let parsed;
    try {
      parsed = JSON.parse(kvText);
    } catch (error) {
      throw new Error('KV 统计数据文件损坏（kv-stat.json）');
    }
    if (!parsed || typeof parsed.values !== 'object' || parsed.values === null) {
      throw new Error('KV 统计数据文件结构不正确（kv-stat.json）');
    }
    kv = parsed.values;
  }

  return { summary, tables, kv };
}

// 检查当前环境能否完整恢复这份统计数据（缺绑定则阻止，不静默跳过）
export function checkStatisticsRestorable(env, parsed) {
  if (!parsed) return { restorable: false, reason: '备份中没有统计数据（statistics/）', blocked: [] };
  const blocked = [];
  for (const table of TABLES) {
    const rows = parsed.tables[table.name];
    if (!rows || rows.length === 0) continue;
    if (!dbFor(env, table.db)) {
      blocked.push(`D1 表 ${table.name}（${rows.length} 行）：当前环境未绑定${table.db === 'downloads' ? '下载统计 D1' : '阅读统计 D1'}`);
    }
  }
  if (parsed.kv && Object.keys(parsed.kv).length > 0 && !(env && env.VIEWS_KV)) {
    blocked.push(`KV 统计（${Object.keys(parsed.kv).length} 个键）：当前环境未绑定 VIEWS_KV`);
  }
  return { restorable: blocked.length === 0, blocked, reason: blocked.length ? '统计数据无法完整恢复' : '' };
}

async function ensureSchemas(env, tables) {
  const targets = new Map();
  const add = (db, sqls) => {
    if (!db) return;
    if (!targets.has(db)) targets.set(db, new Set());
    sqls.forEach((sql) => targets.get(db).add(sql));
  };
  if (['view_counts', 'view_seen', 'view_periods', 'hot_rankings'].some((name) => tables[name])) {
    add(viewsDb(env), [...VIEWS_SCHEMA, ...HOT_SCHEMA]);
  }
  if (['download_counts', 'download_hits'].some((name) => tables[name])) {
    add(downloadsDb(env), DOWNLOADS_SCHEMA);
  }
  // 同一个 D1 绑定上不能并发开启事务（本地 SQLite 尤其明显），逐库顺序执行
  for (const [db, sqls] of targets) {
    await db.batch(Array.from(sqls).map((sql) => db.prepare(sql)));
  }
}

function valuesOf(table, row) {
  switch (table.name) {
    case 'view_counts':
      return [row.slug, Number(row.views) || 0, row.updated_at || new Date().toISOString()];
    case 'view_seen':
      return [row.slug, row.visitor, row.created_at || new Date().toISOString()];
    case 'view_periods':
      return [row.slug, row.visitor, row.period_start, row.created_at || new Date().toISOString()];
    case 'hot_rankings':
      return [row.period_start, row.period_end, row.generated_at, row.mode || 'period', row.items];
    case 'download_counts':
      return [row.slug, Number(row.download_count) || 0, row.updated_at || new Date().toISOString()];
    case 'download_hits':
      return [row.slug, row.visitor_id, row.created_at || new Date().toISOString()];
    default:
      return [];
  }
}

// 写入统计数据：先整体校验，再分批写入；任何一批失败都会抛出，不会报告成功
export async function applyStatistics(env, parsed) {
  const check = checkStatisticsRestorable(env, parsed);
  if (!check.restorable) throw new Error(`${check.reason}：${check.blocked.join('；')}`);
  if (!parsed) return { applied: false, tables: {}, kvKeys: 0 };

  await ensureSchemas(env, parsed.tables);

  const written = {};
  for (const table of TABLES) {
    const rows = parsed.tables[table.name];
    if (!rows || rows.length === 0) continue;
    const db = dbFor(env, table.db);
    for (let i = 0; i < rows.length; i += WRITE_BATCH) {
      const chunk = rows.slice(i, i + WRITE_BATCH);
      await db.batch(chunk.map((row) => db.prepare(table.upsert).bind(...valuesOf(table, row))));
    }
    written[table.name] = rows.length;
  }

  let kvKeys = 0;
  if (parsed.kv && env && env.VIEWS_KV) {
    for (const [key, value] of Object.entries(parsed.kv)) {
      await env.VIEWS_KV.put(key, String(value));
      kvKeys += 1;
    }
  }

  return { applied: true, tables: written, kvKeys };
}
