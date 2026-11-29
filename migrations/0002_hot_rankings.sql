-- 热门排行：30 天一期（北京时间对齐），榜单快照与周期阅读量
-- 与 server/lib/hot.js 中的 HOT_SCHEMA 保持一致；首次请求时也会自动建表。

CREATE TABLE IF NOT EXISTS view_periods (
  slug TEXT NOT NULL,
  visitor TEXT NOT NULL,
  period_start TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (slug, visitor, period_start)
);

CREATE INDEX IF NOT EXISTS idx_view_periods_period ON view_periods (period_start, slug);

CREATE TABLE IF NOT EXISTS hot_rankings (
  period_start TEXT PRIMARY KEY,
  period_end TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'period',
  items TEXT NOT NULL
);
