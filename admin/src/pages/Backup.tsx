import { useMemo, useState } from 'react';
import { api, downloadFile, uploadBinary } from '../api';
import { useToast } from '../components/ui';

// 备份 v2：分卷 ZIP（第 1 卷内容+统计，第 2..N 卷真实图片），带清单、CRC 与 SHA-256 校验
interface BackupManifest {
  format: string;
  version: number;
  id: string;
  createdAt: string;
  imagesIncluded: boolean;
  statisticsIncluded: boolean;
  counts: {
    posts?: number;
    drafts?: number;
    offline?: number;
    pages?: number;
    trash?: number;
    configs?: number;
    statistics?: number;
    images?: number;
    assets?: number;
    totalFiles?: number;
  };
  bytes: { total: number; content: number; assets: number };
  parts: { total: number; sizeLimit: number; items: { index: number; kind: string; files: number; bytes: number }[] };
  missingReferences: string[];
  statistics: {
    d1: { bound: boolean; tables: Record<string, { available: boolean; rows: number; reason?: string }> };
    kv: { bound: boolean; keys: number };
    totals: { views: number; downloads: number; visitors: number; periods: number; hotRankings: number };
    truncated: boolean;
    notes: string[];
  } | null;
  complete: boolean;
  warnings: string[];
}

interface PartPreview {
  fileName: string;
  buffer: ArrayBuffer;
  format: 'v1' | 'v2';
  volume: number;
  total: number;
  kind: string;
  files: number;
  manifest?: {
    id?: string;
    createdAt: string;
    counts?: Record<string, number>;
    parts?: { total: number };
    warnings?: string[];
    missingReferences?: string[];
  } | null;
}

function formatBytes(bytes: number) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

