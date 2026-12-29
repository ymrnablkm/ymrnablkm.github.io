import { useEffect, useMemo, useRef, useState } from 'react';
import { api, formatDate } from '../api';
import { useData } from '../context';
import type { Post, Resource } from '../types';
import { MediaPicker } from '../components/MediaPicker';
import { RichEditor, markdownToHtml } from '../components/RichEditor';
import { navigate, useConfirm, useToast } from '../components/ui';
import { uploadImageWithRetry } from '../lib/upload';

const STATUS_LABELS: Record<Post['status'], string> = {
  normal: '正常',
  paused: '暂停下载',
  invalid: '链接失效',
  expired: '已过期',
};

// 定时发布时间按北京时间（UTC+8）解释
function beijingTime(value: string) {
  if (!value) return NaN;
  const base = value.length === 16 ? `${value}:00` : value;
  return new Date(`${base}+08:00`).getTime();
}

function emptyResource(index: number): Resource {
  return {
    name: `下载渠道 ${index + 1}`,
    channel: '',
    updated: '',
    summary: '',
    url: '',
    code: '',
    password: '',
    instructions: '',
    buttonText: '',
    visible: true,
  };
}

function emptyPost(): Post {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    slug: '',
    title: '',
    subtitle: '',
    description: '',
    cover: '',
    category: '',
    tags: [],
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`,
    body: '',
    seoTitle: '',
    seoDescription: '',
    keywords: [],
    featured: false,
    pinned: false,
    pinnedHome: false,
    pinnedCategory: false,
    hotPinned: false,
    status: 'normal',
    statusNote: '',
    showStatusNotice: true,
    scheduledAt: '',
    draft: true,
    offline: false,
    resources: [],
  };
}

/* ---------------- 待上传图片（本地预览 → 保存时统一上传） ---------------- */
type PendingImage = {
  id: string;
  file: File;
  /** blob: 临时预览地址，只存在于当前页面内存中 */
  preview: string;
  status: 'waiting' | 'uploading' | 'done' | 'error';
  url: string;
  error: string;
};

const PENDING_LABELS: Record<PendingImage['status'], string> = {
  waiting: '等待上传',
  uploading: '上传中…',
  done: '已上传',
  error: '上传失败',
};

const BLOB_REF = /blob:[^\s"'()<>]+/g;

function collectBlobRefs(draft: Post): string[] {
  const found = new Set<string>();
  const scan = (text: string) => {
    (text.match(BLOB_REF) || []).forEach((ref) => found.add(ref));
  };
  scan(draft.cover || '');
  scan(draft.body || '');
  return Array.from(found);
}

function isUsedByPost(draft: Post, preview: string) {
  return draft.cover === preview || (draft.body || '').includes(preview);
}

/** 把临时地址替换为正式地址（就地修改传入的草稿副本） */
function applyUploadedUrl(draft: Post, preview: string, url: string) {
  if (draft.cover === preview) draft.cover = url;
  if (draft.body && draft.body.includes(preview)) draft.body = draft.body.split(preview).join(url);
}

/** 从正文里彻底移除某张图片的引用（Markdown 与内联 HTML 两种写法） */
function stripImageRef(text: string, src: string) {
  const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text
    .replace(new RegExp(`!\\[[^\\]]*\\]\\(\\s*${escaped}[^)]*\\)`, 'g'), '')
    .replace(new RegExp(`<img[^>]*src=["']${escaped}["'][^>]*>`, 'gi'), '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function PostEdit({ slug }: { slug: string }) {
  const { data } = useData();
  const isNew = slug === 'new';
  const listUrl = '/posts';
  const original = isNew ? null : data.posts.find((item) => item.slug === slug) || null;

  if (!isNew && !original) {
    return (
      <div className="card">
        <div className="empty">
          <div className="icon">😵</div>
          <p>找不到这篇文章，可能已被删除。</p>
          <button className="btn btn-primary" onClick={() => navigate(listUrl)}>
            返回列表
          </button>
        </div>
      </div>
    );
  }

  return <PostEditor key={slug} slug={slug} original={original} />;
}

function PostEditor({ slug, original }: { slug: string; original: Post | null }) {
  const { data, refresh } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const isNew = slug === 'new';
  const listUrl = '/posts';

  const [post, setPost] = useState<Post>(() => (original ? { ...original } : emptyPost()));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [tagInput, setTagInput] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [seoOpen, setSeoOpen] = useState(false);
  const [resourceOpen, setResourceOpen] = useState(false);
  const [autoSavedAt, setAutoSavedAt] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState('');
  const [backup, setBackup] = useState<Post | null>(null);
  const [pending, setPending] = useState<PendingImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ done: 0, total: 0 });
  /** 真实阶段提示：上传第几张 / 正在发布，用于手机端清晰展示进度 */
  const [queueNote, setQueueNote] = useState('');
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'publishing'>('idle');
  const pendingRef = useRef<PendingImage[]>([]);
  pendingRef.current = pending;
  // 提交锁：state 更新是异步的，同一帧内连点两次也必须被挡住
  const inFlightRef = useRef(false);
  const postRef = useRef<Post>(post);
  postRef.current = post;
  const coverFileRef = useRef<HTMLInputElement | null>(null);
  const scheduledFuture = Boolean(post.scheduledAt) && beijingTime(post.scheduledAt) > Date.now();
  const initialSnapshot = useRef(JSON.stringify(original || emptyPost()));
  const dirty = JSON.stringify(post) !== initialSnapshot.current;
  const backupKey = `cms-post-${isNew ? 'new' : slug}`;

  useEffect(() => {
    try {
      const raw = localStorage.getItem(backupKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && JSON.stringify(saved) !== initialSnapshot.current) setBackup(saved);
    } catch {
      /* 忽略损坏的本地备份 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(backupKey, JSON.stringify(post));
        setAutoSavedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
      } catch {
        /* 本地存储已满时忽略 */
      }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [post, backupKey]);

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const update = <K extends keyof Post>(key: K, value: Post[K]) => setPost((prev) => ({ ...prev, [key]: value }));

  const updateResource = (index: number, key: keyof Resource, value: any) => {
    setPost((prev) => {
      const resources = prev.resources.map((item, i) => (i === index ? { ...item, [key]: value } : item));
      return { ...prev, resources };
    });
  };

  /* ---------- 待上传图片 ---------- */
  // 页面关闭时释放本地预览，避免内存泄漏
  useEffect(
    () => () => {
      pendingRef.current.forEach((item) => URL.revokeObjectURL(item.preview));
    },
    []
  );

  const addLocalImages = (files: File[]) => {
    const created: PendingImage[] = files.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      preview: URL.createObjectURL(file),
      status: 'waiting',
      url: '',
      error: '',
    }));
    setPending((prev) => [...prev, ...created]);
    return created.map((item) => item.preview);
  };

  const patchPending = (id: string, changes: Partial<PendingImage>) =>
    setPending((prev) => prev.map((item) => (item.id === id ? { ...item, ...changes } : item)));

  // 上传单张：成功后立即把正文/封面里的临时地址替换为正式地址
  const uploadOne = async (item: PendingImage, draft: Post) => {
    patchPending(item.id, { status: 'uploading', error: '' });
    try {
      const result = await uploadImageWithRetry(item.file, {
        onAttempt: (attempt) => {
          if (attempt > 1) setQueueNote(`「${item.file.name}」上传失败，正在进行第 ${attempt} 次尝试…`);
        },
      });
      patchPending(item.id, { status: 'done', url: result.url, error: '' });
      applyUploadedUrl(draft, item.preview, result.url);
      setPost((prev) => {
        const next = { ...prev };
        applyUploadedUrl(next, item.preview, result.url);
        return next;
      });
      return { ok: true, message: '' } as const;
    } catch (err: any) {
      const message = err?.message || '上传失败';
      patchPending(item.id, { status: 'error', error: message });
      return { ok: false, message } as const;
    }
  };

  // 顺序上传：一次只发一个请求，避免并发触发 GitHub 单文件提交冲突；
  // 进度按真实张数推进，失败只记录该张，其余图片继续上传
  const uploadQueue = async (draft: Post, items: PendingImage[]) => {
    const failures: { name: string; message: string }[] = [];
    if (items.length === 0) return failures;
    setUploading(true);
    setUploadProgress({ done: 0, total: items.length });
    try {
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        setQueueNote(`正在上传 ${index + 1}/${items.length} 张图片：${item.file.name}`);
        const result = await uploadOne(item, draft);
        if (!result.ok) failures.push({ name: item.file.name, message: result.message });
        setUploadProgress({ done: index + 1, total: items.length });
      }
    } finally {
      setUploading(false);
    }
    return failures;
  };

  const retryPending = async (id: string) => {
    const item = pendingRef.current.find((entry) => entry.id === id);
    if (!item || inFlightRef.current) return;
    inFlightRef.current = true;
    setPhase('uploading');
    try {
      const failures = await uploadQueue({ ...postRef.current }, [item]);
      if (failures.length === 0) toast('图片已上传并替换为正式地址', 'success');
      else toast(`这张图片仍然上传失败：${failures[0].message}`, 'error');
    } finally {
      setPhase('idle');
      setQueueNote('');
      inFlightRef.current = false;
    }
  };

  const removePending = (id: string) => {
    const item = pending.find((entry) => entry.id === id);
    if (!item || uploading || inFlightRef.current) return;
    URL.revokeObjectURL(item.preview);
    setPending((prev) => prev.filter((entry) => entry.id !== id));
    setPost((prev) => ({
      ...prev,
      cover: prev.cover === item.preview ? '' : prev.cover,
      body: stripImageRef(prev.body || '', item.preview),
    }));
  };

  // 恢复本机草稿后，旧的 blob: 预览已失效，且没有对应文件可上传
  const staleBlobs = useMemo(() => {
    const previews = new Set(pending.map((item) => item.preview));
    return collectBlobRefs(post).filter((ref) => !previews.has(ref));
  }, [post, pending]);

  const removeStaleBlobs = () => {
    if (staleBlobs.length === 0) return;
    setPost((prev) => {
      let body = prev.body || '';
      let cover = prev.cover;
      staleBlobs.forEach((ref) => {
        body = stripImageRef(body, ref);
        if (cover === ref) cover = '';
      });
      return { ...prev, body, cover };
    });
    toast('已移除失效的临时图片，请重新插入这些图片', 'info');
  };

  const clearPending = () => {
    pendingRef.current.forEach((item) => URL.revokeObjectURL(item.preview));
    setPending([]);
  };

  const save = async (publish?: boolean) => {
    // 同步锁：防止连点、异步回调或自动重试造成重复提交
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const base = postRef.current;
      if (!base.title.trim()) {
        setError('请先填写文章标题。');
        toast('请先填写文章标题', 'error');
        return;
      }
      if (publish && base.body.trim().length < 10) {
        setError('正文内容太短，至少写一点内容再发布。');
        toast('正文内容太短，无法发布', 'error');
        return;
      }
      // 发布前检查：只做提醒，不改动用户填写的内容；封面缺失不再提醒，也不阻止发布
      if (publish) {
        const warnings: string[] = [];
        if (!base.category) warnings.push('还没有选择分类');
        else if (!data.categories.some((item) => item.slug === base.category || item.id === base.category)) {
          warnings.push('当前分类在分类管理中已不存在，请重新选择');
        }
        if (base.description.trim().length > 200) warnings.push('文章简介超过 200 字，列表和搜索摘要里可能被截断');
        if (base.description.includes('\n')) warnings.push('文章简介里有换行，前台列表会压成一行显示');
        const visibleResources = base.resources.filter((item) => item.visible);
        const downloadCount = visibleResources.filter((item) => item.url.trim()).length;
        if (downloadCount === 0) warnings.push('资源下载信息中还没有可用的下载地址');
        visibleResources.forEach((item, index) => {
          const url = item.url.trim();
          if (url && !/^https?:\/\//i.test(url)) warnings.push(`第 ${index + 1} 个下载地址不是完整的 http(s) 链接：${url}`);
          if (/网盘|盘/.test(item.channel) && !item.code.trim() && !item.password.trim()) {
            warnings.push(`第 ${index + 1} 个网盘资源还没有填写提取码或解压密码`);
          }
        });
        if (warnings.length > 0) {
          const ok = await confirm({
            title: '发布前检查',
            message: `以下内容还没有完善：\n\n- ${warnings.join('\n- ')}\n\n只做提醒，不会修改你填写的内容。仍然要现在发布吗？`,
            confirmText: '仍然发布',
          });
          if (!ok) return;
        }
      }

      const nextPost = { ...base, draft: publish === undefined ? base.draft : !publish };
      // 手动发布时清除定时时间，避免定时任务重复处理
      if (publish) {
        nextPost.scheduledAt = '';
        nextPost.offline = false;
      }

      // 统一上传本次插入的本地图片；只有全部成功才会继续提交文章
      const currentPending = pendingRef.current;
      const usedPending = currentPending.filter((item) => item.status !== 'done' && isUsedByPost(nextPost, item.preview));
      const unusedPending = currentPending.filter((item) => item.status !== 'done' && !isUsedByPost(nextPost, item.preview));
      if (unusedPending.length > 0) {
        unusedPending.forEach((item) => URL.revokeObjectURL(item.preview));
        setPending((prev) => prev.filter((item) => !unusedPending.some((drop) => drop.id === item.id)));
      }
      if (usedPending.length > 0) {
        setPhase('uploading');
        setError('');
        const failures = await uploadQueue(nextPost, usedPending);
        if (failures.length > 0) {
          const detail = failures.map((item) => `《${item.name}》：${item.message}`).join('；');
          setError(
            `有 ${failures.length} 张图片上传失败（${detail}）。标题、正文、下载信息与其余已上传图片都已保留；再次点击「保存并发布」只会重试失败的图片。`
          );
          toast('图片仍然上传失败，文章暂未提交', 'error');
          return;
        }
      }
      const blobRefs = collectBlobRefs(nextPost);
      if (blobRefs.length > 0) {
        setError(`还有 ${blobRefs.length} 处临时图片地址（blob:）没有上传完成，已阻止提交。请补齐图片或移除后再试。`);
        toast('存在临时图片地址，已阻止保存', 'error');
        return;
      }

      setPhase('publishing');
      setQueueNote('图片上传完成，正在发布文章…');
      setSaving(true);
      setError('');
      if (isNew) {
        const result = await api<{ slug: string }>('posts', {
          method: 'POST',
          body: { post: nextPost, slug: nextPost.slug || nextPost.title },
        });
        localStorage.removeItem(backupKey);
        setLastSyncedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        clearPending();
        toast('文章发布成功', 'success');
        await refresh();
        navigate(`${listUrl}/${result.slug}`);
      } else {
        const result = await api<{ slug: string; sha: string }>(`posts/${slug}`, {
          method: 'PUT',
          body: { post: nextPost, sha: postRef.current.sha, newSlug: nextPost.slug || slug },
        });
        localStorage.removeItem(backupKey);
        setLastSyncedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        clearPending();
        toast('已保存并同步到 GitHub', 'success');
        await refresh();
        if (result.slug !== slug) navigate(`${listUrl}/${result.slug}`);
        else {
          const saved = { ...nextPost, sha: result.sha };
          initialSnapshot.current = JSON.stringify(saved);
          setPost(saved);
        }
      }
    } catch (err: any) {
      setError(err.message || '保存失败');
      toast(err.message || '保存失败', 'error');
    } finally {
      setPhase('idle');
      setQueueNote('');
      setSaving(false);
      inFlightRef.current = false;
    }
  };

  // 保存为定时发布：本质是草稿 + 未来时间，到点由 GitHub Actions 自动发布
  const saveScheduled = async () => {
    const time = beijingTime(post.scheduledAt);
    if (!post.scheduledAt || Number.isNaN(time)) {
      toast('请先选择定时发布时间', 'error');
      return;
    }
    if (time <= Date.now()) {
      toast('定时发布时间必须晚于当前时间（北京时间）', 'error');
      return;
    }
    await save(false);
  };

  const remove = async () => {
    if (isNew) {
      navigate(listUrl);
      return;
    }
    const ok = await confirm({
      title: '移入回收站',
      message: `确定把《${post.title}》移入回收站吗？可以在回收站中恢复。`,
      confirmText: '移入回收站',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`posts/${slug}`, { method: 'DELETE' });
      localStorage.removeItem(backupKey);
      toast('已移入回收站', 'success');
      await refresh();
      navigate(listUrl);
    } catch (err: any) {
      toast(err.message || '删除失败', 'error');
    }
  };

  const addTag = (value: string) => {
    const tag = value.trim();
    if (!tag || post.tags.includes(tag)) return;
    update('tags', [...post.tags, tag]);
    setTagInput('');
  };

  const coverUrl = post.cover;
  // 分类顺序必须与「分类管理」保存的 order 一致；只影响显示顺序，不改动分类本身
  const orderedCategories = [...data.categories].sort((a, b) => (a.order || 0) - (b.order || 0));
  // 公告已由「公告管理」独立维护：普通文章下拉不再出现公告分类（分类数据本身保留，不删不改）
  const announcementKeys = ['公告', 'announcements', 'announcement'];
  const categoryOptions = orderedCategories.filter(
    (item) =>
      !announcementKeys.includes(String(item.slug || '')) &&
      !announcementKeys.includes(String(item.id || '')) &&
      !announcementKeys.includes(String(item.name || ''))
  );
  const currentCategory = orderedCategories.find((item) => item.slug === post.category);
  const currentTop = currentCategory?.parent
    ? orderedCategories.find((item) => item.id === currentCategory.parent)
    : currentCategory;
  const subOptions = currentTop
    ? categoryOptions.filter((item) => item.parent === currentTop.id)
    : [];

  return (
    <div className="stack">
      {backup && (
        <div className="alert">
          <div className="row-between">
            <span>
              发现上次未保存的本地草稿（自动保存于本机）。
              {collectBlobRefs(backup).length > 0
                ? `其中 ${collectBlobRefs(backup).length} 处是当时还没上传的临时图片，恢复后需要重新选择。`
                : ''}
            </span>
            <div className="row">
              <button
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setPost(backup);
                  setBackup(null);
                  toast('已恢复本地草稿', 'success');
                }}
              >
                恢复草稿
              </button>
              <button
                className="btn btn-sm"
                onClick={() => {
                  localStorage.removeItem(backupKey);
                  setBackup(null);
                }}
              >
                忽略
              </button>
            </div>
          </div>
        </div>
      )}

      {error && <div className="alert error">{error}</div>}

      {(pending.length > 0 || staleBlobs.length > 0) && (
        <div className="card">
          <div className="card-head">
            <h2>待上传图片（{pending.filter((item) => item.status !== 'done').length}）</h2>
            {uploading && (
              <span className="badge orange">
                正在上传 {uploadProgress.done}/{uploadProgress.total} 张…
              </span>
            )}
            <span className="muted">
              {queueNote || '已插入正文或封面，保存/发布时自动上传并替换为正式地址'}
            </span>
          </div>
          <div className="card-body stack">
            {uploading && (
              <div className="pending-progress">
                <span
                  style={{
                    width: `${uploadProgress.total ? Math.round((uploadProgress.done / uploadProgress.total) * 100) : 0}%`,
                  }}
                />
              </div>
            )}
            {staleBlobs.length > 0 && (
              <div className="alert error">
                <div className="row-between">
                  <span>
                    有 {staleBlobs.length} 处临时图片已经失效（常见于恢复本机草稿）。请重新选择这些图片，或移除后继续编辑。
                  </span>
                  <button className="btn btn-sm" onClick={removeStaleBlobs}>
                    移除失效图片
                  </button>
                </div>
              </div>
            )}
            {pending.length > 0 && (
              <div className="media-grid">
                {pending.map((item) => (
                  <div className={`media-card pending-card is-${item.status}`} key={item.id}>
                    <div className="thumb">
                      <img src={item.preview} alt={item.file.name} />
                    </div>
                    <div className="meta">
                      <span className="name">{item.file.name}</span>
                      <span>{PENDING_LABELS[item.status]}</span>
                    </div>
                    {item.status === 'error' && <p className="pending-error">{item.error}</p>}
                    <div className="pending-actions">
                      {item.status === 'error' ? (
                        <button className="btn btn-sm" onClick={() => retryPending(item.id)} disabled={uploading}>
                          重试
                        </button>
                      ) : (
                        <span className="muted">
                          {item.status === 'done' ? '已替换为正式地址' : '保存时自动上传'}
                        </span>
                      )}
                      <button className="btn btn-sm btn-danger" onClick={() => removePending(item.id)} disabled={uploading}>
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2>{isNew ? '新建文章' : '编辑文章'}</h2>
          <span className={`badge ${post.offline ? 'gray' : post.draft ? (scheduledFuture ? 'orange' : 'gray') : 'green'}`}>
            {post.offline ? '已下架' : post.draft ? (scheduledFuture ? '定时发布' : '草稿') : '已发布'}
          </span>
          {uploading ? (
            <span className="badge orange">
              正在上传图片 {uploadProgress.done}/{uploadProgress.total}…
            </span>
          ) : saving ? (
            <span className="badge orange">正在保存到 GitHub…</span>
          ) : dirty ? (
            <>
              <span className="badge orange">有未保存修改</span>
              {autoSavedAt && (
                <span className="muted">
                  本机草稿已保存（仅本机，未同步 GitHub）：{autoSavedAt}
                  {pending.length > 0 ? `，含 ${pending.length} 张待上传图片` : ''}
                </span>
              )}
            </>
          ) : lastSyncedAt ? (
            <span className="badge green">已同步到 GitHub：{lastSyncedAt}</span>
          ) : null}
        </div>
        <div className="card-body">
          <div className="stack">
            <div className="field">
              <label>文章标题 *</label>
              <input
                className="input"
                value={post.title}
                placeholder="例如：2026 年最值得收藏的效率工具合集"
                onChange={(event) => update('title', event.target.value)}
              />
            </div>

            <div className="field">
              <label>文章简介</label>
              <textarea
                className="textarea"
                value={post.description}
                placeholder="一句话介绍这篇文章，会显示在列表和搜索引擎摘要中"
                onChange={(event) => update('description', event.target.value)}
              />
            </div>

            <div className="field">
              <label>封面图片</label>
              <div className="row">
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 180 }}
                  value={post.cover}
                  placeholder="图片地址，例如 /images/2026/11/cover.webp"
                  onChange={(event) => update('cover', event.target.value)}
                />
                <button className="btn" type="button" onClick={() => setPickerOpen(true)}>
                  选择图片
                </button>
                <button className="btn" type="button" onClick={() => coverFileRef.current?.click()} disabled={uploading}>
                  本地上传
                </button>
                <input
                  ref={coverFileRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) update('cover', addLocalImages([file])[0]);
                    event.target.value = '';
                  }}
                />
                {coverUrl && (
                  <button className="btn btn-danger" type="button" onClick={() => update('cover', '')}>
                    移除
                  </button>
                )}
              </div>
              <p className="muted" style={{ marginTop: 4 }}>
                本地上传的封面先显示预览，点保存或发布时自动压缩上传到 GitHub，并替换为正式地址。
              </p>
              {coverUrl && (
                <img
                  src={coverUrl}
                  alt="封面预览"
                  style={{ marginTop: 8, maxHeight: 180, borderRadius: 10, objectFit: 'cover' }}
                />
              )}
            </div>

            <div className="field">
              <label>分类（大分类 / 子分类）</label>
              <div className="grid-2">
                <select
                  className="select"
                  value={currentTop?.slug || ''}
                  onChange={(event) => update('category', event.target.value)}
                >
                  <option value="">未分类</option>
                  {categoryOptions
                    .filter((item) => !item.parent)
                    .map((item) => (
                      <option key={item.id} value={item.slug}>
                        {item.icon} {item.name}
                      </option>
                    ))}
                </select>
                <select
                  className="select"
                  value={currentCategory?.parent ? post.category : ''}
                  onChange={(event) => update('category', event.target.value || currentTop?.slug || '')}
                  disabled={subOptions.length === 0}
                >
                  <option value="">{subOptions.length ? '选择子分类（可选）' : '该大分类没有子分类'}</option>
                  {subOptions.map((item) => (
                    <option key={item.id} value={item.slug}>
                      {item.icon} {item.name}
                    </option>
                  ))}
                </select>
              </div>
              <p className="muted" style={{ marginTop: 4 }}>
                公告由「公告管理」独立发布，这里不再提供公告分类。
              </p>
            </div>

            <div className="field">
              <label>标签（输入后回车添加）</label>
              <div className="row" style={{ gap: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 120 }}
                  value={tagInput}
                  placeholder="例如：效率工具"
                  onChange={(event) => setTagInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ',') {
                      event.preventDefault();
                      addTag(tagInput);
                    }
                  }}
                />
                <button className="btn btn-sm" type="button" onClick={() => addTag(tagInput)}>
                  添加
                </button>
              </div>
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                {post.tags.map((tag) => (
                  <span className="tag-chip" key={tag}>
                    {tag}
                    <button type="button" onClick={() => update('tags', post.tags.filter((item) => item !== tag))}>
                      ✕
                    </button>
                  </span>
                ))}
                {data.tags
                  .filter((item) => !post.tags.includes(item.slug) && !post.tags.includes(item.name))
                  .slice(0, 8)
                  .map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="tag-chip"
                      style={{ cursor: 'pointer', border: 'none' }}
                      onClick={() => addTag(item.slug)}
                    >
                      ＋ {item.name}
                    </button>
                  ))}
              </div>
            </div>

            <label className="checkbox">
              <input type="checkbox" checked={post.draft} onChange={(event) => update('draft', event.target.checked)} />
              保存为草稿（不在前台显示）
            </label>

            <div style={{ border: '1px dashed var(--border)', borderRadius: 10, padding: '10px 12px' }}>
              <button
                type="button"
                className="row-between"
                style={{
                  width: '100%',
                  border: 'none',
                  background: 'none',
                  cursor: 'pointer',
                  padding: 0,
                  font: 'inherit',
                  color: 'inherit',
                  textAlign: 'left',
                }}
                onClick={() => setMoreOpen((value) => !value)}
              >
                <span style={{ fontWeight: 500 }}>更多可选设置（副标题、文章 URL、时间、置顶、推荐）</span>
                <span className="link-btn">{moreOpen ? '收起' : '展开'}</span>
              </button>
              {moreOpen && (
                <div className="stack" style={{ marginTop: 12 }}>
                  <div className="grid-2">
                    <div className="field">
                      <label>副标题</label>
                      <input className="input" value={post.subtitle} onChange={(event) => update('subtitle', event.target.value)} />
                    </div>
                    <div className="field">
                      <label>文章 URL（留空自动生成）</label>
                      <input
                        className="input"
                        value={post.slug}
                        placeholder="例如：best-tools-2026"
                        onChange={(event) => update('slug', event.target.value)}
                      />
                    </div>
                  </div>

                  <div className="grid-2">
                    <div className="field">
                      <label>发布时间</label>
                      <input
                        className="input"
                        type="datetime-local"
                        value={post.date.slice(0, 16)}
                        onChange={(event) => update('date', event.target.value)}
                      />
                    </div>
                  </div>

                  <>
                    <div className="row" style={{ gap: 18 }}>
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={post.pinnedHome}
                            onChange={(event) => update('pinnedHome', event.target.checked)}
                          />
                          首页置顶（只影响首页最新发布）
                        </label>
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={post.pinnedCategory}
                            onChange={(event) => update('pinnedCategory', event.target.checked)}
                          />
                          分类置顶（只影响所属分类列表）
                        </label>
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={post.hotPinned}
                            onChange={(event) => update('hotPinned', event.target.checked)}
                          />
                          热门栏置顶
                        </label>
                        <label className="checkbox">
                          <input type="checkbox" checked={post.featured} onChange={(event) => update('featured', event.target.checked)} />
                          推荐到首页
                        </label>
                      </div>
                      <p className="muted" style={{ marginTop: 6 }}>
                        首页置顶只影响首页「最新发布」区域；分类置顶只影响该文章所属分类列表。两者完全独立，可分别开启。
                      </p>
                      <p className="muted" style={{ marginTop: 4 }}>
                        热门栏置顶只影响首页「热门排行」，开启后固定排在榜单前列；未开启的文章按真实阅读数排序。
                      </p>
                  </>

                  <div className="grid-2">
                    <div className="field">
                      <label>资源状态</label>
                      <select
                        className="select"
                        value={post.status}
                        onChange={(event) => update('status', event.target.value as Post['status'])}
                      >
                        {Object.entries(STATUS_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>状态备注（仅后台可见）</label>
                      <input
                        className="input"
                        value={post.statusNote}
                        placeholder="例如：网盘维护中，预计下周恢复"
                        onChange={(event) => update('statusNote', event.target.value)}
                      />
                    </div>
                  </div>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={post.showStatusNotice}
                      onChange={(event) => update('showStatusNotice', event.target.checked)}
                    />
                    在前台显示状态提示（状态为「正常」时不显示）
                  </label>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={post.offline}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setPost((prev) => ({ ...prev, offline: checked, draft: checked ? false : prev.draft }));
                      }}
                    />
                    已下架（前台隐藏，保留内容、评论与统计数据）
                  </label>

                  <div className="field">
                    <label>定时发布时间（北京时间，留空表示不定时）</label>
                    <div className="row">
                      <input
                        className="input"
                        type="datetime-local"
                        value={post.scheduledAt.slice(0, 16)}
                        onChange={(event) => update('scheduledAt', event.target.value)}
                      />
                      {post.scheduledAt && (
                        <button className="btn btn-sm" type="button" onClick={() => update('scheduledAt', '')}>
                          清除定时
                        </button>
                      )}
                    </div>
                    <p className="muted" style={{ marginTop: 4 }}>
                      保存为「定时发布」后，到点由 GitHub Actions 自动发布（通常延迟不超过 15 分钟）。
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div>
        <h2 style={{ fontSize: 15, margin: '4px 0 10px' }}>正文内容</h2>
        <p className="muted" style={{ margin: '0 0 8px' }}>
          工具栏 📎 可直接插入本地图片：先显示预览，点保存或发布时统一上传，上传期间仍可继续写正文。
        </p>
        <RichEditor
          value={post.body}
          onChange={(value) => update('body', value)}
          onInsertLocalImages={async (files) => addLocalImages(files)}
        />
      </div>

      <div className="card">
        <div className="card-head">
          <h2>高级设置（SEO 标题 / 描述 / 关键词）</h2>
          <button className="link-btn" onClick={() => setSeoOpen((value) => !value)}>
            {seoOpen ? '收起' : '展开'}
          </button>
        </div>
        {seoOpen && (
          <div className="card-body stack">
            <div className="field">
              <label>SEO 标题</label>
              <input className="input" value={post.seoTitle} onChange={(event) => update('seoTitle', event.target.value)} />
            </div>
            <div className="field">
              <label>SEO 描述</label>
              <textarea
                className="textarea"
                value={post.seoDescription}
                onChange={(event) => update('seoDescription', event.target.value)}
              />
            </div>
            <div className="field">
              <label>关键词（逗号分隔）</label>
              <input
                className="input"
                value={post.keywords.join(',')}
                onChange={(event) =>
                  update(
                    'keywords',
                    event.target.value
                      .split(/[,，]/)
                      .map((item) => item.trim())
                      .filter(Boolean)
                  )
                }
              />
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>资源下载信息（{post.resources.length}）</h2>
          <div className="row">
            <button className="link-btn" onClick={() => setResourceOpen((value) => !value)}>
              {resourceOpen ? '收起' : '展开'}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => {
                setResourceOpen(true);
                update('resources', [...post.resources, emptyResource(post.resources.length)]);
              }}
            >
              ＋ 添加下载渠道
            </button>
          </div>
        </div>
        {resourceOpen && (
          <div className="card-body stack">
            {post.resources.length === 0 && <p className="muted">还没有下载渠道，点击右上角添加。可以添加多个网盘链接。</p>}
            {post.resources.map((resource, index) => (
              <div className="card" key={index} style={{ boxShadow: 'none' }}>
                <div className="card-head">
                  <h2>{resource.name || `下载渠道 ${index + 1}`}</h2>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={resource.visible}
                      onChange={(event) => updateResource(index, 'visible', event.target.checked)}
                    />
                    显示
                  </label>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() =>
                      update(
                        'resources',
                        post.resources.filter((_, i) => i !== index)
                      )
                    }
                  >
                    删除
                  </button>
                </div>
                <div className="card-body stack">
                  <div className="grid-3">
                    <div className="field">
                      <label>资源名称</label>
                      <input
                        className="input"
                        value={resource.name}
                        onChange={(event) => updateResource(index, 'name', event.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>下载渠道</label>
                      <input
                        className="input"
                        placeholder="例如：夸克网盘"
                        value={resource.channel}
                        onChange={(event) => updateResource(index, 'channel', event.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>按钮文字</label>
                      <input
                        className="input"
                        placeholder="例如：立即下载"
                        value={resource.buttonText}
                        onChange={(event) => updateResource(index, 'buttonText', event.target.value)}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label>下载地址 *</label>
                    <input
                      className="input"
                      placeholder="https://…"
                      value={resource.url}
                      onChange={(event) => updateResource(index, 'url', event.target.value)}
                    />
                  </div>
                  <div className="grid-3">
                    <div className="field">
                      <label>提取码</label>
                      <input className="input" value={resource.code} onChange={(event) => updateResource(index, 'code', event.target.value)} />
                    </div>
                    <div className="field">
                      <label>解压密码</label>
                      <input
                        className="input"
                        value={resource.password}
                        onChange={(event) => updateResource(index, 'password', event.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>更新时间</label>
                      <input className="input" value={resource.updated} onChange={(event) => updateResource(index, 'updated', event.target.value)} />
                    </div>
                  </div>
                  <div className="field">
                    <label>资源简介</label>
                    <input className="input" value={resource.summary} onChange={(event) => updateResource(index, 'summary', event.target.value)} />
                  </div>
                  <div className="field">
                    <label>使用说明</label>
                    <textarea
                      className="textarea"
                      value={resource.instructions}
                      onChange={(event) => updateResource(index, 'instructions', event.target.value)}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="sticky-actions" style={{ borderRadius: 12 }}>
          {phase !== 'idle' && (
            <p className="action-phase" role="status" aria-live="polite">
              {queueNote || (phase === 'publishing' ? '正在发布文章…' : '正在上传图片…')}
            </p>
          )}
          <button className="btn" onClick={() => navigate(listUrl)} disabled={phase !== 'idle'}>
            返回列表
          </button>
          <button className="btn" onClick={() => setPreviewOpen(true)} disabled={phase !== 'idle'}>
            预览
          </button>
          {!isNew && (
            <button className="btn btn-danger" onClick={remove} disabled={saving || uploading}>
              删除
            </button>
          )}
          <button className="btn" onClick={() => save()} disabled={saving || uploading}>
            {phase === 'uploading' ? '上传图片中…' : saving ? '保存中…' : '保存'}
          </button>
          {post.scheduledAt && (
            <button className="btn" onClick={saveScheduled} disabled={saving || uploading}>
              保存为定时发布
            </button>
          )}
          <button className="btn btn-primary" onClick={() => save(true)} disabled={saving || uploading}>
            {phase === 'uploading' ? '上传图片中…' : phase === 'publishing' || saving ? '发布中…' : '保存并发布'}
          </button>
        </div>
      </div>

      <MediaPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={(urls) => {
          if (urls[0]) update('cover', urls[0]);
        }}
      />

      {previewOpen && (
        <div className="modal-mask" onClick={(event) => event.target === event.currentTarget && setPreviewOpen(false)}>
          <div className="modal wide">
            <div className="modal-head">
              <span>文章预览（约 {formatDate(post.date)}）</span>
              <div className="row" style={{ gap: 4 }}>
                <button
                  className={`btn btn-sm ${previewDevice === 'desktop' ? 'btn-primary' : ''}`}
                  onClick={() => setPreviewDevice('desktop')}
                >
                  电脑端
                </button>
                <button
                  className={`btn btn-sm ${previewDevice === 'mobile' ? 'btn-primary' : ''}`}
                  onClick={() => setPreviewDevice('mobile')}
                >
                  手机端
                </button>
                <button className="btn btn-sm" onClick={() => setPreviewOpen(false)}>
                  关闭
                </button>
              </div>
            </div>
            <div className="modal-body" style={{ padding: 0, background: '#f2f4f8' }}>
              <div
                className="preview-body"
                style={{
                  maxWidth: previewDevice === 'mobile' ? 390 : 860,
                  margin: '0 auto',
                  background: '#fff',
                  minHeight: 300,
                  boxShadow: previewDevice === 'mobile' ? '0 0 0 1px var(--border)' : 'none',
                }}
              >
                <h1 style={{ marginTop: 0 }}>{post.title}</h1>
                {post.subtitle && <p className="muted">{post.subtitle}</p>}
                {post.cover && <img src={post.cover} alt={post.title} />}
                {post.description && <p style={{ fontStyle: 'italic' }}>{post.description}</p>}
                <div dangerouslySetInnerHTML={{ __html: markdownToHtml(post.body) }} />
                {post.resources.filter((item) => item.visible && item.url).length > 0 && (
                  <div>
                    <h2>下载地址</h2>
                    {post.resources
                      .filter((item) => item.visible && item.url)
                      .map((item, index) => (
                        <p key={index}>
                          <a className="download-btn" href={item.url} target="_blank" rel="noreferrer">
                            ⬇ {item.buttonText || item.name || '立即下载'}
                          </a>
                          {item.code && <span className="muted"> 提取码：{item.code}</span>}
                          {item.password && <span className="muted"> 解压密码：{item.password}</span>}
                        </p>
                      ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
