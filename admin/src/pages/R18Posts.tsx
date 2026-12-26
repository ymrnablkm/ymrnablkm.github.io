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
  const [catName, setCatName] = useState('');
  const [catBusy, setCatBusy] = useState(false);
  const [editingCat, setEditingCat] = useState('');
  const [editingName, setEditingName] = useState('');

  const categories = (data.r18Categories || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  const countByCategory = (categoryId: string, slug: string) =>
    (data.r18Posts || []).filter((post) => post.category === categoryId || post.category === slug).length;

  const runCat = async (task: () => Promise<void>, success: string) => {
    setCatBusy(true);
    try {
      await task();
      await refresh();
      toast(success, 'success');
    } catch (error: any) {
      toast(error.message || '操作失败', 'error');
    } finally {
      setCatBusy(false);
    }
  };

  const addCategory = async () => {
    const name = catName.trim();
    if (!name) {
      toast('请先填写子分类名称', 'error');
      return;
    }
    await runCat(async () => {
      await api('r18-categories', {
        method: 'POST',
        body: { category: { name, order: categories.length + 1 } },
      });
      setCatName('');
    }, '已新增 R18 子分类');
  };

  const renameCategory = (id: string) =>
    runCat(async () => {
      const name = editingName.trim();
      if (!name) throw new Error('名称不能为空');
      const target = categories.find((item) => item.id === id);
      await api(`r18-categories/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: { category: { ...target, name } },
      });
      setEditingCat('');
      setEditingName('');
    }, '子分类已更新');

  const moveCategory = (id: string, direction: -1 | 1) =>
    runCat(async () => {
      const index = categories.findIndex((item) => item.id === id);
      const swapIndex = index + direction;
      if (index < 0 || swapIndex < 0 || swapIndex >= categories.length) return;
      const a = categories[index];
      const b = categories[swapIndex];
      await api(`r18-categories/${encodeURIComponent(a.id)}`, {
        method: 'PUT',
        body: { category: { ...a, order: b.order } },
      });
      await api(`r18-categories/${encodeURIComponent(b.id)}`, {
        method: 'PUT',
        body: { category: { ...b, order: a.order } },
      });
    }, '已调整排序');

  const removeCategory = async (category: { id: string; name: string; slug: string }) => {
    const count = countByCategory(category.id, category.slug);
    const ok = await confirm({
      title: '删除 R18 子分类',
      message:
        count > 0
          ? `「${category.name}」下还有 ${count} 篇内容，删除后这些内容会自动移到「未分类」，不会被删除。继续吗？`
          : `确定删除子分类「${category.name}」吗？`,
      confirmText: '删除分类',
      danger: true,
    });
    if (!ok) return;
    await runCat(
      () =>
        api(`r18-categories/${encodeURIComponent(category.id)}${count > 0 ? '?moveTo=none' : ''}`, {
          method: 'DELETE',
        }),
      count > 0 ? `已删除分类，${count} 篇内容已移到未分类` : '已删除分类'
    );
  };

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
        <div className="card-head">
          <h2>R18 子分类（{categories.length}）</h2>
        </div>
        <div className="card-body stack">
          <div className="row">
            <input
              className="input"
              placeholder="新增子分类名称，例如：剧情向"
              value={catName}
              onChange={(event) => setCatName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') addCategory();
              }}
            />
            <button className="btn btn-primary" disabled={catBusy} onClick={addCategory}>
              ＋ 新增
            </button>
          </div>
          {categories.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              还没有 R18 子分类。新增后可在 R18 内容编辑页选择，前台专区会显示分类导航。
            </p>
          ) : (
            <div className="stack" style={{ gap: 6 }}>
              {categories.map((item, index) => (
                <div className="sortable-row" key={item.id} style={{ marginBottom: 0 }}>
                  <span className="muted" style={{ width: 20 }}>{index + 1}</span>
                  {editingCat === item.id ? (
                    <input
                      className="input"
                      value={editingName}
                      autoFocus
                      onChange={(event) => setEditingName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') renameCategory(item.id);
                        if (event.key === 'Escape') setEditingCat('');
                      }}
                    />
                  ) : (
                    <span style={{ flex: 1 }}>{item.name}</span>
                  )}
                  <span className="muted">{countByCategory(item.id, item.slug)} 篇</span>
                  <button
                    className="btn btn-sm"
                    disabled={catBusy || index === 0}
                    onClick={() => moveCategory(item.id, -1)}
                    title="上移"
                  >
                    ↑
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={catBusy || index === categories.length - 1}
                    onClick={() => moveCategory(item.id, 1)}
                    title="下移"
                  >
                    ↓
                  </button>
                  {editingCat === item.id ? (
                    <>
                      <button className="btn btn-sm btn-primary" disabled={catBusy} onClick={() => renameCategory(item.id)}>
                        保存
                      </button>
                      <button className="btn btn-sm" onClick={() => setEditingCat('')}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        setEditingCat(item.id);
                        setEditingName(item.name);
                      }}
                    >
                      改名
                    </button>
                  )}
                  <button className="btn btn-sm btn-danger" disabled={catBusy} onClick={() => removeCategory(item)}>
                    删除
                  </button>
                </div>
              ))}
            </div>
          )}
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