async function sha256Hex(buffer: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function fileNameFrom(response: Response, fallback: string) {
  const disposition = response.headers.get('content-disposition') || '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  return match ? match[1] : fallback;
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function BackupPage() {
  const toast = useToast();

  // 导出
  const [withAssets, setWithAssets] = useState(true);
  const [withStats, setWithStats] = useState(true);
  const [exportStage, setExportStage] = useState('');
  const [exportDetail, setExportDetail] = useState('');
  const [exportError, setExportError] = useState('');
  const [lastManifest, setLastManifest] = useState<BackupManifest | null>(null);
  const [exportDone, setExportDone] = useState(false);
  const [busy, setBusy] = useState('');

  // 恢复
  const [parts, setParts] = useState<PartPreview[]>([]);
  const [restoreError, setRestoreError] = useState('');
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [overwrite, setOverwrite] = useState(true);
  const [restoreStats, setRestoreStats] = useState(true);
  const [safetyId, setSafetyId] = useState('');
  const [restoreStage, setRestoreStage] = useState('');
  const [restoreLog, setRestoreLog] = useState<string[]>([]);
  const [restoreDone, setRestoreDone] = useState(false);

  const query = `assets=${withAssets ? '1' : '0'}&stats=${withStats ? '1' : '0'}`;

  const exportBackup = async (purpose: 'backup' | 'safety') => {
    setBusy(purpose === 'safety' ? 'safety' : 'export');
    setExportError('');
    setExportDone(false);
    setExportStage('正在准备备份…');
    setExportDetail('');
    // 恢复前的安全备份强制包含图片与统计，保证真的可以回滚
    const scope = purpose === 'safety' ? 'assets=1&stats=1' : query;
    try {
      const { manifest } = await api<{ manifest: BackupManifest }>(`backup/v2/manifest?${scope}`);
      setLastManifest(manifest);
      if (!manifest.complete) {
        throw new Error('统计数据存在截断，本次备份被标记为不完整，请查看告警后重试');
      }
      const total = manifest.parts.total;
      for (let index = 1; index <= total; index += 1) {
        const item = manifest.parts.items[index - 1];
        setExportStage(
          index === 1
            ? '正在导出数据（文章、草稿、回收站、配置、统计）…'
            : `正在导出资源文件（第 ${index}/${total} 卷）…`
        );
        setExportDetail(item ? `${item.files} 个文件 · ${formatBytes(item.bytes)}` : '');
        const response = await fetch(`/api/backup/v2/part/${index}?${scope}`, { credentials: 'same-origin' });
        if (!response.ok) {
          let message = `第 ${index} 卷导出失败（HTTP ${response.status}）`;
          try {
            const data = await response.json();
            if (data && data.error) message = data.error;
          } catch (error) {
            /* 忽略非 JSON 错误 */
          }
          throw new Error(message);
        }
        const blob = await response.blob();
        const buffer = await blob.arrayBuffer();
        const filename = fileNameFrom(response, `aether-yard-backup-part${index}of${total}.zip`);
        setExportStage(`完整性检查（第 ${index}/${total} 卷）…`);
        const expected = response.headers.get('x-backup-sha256') || '';
        const actual = await sha256Hex(buffer);
        if (expected && actual !== expected) {
          throw new Error(`第 ${index} 卷 SHA-256 校验失败，文件可能在传输中损坏，请重试`);
        }
        saveBlob(blob, filename);
        // 顺序下载，给浏览器留出落盘时间
        await new Promise((resolve) => window.setTimeout(resolve, 250));
      }
      setExportStage('备份成功');
      setExportDetail(
        `共 ${total} 个分卷，${manifest.counts.totalFiles || 0} 个文件，${formatBytes(manifest.bytes.total)}` +
          (withAssets ? `；图片 ${manifest.counts.images || 0} 张` : '；未包含图片')
      );
      setExportDone(true);
      if (purpose === 'safety') {
        setSafetyId(manifest.id);
        setRestoreLog((list) => [
          ...list,
          `已在恢复前导出当前数据（${total} 卷，含图片与统计），请保留这些文件用于回滚。`,
        ]);
        toast('当前数据已备份，可以开始恢复', 'success');
      } else {
        toast('备份已导出并通过完整性校验', 'success');
      }
    } catch (error: any) {
      setExportStage('');
      setExportError(error.message || '备份失败');
      setExportDone(false);
    } finally {
      setBusy('');
    }
  };

  const pickFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setBusy('inspect');
    setRestoreError('');
    setRestoreDone(false);
    setRestoreStage('正在校验备份分卷…');
    const next: PartPreview[] = [];
    try {
      for (const file of Array.from(fileList)) {
        const buffer = await file.arrayBuffer();
        if (buffer.byteLength === 0) throw new Error(`${file.name} 是空文件`);
        const result = await uploadBinary<{ format: 'v1' | 'v2'; part: any }>('backup/v2/inspect', buffer);
        next.push({
          fileName: file.name,
          buffer,
          format: result.format,
          volume: result.part.volume,
          total: result.part.total,
          kind: result.part.kind,
          files: result.part.files,
          manifest: result.part.manifest || (result.part.legacy ? { ...result.part.legacy, parts: { total: 1 } } : null),
        });
        setRestoreStage(`已校验 ${next.length} 个分卷（${file.name}）`);
      }
      next.sort((a, b) => a.volume - b.volume);
      setParts(next);
      setRestoreStage('');
      toast('备份分卷校验通过', 'success');
    } catch (error: any) {
      setParts([]);
      setRestoreStage('');
      setRestoreError(error.message || '备份分卷校验失败');
    } finally {
      setBusy('');
    }
  };

  const plan = useMemo(() => {
    if (parts.length === 0) return null;
    const total = parts[0].total;
    const found = new Set(parts.map((part) => part.volume));
    const missing: number[] = [];
    for (let index = 1; index <= total; index += 1) {
      if (!found.has(index)) missing.push(index);
    }
    const duplicated = parts.length !== found.size;
    const contentPart = parts.find((part) => part.volume === 1);
    const manifest = contentPart?.manifest || null;
    const sameTotal = parts.every((part) => part.total === total);
    return {
      total,
      missing,
      duplicated,
      sameTotal,
      manifest,
      files: parts.reduce((sum, part) => sum + part.files, 0),
      ready: missing.length === 0 && !duplicated && sameTotal,
    };
  }, [parts]);

  const restore = async () => {
    if (!plan || !plan.ready) return;
    if (restoreConfirm.trim() !== '恢复') {
      setRestoreError('请输入「恢复」两个字以确认操作');
      return;
    }
    if (!safetyId) {
      setRestoreError('请先点击「恢复前备份当前数据」，完成后才能恢复');
      return;
    }
    setBusy('restore');
    setRestoreError('');
    setRestoreDone(false);
    setRestoreLog([]);
    const log: string[] = [];
    try {
      for (const part of parts) {
        setRestoreStage(`正在恢复第 ${part.volume}/${plan.total} 卷（${part.files} 个文件）…`);
        const params = `overwrite=${overwrite ? '1' : '0'}&stats=${restoreStats && part.volume === 1 ? '1' : '0'}&total=${plan.total}`;
        const result = await uploadBinary<{ result: any }>(`backup/v2/restore?${params}`, part.buffer, {
          'X-Backup-Confirm': 'RESTORE',
          'X-Backup-Safety': safetyId,
        });
        const info = result.result;
        log.push(
          `第 ${info.volume}/${info.total} 卷：写入 ${info.written}，新增 ${info.added}，覆盖 ${info.overwritten}，跳过 ${info.skipped}` +
            (info.statistics && info.statistics.applied
              ? `；统计恢复 ${Object.entries(info.statistics.tables || {})
                  .map(([name, rows]) => `${name} ${rows}`)
                  .join('、')}`
              : '') +
            (info.commit ? `；提交 ${String(info.commit).slice(0, 10)}` : '')
        );
        setRestoreLog([...log]);
      }
      setRestoreStage('恢复完成，完整性检查通过');
      setRestoreDone(true);
      setRestoreConfirm('');
      toast('恢复完成', 'success');
    } catch (error: any) {
      setRestoreStage('');
      const detail = error.detail || null;
      if (detail && detail.partial) {
        setRestoreError(
          `${error.message}（第 ${detail.volume}/${detail.total} 卷已写入内容，但统计数据未恢复；可用恢复前导出的备份回滚）`
        );
      } else {
        setRestoreError(error.message || '恢复失败');
      }
      if (log.length > 0) setRestoreLog([...log]);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>导出备份</h2>
          <span className="muted">分卷 ZIP · 含清单与完整性校验</span>
        </div>
        <div className="card-body">
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <label className="checkbox">
              <input type="checkbox" checked={withAssets} onChange={(event) => setWithAssets(event.target.checked)} />
              包含全部图片与资源文件
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={withStats} onChange={(event) => setWithStats(event.target.checked)} />
              包含浏览/下载等统计数据
            </label>
          </div>
          <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
            <button className="btn btn-primary" disabled={Boolean(busy)} onClick={() => exportBackup('backup')}>
              {busy === 'export' ? '正在导出…' : '开始完整备份'}
            </button>
          </div>
          <p className="muted" style={{ marginTop: 8 }}>
            备份包含：已发布文章、草稿、回收站文章、分类/标签/导航/站点设置、首页配置与公告数据、浏览与下载统计（D1/KV）、
            public/images 与 public/uploads 下的真实文件。第 1 卷为内容与统计，其余分卷为图片，每卷不超过约 4MB / 30 个文件；
            导出时会逐卷校验 SHA-256，任何文件读取失败都会直接报错，不会生成残缺备份。
          </p>

          {exportStage && (
            <div className="alert" style={{ marginTop: 12 }}>
              <strong>{exportDone ? '✅ ' : '⏳ '}{exportStage}</strong>
              {exportDetail && <div className="muted" style={{ marginTop: 4 }}>{exportDetail}</div>}
            </div>
          )}
          {exportError && (
            <div className="alert error" style={{ marginTop: 12 }}>
              备份失败：{exportError}
            </div>
          )}

          {lastManifest && (
            <div style={{ marginTop: 12 }}>
              <h3>本次备份清单</h3>
              <div className="muted">
                版本 v{lastManifest.version} · 创建于 {new Date(lastManifest.createdAt).toLocaleString('zh-CN', { hour12: false })} ·
                共 {lastManifest.parts.total} 卷 · {lastManifest.counts.totalFiles || 0} 个文件 · {formatBytes(lastManifest.bytes.total)}
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                文章 {lastManifest.counts.posts || 0}（草稿 {lastManifest.counts.drafts || 0} / 下架 {lastManifest.counts.offline || 0}）、页面{' '}
                {lastManifest.counts.pages || 0}、回收站 {lastManifest.counts.trash || 0}、配置 {lastManifest.counts.configs || 0}、统计文件{' '}
                {lastManifest.counts.statistics || 0}、图片 {lastManifest.counts.images || 0} 张
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                统计：阅读 {lastManifest.statistics?.totals.views ?? 0} 次 · 下载 {lastManifest.statistics?.totals.downloads ?? 0} 次 · D1{' '}
                {lastManifest.statistics?.d1.bound ? '已绑定' : '未绑定'} · KV {lastManifest.statistics?.kv.bound ? `已绑定（${lastManifest.statistics.kv.keys} 个键）` : '未绑定'}
              </div>
              {lastManifest.missingReferences.length > 0 && (
                <div className="muted" style={{ marginTop: 4 }}>
                  文章引用的图片有 {lastManifest.missingReferences.length} 张在仓库中不存在（属数据缺失，与备份本身无关）：
                  {lastManifest.missingReferences.slice(0, 5).join('、')}
                  {lastManifest.missingReferences.length > 5 ? ' 等' : ''}
                </div>
              )}
              {lastManifest.warnings.map((warning, index) => (
                <div key={index} className="muted">· {warning}</div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>从备份恢复</h2>
          <span className="muted">先校验分卷，再写入；写入前必须自动备份当前数据</span>
        </div>
        <div className="card-body">
          <div className="field">
            <label>选择备份分卷（可多选，需选中同一份备份的全部 .zip）</label>
            <input
              type="file"
              accept=".zip,application/zip"
              multiple
              className="input"
              onChange={(event) => pickFiles(event.target.files)}
            />
          </div>
          {restoreStage && <p className="muted">{restoreStage}</p>}

          {plan && (
            <div className="stack" style={{ marginTop: 12 }}>
              <div className={`alert${plan.ready ? '' : ' error'}`}>
                <strong>{plan.ready ? '分卷校验通过' : '分卷不完整，无法恢复'}</strong>
                <div style={{ marginTop: 6 }}>
                  已选 {parts.length} 个分卷 / 共 {plan.total} 卷，合计 {plan.files} 个文件
                  {plan.missing.length > 0 && `；缺少第 ${plan.missing.join('、')} 卷`}
                  {plan.duplicated && '；存在重复分卷'}
                  {!plan.sameTotal && '；分卷记录的总卷数不一致'}
                </div>
                {plan.manifest && (
                  <div className="muted" style={{ marginTop: 4 }}>
                    备份创建于 {new Date(plan.manifest.createdAt).toLocaleString('zh-CN', { hour12: false })}，
                    引用图片缺失 {plan.manifest.missingReferences?.length ?? 0} 张
                  </div>
                )}
              </div>

              <div className="alert">
                <strong>恢复范围与风险</strong>
                <div style={{ marginTop: 6 }}>
                  恢复会写入：文章（含草稿）、页面、回收站、分类/标签/导航/站点设置/首页配置、public/images 与 public/uploads 下的图片文件；
                  统计数据仅在勾选并成功校验恢复时写入 D1/KV。恢复不会删除备份中不存在的现有文件。
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  所有写入通过一次 GitHub 提交完成（每个分卷一次），失败不会留下半写文件；但如果中途某卷失败，需要重新执行该卷。
                </div>
              </div>

              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button className="btn" disabled={Boolean(busy) || !plan.ready} onClick={() => exportBackup('safety')}>
                  {busy === 'safety' ? '正在备份当前数据…' : safetyId ? '重新备份当前数据' : '① 恢复前备份当前数据'}
                </button>
                <span className="muted">{safetyId ? '已完成恢复前备份（可回滚）' : '必须先完成这一步，服务端会校验凭据'}</span>
              </div>

              <div className="row" style={{ flexWrap: 'wrap' }}>
                <label className="checkbox">
                  <input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
                  覆盖同名文件（推荐；关闭则跳过同名文件）
                </label>
                <label className="checkbox">
                  <input type="checkbox" checked={restoreStats} onChange={(event) => setRestoreStats(event.target.checked)} />
                  恢复统计数据（写入 D1/KV；环境未绑定会明确阻止）
                </label>
              </div>

              <div className="field">
                <label>恢复确认：请输入「恢复」</label>
                <input
                  className="input"
                  value={restoreConfirm}
                  onChange={(event) => setRestoreConfirm(event.target.value)}
                  placeholder="恢复"
                />
              </div>

              <div className="row">
                <button
                  className="btn btn-primary"
                  disabled={Boolean(busy) || !plan.ready || restoreConfirm.trim() !== '恢复' || !safetyId}
                  onClick={restore}
                >
                  {busy === 'restore' ? '正在恢复…' : '开始恢复'}
                </button>
                <span className="muted">恢复完成后 GitHub Pages / Cloudflare Pages 通常需要 1-3 分钟重新部署。</span>
              </div>

              {restoreLog.length > 0 && (
                <div className="alert">
                  {restoreLog.map((line, index) => (
                    <div key={index} className="muted">· {line}</div>
                  ))}
                </div>
              )}
              {restoreDone && <div className="alert"><strong>✅ 恢复成功</strong>，所有分卷均已写入并通过校验。</div>}
              {restoreError && <div className="alert error">{restoreError}</div>}
            </div>
          )}

          {!plan && restoreError && (
            <div className="alert error" style={{ marginTop: 12 }}>{restoreError}</div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>旧版备份</h2>
          <span className="muted">兼容 v1 单文件备份</span>
        </div>
        <div className="card-body">
          <p className="muted">
            旧版单文件备份（≤25MB，不含回收站与统计）仍可恢复：直接在上方选择该 .zip 即可，系统会自动识别格式。
          </p>
          <button className="btn" disabled={Boolean(busy)} onClick={() => downloadFile('backup/export?images=0', 'ymrnablkm-backup-text.zip')}>
            导出纯文字备份（旧格式）
          </button>
        </div>
      </div>
    </div>
  );
}
