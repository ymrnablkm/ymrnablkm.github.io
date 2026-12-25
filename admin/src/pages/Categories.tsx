import { Fragment, useState } from 'react';
import { api } from '../api';
import { useData } from '../context';
import type { Category } from '../types';
import { MediaPicker } from '../components/MediaPicker';
import { Field, Modal, useConfirm, useToast } from '../components/ui';

const MAX_TOP = 8;
const MAX_CHILD = 8;

const emptyCategory = (index: number, parent: string | null = null): Category => ({
  id: '',
  name: '',
  slug: '',
  parent,
  icon: '📁',
  description: '',
  cover: '',
  order: index + 1,
  visible: true,
  seoTitle: '',
  seoDescription: '',
});

export function CategoriesPage() {
  const { data, refresh } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Category | null>(null);
  const [picker, setPicker] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Category | null>(null);
  const [reassign, setReassign] = useState('none');
  const [busy, setBusy] = useState(false);

  const ordered = [...data.categories].sort((a, b) => (a.order || 0) - (b.order || 0));
  const topLevel = ordered.filter((item) => !item.parent);
  const childrenOf = (id: string) => ordered.filter((item) => item.parent === id);
  const countPosts = (slug: string) => data.posts.filter((post) => post.category === slug).length;
  const countScope = (category: Category) =>
    [category.slug, ...childrenOf(category.id).map((item) => item.slug)].reduce(
      (sum, slug) => sum + countPosts(slug),
      0
    );

  const freshCategories = async () => {
    const result = await api<{ categories: Category[]; sha: string }>('categories');
    return result;
  };

  const save = async () => {
    if (!editing) return;
    if (!editing.name.trim()) {
      toast('请填写分类名称', 'error');
      return;
    }
    if (!editing.parent && !editing.id && topLevel.length >= MAX_TOP) {
      toast(`最多只能有 ${MAX_TOP} 个大分类`, 'error');
      return;
    }
    setBusy(true);
    try {
      const fresh = await freshCategories();
      if (!editing.id) {
        await api('categories', { method: 'POST', body: { category: editing } });
      } else {
        await api(`categories/${editing.id}`, { method: 'PUT', body: { category: editing, sha: fresh.sha } });
      }
      setEditing(null);
      await refresh();
      toast('分类已保存并同步到 GitHub', 'success');
    } catch (error: any) {
      toast(error.message || '保存失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const move = async (category: Category, direction: -1 | 1) => {
    const siblings = category.parent ? childrenOf(category.parent) : topLevel;
    const index = siblings.findIndex((item) => item.id === category.id);
    const target = siblings[index + direction];
    if (!target) return;
    setBusy(true);
    try {
      for (const [item, order] of [
        [category, target.order],
        [target, category.order],
      ] as [Category, number][]) {
        const fresh = await freshCategories();
        await api(`categories/${item.id}`, {
          method: 'PUT',
          body: { category: { ...item, order }, sha: fresh.sha },
        });
      }
      await refresh();
    } catch (error: any) {
      toast(error.message || '排序失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleVisible = async (category: Category) => {
    setBusy(true);
    try {
      const fresh = await freshCategories();
      await api(`categories/${category.id}`, {
        method: 'PUT',
        body: { category: { ...category, visible: !category.visible }, sha: fresh.sha },
      });
      await refresh();
    } catch (error: any) {
      toast(error.message || '操作失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const startDelete = (category: Category) => {
    const children = childrenOf(category.id);
    if (children.length > 0) {
      toast(`「${category.name}」下还有 ${children.length} 个子分类，请先删除或移动子分类`, 'error');
      return;
    }
    const count = countPosts(category.slug);
    if (count > 0) {
      setReassign('none');
      setDeleteTarget(category);
      return;
    }
    confirm({
      title: '删除分类',
      message: `确定删除分类「${category.name}」吗？`,
      confirmText: '删除',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      await doDelete(category, null);
    });
  };

  const doDelete = async (category: Category, reassignSlug: string | null) => {
    setBusy(true);
    try {
      const query = reassignSlug ? `?reassign=${encodeURIComponent(reassignSlug)}` : '';
      await api(`categories/${category.id}${query}`, { method: 'DELETE' });
      setDeleteTarget(null);
      await refresh();
      toast('分类已删除', 'success');
    } catch (error: any) {
      toast(error.message || '删除失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const parentOptions = topLevel.filter((item) => !editing || item.id !== editing.id);

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>
            分类管理（大分类 {topLevel.length}/{MAX_TOP}）
          </h2>
          <button
            className="btn btn-primary"
            disabled={busy || topLevel.length >= MAX_TOP}
            onClick={() => setEditing(emptyCategory(data.categories.length, null))}
          >
            ＋ 新增大分类
          </button>
        </div>
        <div className="card-body" style={{ padding: 0 }}>
          <div className="only-mobile cat-mobile">
            {topLevel.map((category) => {
              const children = childrenOf(category.id);
              return (
                <div className="mobile-item" key={category.id}>
                  <div className="top">
                    <span className="mobile-icon">{category.icon}</span>
                    <div className="title">
                      {category.name}
                      <div className="muted">/category/{category.slug}</div>
                    </div>
                    <span className={`badge ${category.visible ? 'green' : 'gray'}`}>
                      {category.visible ? '显示' : '隐藏'}
                    </span>
                  </div>
                  <div className="meta">
                    <span className="muted">
                      大分类 · {children.length}/{MAX_CHILD} 个子分类
                    </span>
                    <span className="muted">文章 {countScope(category)}</span>
                  </div>
                  {category.description && <div className="mobile-desc">{category.description}</div>}
                  <div className="actions">
                    <button className="btn btn-sm" onClick={() => setEditing({ ...category })}>
                      编辑
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={busy || children.length >= MAX_CHILD}
                      onClick={() => setEditing(emptyCategory(children.length, category.id))}
                    >
                      ＋ 子分类
                    </button>
                    <button className="btn btn-sm" disabled={busy} onClick={() => toggleVisible(category)}>
                      {category.visible ? '隐藏' : '显示'}
                    </button>
                    <button className="btn btn-sm" disabled={busy} onClick={() => move(category, -1)}>
                      ↑
                    </button>
                    <button className="btn btn-sm" disabled={busy} onClick={() => move(category, 1)}>
                      ↓
                    </button>
                    <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => startDelete(category)}>
                      删除
                    </button>
                  </div>
                  {children.length > 0 && (
                    <div className="mobile-children">
                      {children.map((child) => (
                        <div className="mobile-child" key={child.id}>
                          <div className="top">
                            <span className="mobile-icon">{child.icon}</span>
                            <div className="title">
                              {child.name}
                              <div className="muted">/category/{child.slug}</div>
                            </div>
                            <span className={`badge ${child.visible ? 'green' : 'gray'}`}>
                              {child.visible ? '显示' : '隐藏'}
                            </span>
                          </div>
                          <div className="meta">
                            <span className="muted">子分类</span>
                            <span className="muted">文章 {countPosts(child.slug)}</span>
                          </div>
                          <div className="actions">
                            <button className="btn btn-sm" onClick={() => setEditing({ ...child })}>
                              编辑
                            </button>
                            <button className="btn btn-sm" disabled={busy} onClick={() => toggleVisible(child)}>
                              {child.visible ? '隐藏' : '显示'}
                            </button>
                            <button className="btn btn-sm" disabled={busy} onClick={() => move(child, -1)}>
                              ↑
                            </button>
                            <button className="btn btn-sm" disabled={busy} onClick={() => move(child, 1)}>
                              ↓
                            </button>
                            <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => startDelete(child)}>
                              删除
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {data.categories.length === 0 && <div className="empty">还没有分类，点击右上角新增。</div>}
          </div>

          <div className="only-desktop table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>图标</th>
                  <th>名称</th>
                  <th>URL</th>
                  <th>文章数</th>
                  <th>显示</th>
                  <th>排序</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {topLevel.map((category) => {
                  const children = childrenOf(category.id);
                  return (
                    <Fragment key={category.id}>
                      <tr style={{ background: 'rgba(0,0,0,0.02)' }}>
                        <td style={{ fontSize: 20 }}>{category.icon}</td>
                        <td>
                          <strong>{category.name}</strong>
                          <div className="muted">
                            大分类 · {children.length}/{MAX_CHILD} 个子分类
                          </div>
                          {category.description && <div className="muted">{category.description}</div>}
                        </td>
                        <td className="muted">/category/{category.slug}</td>
                        <td>{countScope(category)}</td>
                        <td>
                          <span className={`badge ${category.visible ? 'green' : 'gray'}`}>
                            {category.visible ? '显示' : '隐藏'}
                          </span>
                        </td>
                        <td>
                          <div className="row" style={{ gap: 4 }}>
                            <button className="btn btn-sm" disabled={busy} onClick={() => move(category, -1)}>
                              ↑
                            </button>
                            <button className="btn btn-sm" disabled={busy} onClick={() => move(category, 1)}>
                              ↓
                            </button>
                          </div>
                        </td>
                        <td>
                          <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                            <button className="btn btn-sm" onClick={() => setEditing({ ...category })}>
                              编辑
                            </button>
                            <button
                              className="btn btn-sm"
                              disabled={busy || children.length >= MAX_CHILD}
                              onClick={() => setEditing(emptyCategory(children.length, category.id))}
                            >
                              ＋ 子分类
                            </button>
                            <button className="btn btn-sm" disabled={busy} onClick={() => toggleVisible(category)}>
                              {category.visible ? '隐藏' : '显示'}
                            </button>
                            <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => startDelete(category)}>
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                      {children.map((child) => (
                        <tr key={child.id}>
                          <td style={{ fontSize: 18, paddingLeft: 24 }}>{child.icon}</td>
                          <td>
                            <span className="muted">└ </span>
                            <strong>{child.name}</strong>
                            {child.description && <div className="muted">{child.description}</div>}
                          </td>
                          <td className="muted">/category/{child.slug}</td>
                          <td>{countPosts(child.slug)}</td>
                          <td>
                            <span className={`badge ${child.visible ? 'green' : 'gray'}`}>
                              {child.visible ? '显示' : '隐藏'}
                            </span>
                          </td>
                          <td>
                            <div className="row" style={{ gap: 4 }}>
                              <button className="btn btn-sm" disabled={busy} onClick={() => move(child, -1)}>
                                ↑
                              </button>
                              <button className="btn btn-sm" disabled={busy} onClick={() => move(child, 1)}>
                                ↓
                              </button>
                            </div>
                          </td>
                          <td>
                            <div className="row" style={{ gap: 4 }}>
                              <button className="btn btn-sm" onClick={() => setEditing({ ...child })}>
                                编辑
                              </button>
                              <button className="btn btn-sm" disabled={busy} onClick={() => toggleVisible(child)}>
                                {child.visible ? '隐藏' : '显示'}
                              </button>
                              <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => startDelete(child)}>
                                删除
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {data.categories.length === 0 && <div className="empty">还没有分类，点击右上角新增。</div>}
          </div>
          <p className="muted" style={{ padding: '8px 12px' }}>
            最多 8 个大分类，每个大分类最多 8 个子分类；「最新」入口由系统自动生成，不需要在这里创建。
            删除分类前会检查关联文章，有文章时必须先选择迁移目标。
          </p>
        </div>
      </div>

      {editing && (
        <Modal
          title={editing.id ? '编辑分类' : editing.parent ? '新增子分类' : '新增大分类'}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button className="btn" onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="btn btn-primary" onClick={save} disabled={busy}>
                {busy ? '保存中…' : '保存'}
              </button>
            </>
          }
        >
          <div className="stack">
            <div className="grid-2">
              <Field label="分类名称 *">
                <input
                  className="input"
                  value={editing.name}
                  onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                />
              </Field>
              <Field label="图标（emoji）">
                <input
                  className="input"
                  value={editing.icon}
                  onChange={(event) => setEditing({ ...editing, icon: event.target.value })}
                />
              </Field>
            </div>
            <Field label="上级分类" hint="留空为大分类；子分类只能挂在大分类下（最多两级）">
              <select
                className="select"
                value={editing.parent || ''}
                onChange={(event) => setEditing({ ...editing, parent: event.target.value || null })}
              >
                <option value="">（无，作为大分类）</option>
                {parentOptions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="分类 URL" hint="留空会根据名称自动生成；修改会影响分类页地址，文章 URL 不受影响">
              <input
                className="input"
                value={editing.slug}
                onChange={(event) => setEditing({ ...editing, slug: event.target.value })}
              />
            </Field>
            <Field label="分类介绍">
              <textarea
                className="textarea"
                value={editing.description}
                onChange={(event) => setEditing({ ...editing, description: event.target.value })}
              />
            </Field>
            <Field label="分类封面">
              <div className="row">
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={editing.cover}
                  onChange={(event) => setEditing({ ...editing, cover: event.target.value })}
                />
                <button className="btn" onClick={() => setPicker(true)}>
                  选择
                </button>
              </div>
            </Field>
            <div className="row">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={editing.visible}
                  onChange={(event) => setEditing({ ...editing, visible: event.target.checked })}
                />
                在前台显示
              </label>
            </div>
            <div className="grid-2">
              <Field label="SEO 标题">
                <input
                  className="input"
                  value={editing.seoTitle || ''}
                  onChange={(event) => setEditing({ ...editing, seoTitle: event.target.value })}
                />
              </Field>
              <Field label="SEO 描述">
                <input
                  className="input"
                  value={editing.seoDescription || ''}
                  onChange={(event) => setEditing({ ...editing, seoDescription: event.target.value })}
                />
              </Field>
            </div>
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title="删除分类"
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <button className="btn" onClick={() => setDeleteTarget(null)}>
                取消
              </button>
              <button className="btn btn-danger" disabled={busy} onClick={() => doDelete(deleteTarget, reassign)}>
                确认删除
              </button>
            </>
          }
        >
          <div className="stack">
            <div className="alert">
              分类「{deleteTarget.name}」下还有 {countPosts(deleteTarget.slug)} 篇文章，删除后这些文章会需要重新归类。
              如需保留文章，请选择迁移目标分类。
            </div>
            <Field label="把这些文章转移到">
              <select className="select" value={reassign} onChange={(event) => setReassign(event.target.value)}>
                <option value="none">保持为空（未分类）</option>
                {data.categories
                  .filter((item) => item.id !== deleteTarget.id)
                  .map((item) => (
                    <option key={item.id} value={item.slug}>
                      {item.name}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
        </Modal>
      )}

      <MediaPicker
        open={picker}
        onClose={() => setPicker(false)}
        onPick={(urls) => {
          const url = urls[0];
          if (url && editing) setEditing({ ...editing, cover: url });
        }}
      />
    </div>
  );
}
