import { useState } from 'react';
import { api, formatDate } from '../api';
import { useData } from '../context';
import type { Announcement } from '../types';
import { Field, Modal, useConfirm, useToast } from '../components/ui';

const TYPE_LABELS: Record<Announcement['type'], string> = {
  notice: '网站通知',
  update: '功能更新',
  maintenance: '维护通知',
};

const emptyAnnouncement = (): Announcement => ({
  id: '',
  title: '',
  summary: '',
  body: '',
  date: new Date().toISOString().slice(0, 10),
  type: 'notice',
  status: 'draft',
  order: Date.now(),
});

export function AnnouncementsPage() {
  const { data, refresh } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Announcement | null>(null);
  const [preview, setPreview] = useState<Announcement | null>(null);
  const [busy, setBusy] = useState(false);

  // 与前台、接口保持一致：发布日期倒序，同一天按 order 倒序（order 随新建递增）
  const list = [...data.announcements].sort((a, b) => {
    const dateDiff = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateDiff !== 0) return dateDiff;
    return (b.order || 0) - (a.order || 0);
  });

  const save = async () => {
    if (!editing) return;
    if (!editing.title.trim()) {
      toast('请填写公告标题', 'error');
      return;
    }
    setBusy(true);
    try {
      if (!editing.id) {
        await api('announcements', { method: 'POST', body: { announcement: editing } });
      } else {
        await api(`announcements/${encodeURIComponent(editing.id)}`, {
          method: 'PUT',
          body: { announcement: editing, sha: data.announcementsSha },
        });
      }
      setEditing(null);
      await refresh();
      toast('公告已保存', 'success');
    } catch (error: any) {
      toast(error.message || '保存失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (item: Announcement) => {
    setBusy(true);
    try {
      await api(`announcements/${encodeURIComponent(item.id)}`, {
        method: 'PUT',
        body: {
          announcement: { ...item, status: item.status === 'published' ? 'draft' : 'published' },
          sha: data.announcementsSha,
        },
      });
      await refresh();
      toast(item.status === 'published' ? '已转为草稿' : '公告已发布', 'success');
    } catch (error: any) {
      toast(error.message || '操作失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: Announcement) => {
    const ok = await confirm({
      title: '删除公告',
      message: `确定删除公告《${item.title}》吗？删除后不可恢复。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api(`announcements/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      await refresh();
      toast('公告已删除', 'success');
    } catch (error: any) {
      toast(error.message || '删除失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const move = async (item: Announcement, direction: -1 | 1) => {
    const index = list.findIndex((entry) => entry.id === item.id);
    const target = list[index + direction];
    if (!target) return;
    setBusy(true);
    try {
      for (const [entry, order] of [
        [item, target.order],
        [target, item.order],
      ] as [Announcement, number][]) {
        const fresh = await api<{ announcements: Announcement[]; sha: string }>('announcements');
        await api(`announcements/${encodeURIComponent(entry.id)}`, {
          method: 'PUT',
          body: { announcement: { ...entry, order }, sha: fresh.sha },
        });
      }
      await refresh();
    } catch (error: any) {
      toast(error.message || '排序失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>公告管理（{list.length}）</h2>
          <button className="btn btn-primary" disabled={busy} onClick={() => setEditing(emptyAnnouncement())}>
            ＋ 新建公告
          </button>
        </div>
        <div className="card-body" style={{ padding: 0 }}>
          <div className="only-mobile">
            {list.map((item) => (
              <div className="mobile-item" key={item.id}>
                <div className="top">
                  <div className="title">
                    {item.title}
                    <div className="muted">/{item.id}</div>
                  </div>
                  <span className={`badge ${item.status === 'published' ? 'green' : 'gray'}`}>
                    {item.status === 'published' ? '已发布' : '草稿'}
                  </span>
                </div>
                <div className="meta">
                  <span className="badge gray">{TYPE_LABELS[item.type]}</span>
                  <span className="muted">{formatDate(item.date)}</span>
                </div>
                {item.summary && <div className="mobile-desc">{item.summary}</div>}
                <div className="actions">
                  <button className="btn btn-sm" onClick={() => setEditing({ ...item })}>
                    编辑
                  </button>
                  <button className="btn btn-sm" onClick={() => setPreview(item)}>
                    预览
                  </button>
                  <button className="btn btn-sm" disabled={busy} onClick={() => toggleStatus(item)}>
                    {item.status === 'published' ? '转草稿' : '发布'}
                  </button>
                  <button className="btn btn-sm" disabled={busy} onClick={() => move(item, -1)}>
                    ↑
                  </button>
                  <button className="btn btn-sm" disabled={busy} onClick={() => move(item, 1)}>
                    ↓
                  </button>
                  <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(item)}>
                    删除
                  </button>
                </div>
              </div>
            ))}
            {list.length === 0 && (
              <div className="empty">
                <div className="icon">📣</div>
                <p>还没有公告。公告只在「我的」页面展示，不会出现在首页。</p>
              </div>
            )}
          </div>

          <div className="only-desktop table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>标题</th>
                  <th>类型</th>
                  <th>日期</th>
                  <th>状态</th>
                  <th>排序</th>
                  <th style={{ width: 240 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.title}</strong>
                      {item.summary && <div className="muted">{item.summary}</div>}
                      <div className="muted">/{item.id}</div>
                    </td>
                    <td>
                      <span className="badge gray">{TYPE_LABELS[item.type]}</span>
                    </td>
                    <td className="muted">{formatDate(item.date)}</td>
                    <td>
                      <span className={`badge ${item.status === 'published' ? 'green' : 'gray'}`}>
                        {item.status === 'published' ? '已发布' : '草稿'}
                      </span>
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4 }}>
                        <button className="btn btn-sm" disabled={busy} onClick={() => move(item, -1)}>
                          ↑
                        </button>
                        <button className="btn btn-sm" disabled={busy} onClick={() => move(item, 1)}>
                          ↓
                        </button>
                      </div>
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                        <button className="btn btn-sm" onClick={() => setEditing({ ...item })}>
                          编辑
                        </button>
                        <button className="btn btn-sm" onClick={() => setPreview(item)}>
                          预览
                        </button>
                        <button className="btn btn-sm" disabled={busy} onClick={() => toggleStatus(item)}>
                          {item.status === 'published' ? '转草稿' : '发布'}
                        </button>
                        <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(item)}>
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
                <div className="icon">📣</div>
                <p>还没有公告。公告只在「我的」页面展示，不会出现在首页。</p>
              </div>
            )}
          </div>
          <p className="muted" style={{ padding: '8px 12px' }}>
            公告使用独立数据文件，不计入文章总数、分类文章、热门资源和下载统计。
          </p>
        </div>
      </div>

      {editing && (
        <Modal
          title={editing.id ? '编辑公告' : '新建公告'}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button className="btn" onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="btn btn-primary" onClick={save} disabled={busy}>
                {busy ? '保存中…' : '保存公告'}
              </button>
            </>
          }
        >
          <div className="stack">
            <Field label="公告标题 *">
              <input
                className="input"
                value={editing.title}
                placeholder="例如：站点已完成本轮升级"
                onChange={(event) => setEditing({ ...editing, title: event.target.value })}
              />
            </Field>
            <div className="grid-2">
              <Field label="公告类型">
                <select
                  className="select"
                  value={editing.type}
                  onChange={(event) => setEditing({ ...editing, type: event.target.value as Announcement['type'] })}
                >
                  {Object.entries(TYPE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="公告日期">
                <input
                  className="input"
                  type="date"
                  value={editing.date}
                  onChange={(event) => setEditing({ ...editing, date: event.target.value })}
                />
              </Field>
            </div>
            <Field label="简述" hint="显示在公告列表，建议一两句话">
              <textarea
                className="textarea"
                value={editing.summary}
                onChange={(event) => setEditing({ ...editing, summary: event.target.value })}
              />
            </Field>
            <Field label="正文" hint="支持换行，简单 Markdown 也可正常显示">
              <textarea
                className="textarea"
                style={{ minHeight: 200 }}
                value={editing.body}
                onChange={(event) => setEditing({ ...editing, body: event.target.value })}
              />
            </Field>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={editing.status === 'published'}
                onChange={(event) =>
                  setEditing({ ...editing, status: event.target.checked ? 'published' : 'draft' })
                }
              />
              立即发布（取消则保存为草稿，前台不可见）
            </label>
          </div>
        </Modal>
      )}

      {preview && (
        <Modal
          title="公告预览"
          onClose={() => setPreview(null)}
          footer={
            <button className="btn" onClick={() => setPreview(null)}>
              关闭
            </button>
          }
        >
          <div className="stack">
            <div className="row" style={{ gap: 8 }}>
              <span className="badge gray">{TYPE_LABELS[preview.type]}</span>
              <span className="muted">{preview.date}</span>
              <span className={`badge ${preview.status === 'published' ? 'green' : 'gray'}`}>
                {preview.status === 'published' ? '已发布' : '草稿'}
              </span>
            </div>
            <h2 style={{ margin: 0 }}>{preview.title || '未命名公告'}</h2>
            {preview.summary && <p className="muted">{preview.summary}</p>}
            <div
              style={{
                whiteSpace: 'pre-wrap',
                lineHeight: 1.8,
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '14px 16px',
              }}
            >
              {preview.body || '（没有正文内容）'}
            </div>
            {preview.status === 'published' && (
              <a className="btn" href={`/announcements/${encodeURIComponent(preview.id)}`} target="_blank" rel="noreferrer">
                在前台查看 ↗
              </a>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
