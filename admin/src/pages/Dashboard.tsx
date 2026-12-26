import { useEffect, useState } from 'react';
import { api, formatDate } from '../api';
import { useData } from '../context';
import { navigate } from '../components/ui';

interface AnalyticsData {
  overview: {
    daily: { date: string; pv: number; uv: number }[];
    totalPv: number;
    totalUv: number;
    today: { pv: number; uv: number };
    last30: { pv: number; uv: number };
  };
  topArticles: { slug: string; views: number }[];
}

interface TrendData {
  supported: boolean;
  daily: { date: string; count: number }[];
}

function Bars({ items, unit }: { items: { label: string; value: number }[]; unit: string }) {
  if (items.length === 0) {
    return <p className="muted" style={{ margin: 0 }}>暂无数据</p>;
  }
  const max = Math.max(...items.map((item) => item.value), 1);
  return (
    <div className="trend-bars" role="img" aria-label={`${unit}趋势`}>
      {items.map((item) => (
        <span className="trend-bar" key={item.label} title={`${item.label}：${item.value}`}>
          <span className="trend-bar-fill" style={{ height: `${Math.max((item.value / max) * 100, 2)}%` }} />
        </span>
      ))}
    </div>
  );
}

export function Dashboard() {
  const { data } = useData();
  const posts = data.posts;
  const published = posts.filter((post) => !post.draft && !post.offline).length;
  const drafts = posts.filter((post) => post.draft).length;
  const downloadTotal = Object.values(data.downloadCounts || {}).reduce((sum, value) => sum + (Number(value) || 0), 0);

  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [analyticsError, setAnalyticsError] = useState('');
  const [trend, setTrend] = useState<TrendData | null>(null);

  useEffect(() => {
    let alive = true;
    api<AnalyticsData>('analytics?days=30')
      .then((result) => {
        if (alive) setAnalytics(result);
      })
      .catch((error) => {
        if (alive) setAnalyticsError(error.message || '访问统计读取失败');
      });
    api<TrendData>('downloads/trend?days=30')
      .then((result) => {
        if (alive) setTrend(result);
      })
      .catch(() => {
        if (alive) setTrend({ supported: false, daily: [] });
      });
    return () => {
      alive = false;
    };
  }, []);

  const latest = [...posts]
    .filter((post) => !post.draft)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5);

  const topArticles = (analytics?.topArticles || [])
    .map((item) => {
      const post = posts.find((entry) => entry.slug === item.slug);
      return { ...item, title: post?.title || item.slug };
    })
    .slice(0, 5);

  const views30 = analytics?.overview.daily.map((item) => ({ label: item.date, value: item.pv })) || [];
  const downloads30 = (trend?.daily || []).map((item) => ({ label: item.date, value: item.count }));
  // 网站访问：今日 / 本月去重访客 + 累计（每日去重人数之和），与文章阅读、下载互相独立
  const visits: { today: number; month: number; total: number; daily?: { date: string; count: number }[] } | null =
    analytics ? (analytics.overview as any).visits || null : null;
  // 每日网站访问趋势（去重访客）
  const visits30 = (visits?.daily || []).map((item) => ({ label: item.date, value: item.count }));

  return (
    <div className="stack">
      <div className="stat-grid">
        <div className="stat">
          <div className="label">文章总数</div>
          <div className="value">{posts.length}</div>
        </div>
        <div className="stat">
          <div className="label">今日访问</div>
          <div className="value">{visits ? visits.today : '—'}</div>
        </div>
        <div className="stat">
          <div className="label">本月访问</div>
          <div className="value">{visits ? visits.month : '—'}</div>
        </div>
        <div className="stat">
          <div className="label">累计访问</div>
          <div className="value">{visits ? visits.total : '—'}</div>
        </div>
        <div className="stat">
          <div className="label">今日浏览</div>
          <div className="value">{analytics ? analytics.overview.today.pv : '—'}</div>
        </div>
        <div className="stat">
          <div className="label">最近 30 天浏览</div>
          <div className="value">{analytics ? analytics.overview.last30.pv : '—'}</div>
        </div>
        <div className="stat">
          <div className="label">累计下载</div>
          <div className="value">{downloadTotal}</div>
        </div>
        <div className="stat">
          <div className="label">已发布 / 草稿</div>
          <div className="value">
            {published}
            <small>/ {drafts}</small>
          </div>
        </div>
        <div className="stat">
          <div className="label">公告</div>
          <div className="value">{data.announcements.length}</div>
        </div>
        <div className="stat">
          <div className="label">分类 / 图片</div>
          <div className="value">
            {data.categories.length}
            <small>/ {data.media.length}</small>
          </div>
        </div>
        <div className="stat">
          <div className="label">回收站</div>
          <div className="value">{data.trash.length}</div>
        </div>
      </div>

      {analyticsError && <div className="alert error">{analyticsError}</div>}

      <p className="muted" style={{ margin: 0 }}>
        统计来源：浏览 {analytics ? (analytics.overview as any).source || '未知' : '未连接'} · 下载{' '}
        {data.downloadSource || '未连接'}
        {analytics && (analytics.overview as any).source === 'memory'
          ? '（内存：服务重启后归零，需在部署环境绑定统计 D1）'
          : ''}
      </p>

      <div className="card">
        <div className="card-head">
          <h2>快捷入口</h2>
        </div>
        <div className="card-body">
          <div className="quick-grid">
            <button className="quick" onClick={() => navigate('/posts/new')}>
              <span>➕</span>新建文章
            </button>
            <button className="quick" onClick={() => navigate('/announcements')}>
              <span>📣</span>发布公告
            </button>
            <button className="quick" onClick={() => navigate('/home')}>
              <span>🖼</span>首页精选 / 热门
            </button>
            <button className="quick" onClick={() => navigate('/categories')}>
              <span>🗂</span>分类管理
            </button>
            <button className="quick" onClick={() => navigate('/profile')}>
              <span>👤</span>个人资料
            </button>
            <button className="quick" onClick={() => navigate('/analytics')}>
              <span>📈</span>数据统计
            </button>
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <h2>最新发布</h2>
            <button className="link-btn" onClick={() => navigate('/posts')}>
              全部 →
            </button>
          </div>
          <div className="card-body" style={{ padding: 0 }}>
            {latest.length === 0 ? (
              <p className="muted" style={{ padding: 18, margin: 0 }}>
                暂无数据
              </p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>标题</th>
                      <th>发布时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {latest.map((post) => (
                      <tr key={post.slug} style={{ cursor: 'pointer' }} onClick={() => navigate(`/posts/${post.slug}`)}>
                        <td>
                          <span className="title-cell">{post.title}</span>
                        </td>
                        <td className="muted">{formatDate(post.date)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>热门排行</h2>
            <button className="link-btn" onClick={() => navigate('/analytics')}>
              更多 →
            </button>
          </div>
          <div className="card-body">
            {topArticles.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>暂无数据</p>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                {topArticles.map((item, index) => (
                  <div className="sortable-row" key={item.slug} style={{ marginBottom: 0 }}>
                    <span className="muted" style={{ width: 18 }}>{index + 1}</span>
                    <button className="link-btn" style={{ flex: 1, textAlign: 'left' }} onClick={() => navigate(`/posts/${item.slug}`)}>
                      {item.title}
                    </button>
                    <span className="muted">{item.views} 阅读</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <h2>浏览趋势（最近 30 天）</h2>
            <span className="muted">{analytics ? `共 ${analytics.overview.last30.pv} 次` : ''}</span>
          </div>
          <div className="card-body">
            {analytics ? (
              <>
                <Bars items={views30} unit="浏览" />
                <div className="trend-axis">
                  <span>{views30[0]?.label || ''}</span>
                  <span>{views30[views30.length - 1]?.label || ''}</span>
                </div>
              </>
            ) : (
              <p className="muted" style={{ margin: 0 }}>暂无数据</p>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>下载趋势（最近 30 天）</h2>
            <span className="muted">
              {trend?.supported ? `共 ${downloads30.reduce((sum, item) => sum + item.value, 0)} 次` : ''}
            </span>
          </div>
          <div className="card-body">
            {trend?.supported ? (
              <>
                <Bars items={downloads30} unit="下载" />
                <div className="trend-axis">
                  <span>{downloads30[0]?.label || ''}</span>
                  <span>{downloads30[downloads30.length - 1]?.label || ''}</span>
                </div>
              </>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                暂无数据（按日下载趋势需要 D1 下载统计）
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>每日网站访问趋势（最近 30 天，按设备去重）</h2>
          <span className="muted">{visits ? `累计 ${visits.total} 次` : ''}</span>
        </div>
        <div className="card-body">
          {visits && visits30.length > 0 ? (
            <>
              <Bars items={visits30} unit="访问" />
              <div className="trend-axis">
                <span>{visits30[0]?.label || ''}</span>
                <span>{visits30[visits30.length - 1]?.label || ''}</span>
              </div>
            </>
          ) : (
            <p className="muted" style={{ margin: 0 }}>暂无数据</p>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>最近操作</h2>
          <button className="link-btn" onClick={() => navigate('/status')}>
            系统状态 →
          </button>
        </div>
        <div className="card-body stack" style={{ gap: 8 }}>
          {data.status.commits.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>暂无数据</p>
          ) : (
            data.status.commits.slice(0, 6).map((commit) => (
              <div className="sortable-row" key={commit.sha} style={{ marginBottom: 0 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {commit.message.replace(/^后台/, '').replace(/（[^（）]*）\s*$/, '')}
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {formatDate(commit.date)} · {commit.author}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
