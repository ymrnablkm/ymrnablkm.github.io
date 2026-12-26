import { useMemo, useState } from 'react';
import { api, formatDate } from '../api';
import { useData } from '../context';
import type { Post } from '../types';
import { navigate, useConfirm, useToast } from '../components/ui';

// R18 专区：独立集合（content/r18），与普通文章物理隔离
export function R18PostsPage() {
  const { data, refresh } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const list = useMemo(() => {
    let items = [...(data.r18Posts || [])];
    if (keyword.trim()) {
      const key = keyword.trim().toLowerCase();
      items = items.filter(
        (post) =>
          post.title.toLowerCase().includes(key) ||
          post.description.toLowerCase().includes(key) ||
          post.tags.join(' ').toLowerCase().includes(key)
      );
    }
    if (status === 'draft') items = items.filter((post) => post.draft);
    if (status === 'published') items = items.filter((post) => !post.draft);
    if (status === 'offline') items = items.filter((post) => post.offline);
    return items.sort((a, b) => b.date.localeCompare(a.date));
  }, [data.r18Posts, keyword, status]);

  const run = async (task: () => Promise<void>, success: string) => {
    setBusy(true);
    try {
      await task();
      await refresh();
      toast(success, 'success');
    } catch (error: any) {
      toast(error.message || '操作失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const update = async (post: Post, changes: Partial<Post>) => {
    await api(`posts/${post.slug}?scope=r18`, {
      method: 'PUT',
      body: { post: { ...post, ...changes }, sha: post.sha },
    });
  };

  const toggleDraft = (post: Post) =>
    run(() => update(post, { draft: !post.draft }), post.draft ? '已发布 R18 内容' : '已撤回为草稿');

  const remove = async (post: Post) => {
    const ok = await confirm({
      title: '移入回收站',
      message: `确定把《${post.title}》移入回收站吗？可以在回收站中恢复。`,
      confirmText: '移入回收站',
      danger: true,
    });
    if (!ok) return;
    await run(() => api(`posts/${post.slug}?scope=r18`, { method: 'DELETE' }), '已移入回收站');
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>R18 内容（{list.length}）</h2>
          <button className="btn btn-primary" onClick={() => navigate('/r18/new')}>
            ＋ 新建 R18 内容
          </button>
        </div>
        <div className="card-body stack">
          <p className="muted" style={{ margin: 0 }}>
            独立目录存储，不参与分类、首页、精选、热门与搜索；前台仅在
            <a href="/r18/" target="_blank" rel="noreferrer" style={{ marginLeft: 4 }}>
              R18 专区（需年龄确认）
            </a>
            展示。请只发布合法合规的成年人内容。
          </p>
          <div className="grid-2">
            <input
              className="input"
              placeholder="搜索标题、简介或标签…"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
            />
            <select className="select" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">全部状态</option>
              <option value="published">已发布</option>
              <option value="draft">草稿</option>
              <option value="offline">已下架</option>
            </select>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="only-mobile">
          {list.map((post) => (
            <div className="mobile-item" key={post.slug}>
              <div className="top">
                <div className="title">
                  {post.title}
                  <div className="muted">/r18/{post.slug}</div>
                </div>
              </div>
              <div className="meta">
                <span className={`badge ${post.offline ? 'gray' : post.draft ? 'gray' : 'green'}`}>
                  {post.offline ? '已下架' : post.draft ? '草稿' : '已发布'}
                </span>
                <span className="muted">{formatDate(post.date)}</span>
                <span className="muted">
                  阅读 {data.viewCounts?.[post.slug] ?? 0} · 下载 {data.downloadCounts?.[post.slug] ?? 0}
                </span>
              </div>
              <div className="actions">
                <button className="btn btn-sm" onClick={() => navigate(`/r18/${post.slug}`)}>
                  编辑
                </button>
                <button className="btn btn-sm" disabled={busy} onClick={() => toggleDraft(post)}>
                  {post.draft ? '发布' : '撤回'}
                </button>
                <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(post)}>
                  删除
                </button>
              </div>
            </div>
          ))}
          {list.length === 0 && (
            <div className="empty">
              <div className="icon">🔞</div>
              <p>还没有 R18 内容</p>
            </div>
          )}
        </div>

        <div className="only-desktop table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>标题</th>
                <th>访问地址</th>
                <th>发布时间</th>
                <th>阅读 / 下载</th>
                <th>状态</th>
                <th style={{ width: 190 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((post) => (
                <tr key={post.slug}>
                  <td>
                    <button className="link-btn" onClick={() => navigate(`/r18/${post.slug}`)} style={{ textAlign: 'left' }}>
                      <span className="title-cell">{post.title}</span>
                    </button>
                  </td>
                  <td className="muted">/r18/{post.slug}/</td>
                  <td className="muted">{formatDate(post.date)}</td>
                  <td className="muted">
                    {data.viewCounts?.[post.slug] ?? 0} / {data.downloadCounts?.[post.slug] ?? 0}
                  </td>
                  <td>
                    <span className={`badge ${post.offline ? 'gray' : post.draft ? 'gray' : 'green'}`}>
                      {post.offline ? '下架' : post.draft ? '草稿' : '发布'}
                    </span>
                  </td>
                  <td>
                    <div className="row" style={{ gap: 4 }}>
                      <button className="btn btn-sm" onClick={() => navigate(`/r18/${post.slug}`)}>
                        编辑
                      </button>
                      <button className="btn btn-sm" disabled={busy} onClick={() => toggleDraft(post)}>
                        {post.draft ? '发布' : '撤回'}
                      </button>
                      <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(post)}>
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.length === 0 && (
            <div className="empty">
              <div className="icon">🔞</div>
              <p>还没有 R18 内容</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
