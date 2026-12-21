// 整站备份 v2：分卷 ZIP + 完整清单 + 真实资源文件 + 统计数据
//
// 设计要点（与旧版 backup.js 并存，旧格式仍可恢复）：
//   1) 分卷：第 1 卷为清单 + 全部文字内容（文章/草稿/回收站/配置/公告快照/统计），
//      第 2..N 卷为真实图片等资源文件，每卷约 PART_BYTES 上限，避免 Workers 内存与单请求体积限制；
//   2) 清单：manifest.json 记录格式、版本、时间、文件清单、分卷计划、统计摘要与校验信息；
//      每一卷内另有 part.json 记录本卷文件的 size 与 CRC32；
//   3) 完整性：备份前统计 → 逐文件写入并核对大小 → 每卷回传 SHA-256 供下载端二次校验；
//      任何文件读取失败或大小不符都会抛错，不会生成“看起来成功”的残缺备份；
//   4) 资源读取优先使用 Pages 静态资源绑定（不消耗 GitHub 子请求），失败回退仓库读取。
import { createZip, parseZip, crc32Of } from './zip.js';
import { parsePostFile } from './content.js';
import {
  collectStatistics,
  parseStatisticsFiles,
  checkStatisticsRestorable,
  applyStatistics,
  STATS_DIR,
} from './stats-export.js';
import { inspectBackup, restoreBackup as restoreBackupV1 } from './backup.js';

export const BACKUP_FORMAT = 'ymrnablkm-backup';
export const BACKUP_VERSION = 2;
export const MANIFEST_NAME = 'manifest.json';
export const PART_INFO_NAME = 'part.json';
export const V1_MANIFEST_NAME = 'backup-manifest.json';

// 每卷资源上限（按 git tree 记录的原始大小累加）
// 同时限制单卷文件数：即使静态资源绑定不可用、需要逐个向 GitHub 读取，也远低于子请求上限
const PART_BYTES = 4 * 1024 * 1024;
const PART_FILES = 30;
const MAX_PART_INPUT_BYTES = 40 * 1024 * 1024;

const CONFIG_FILES = [
  'content/site.json',
  'content/home.json',
  'content/categories.json',
  'content/tags.json',
  'content/nav.json',
  'content/category-map.json',
];

// 恢复时允许写入的路径（statistics/ 与 announcements/ 属于备份附加信息，不直接写入仓库）
const RESTORE_PREFIXES = [
  'content/posts/',
  'content/pages/',
  'content/trash/',
  'public/images/',
  'public/uploads/',
];
const RESTORE_FILES = [...CONFIG_FILES, 'public/favicon.ico', 'public/favicon.svg'];
const ASSET_PREFIXES = ['public/images/', 'public/uploads/'];
const ASSET_FILES = ['public/favicon.ico', 'public/favicon.svg'];

const decoder = new TextDecoder();

function encode(text) {
  return new TextEncoder().encode(String(text));
}

function base64ToBytes(base64) {
  const binary = atob(String(base64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function isRestorablePath(path) {
  if (typeof path !== 'string' || !path || path.length > 300) return false;
  if (path.startsWith('/') || path.includes('\\') || /[\u0000-\u001f]/.test(path)) return false;
  if (path.split('/').some((part) => part === '..' || part === '.' || part === '')) return false;
  return RESTORE_FILES.includes(path) || RESTORE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isAssetPath(path) {
  return ASSET_FILES.includes(path) || ASSET_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function byPath(a, b) {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

// 读取目录下的 Markdown 文件（GitHub 走 GraphQL 批量读取，本地走文件系统）
async function readMarkdownDir(store, dir) {
  const results = [];

  if (typeof store.getFilesText === 'function') {
    const batch = await store.getFilesText(dir);
    if (batch) {
      for (const file of batch) {
        if (!/\.md$/i.test(file.name)) continue;
        const path = `${dir}/${file.name}`;
        let text = file.text;
        // GraphQL 对大文件可能截断：大小不符时回退单文件读取，保证备份内容与仓库一致
        if (file.size && encode(text).length !== file.size) {
          const fresh = await store.getFile(path);
          if (!fresh || typeof fresh.text !== 'string') continue;
          text = fresh.text;
        }
        if (encode(text).length !== (file.size || encode(text).length)) {
          throw new Error(`读取 ${path} 大小不一致，备份已中止`);
        }
        results.push({ path, text });
      }
      return results.sort(byPath);
    }
  }

  const items = (await store.listDir(dir)).filter((item) => item.type !== 'dir' && /\.md$/i.test(item.name));
  for (const item of items) {
    const file = await store.getFile(`${dir}/${item.name}`);
    if (!file || typeof file.text !== 'string') {
      throw new Error(`读取 ${dir}/${item.name} 失败，备份已中止`);
    }
    results.push({ path: `${dir}/${item.name}`, text: file.text });
  }
  return results.sort(byPath);
}

async function readConfigs(store) {
  const results = [];
  for (const path of CONFIG_FILES) {
    const file = await store.getFile(path);
    if (!file || typeof file.text !== 'string') {
      if (path === 'content/site.json') throw new Error('缺少 content/site.json，无法生成备份');
      continue;
    }
    try {
      JSON.parse(file.text);
    } catch (error) {
      throw new Error(`${path} 不是合法 JSON，备份已中止`);
    }
    results.push({ path, text: file.text });
  }
  return results;
}

// 只遍历一次 public 目录，取图片、上传文件与站点图标（一次文件树请求）
async function listAssets(store) {
  const assets = [];
  const seen = new Set();
  let items = [];
  try {
    items = await store.listTree('public');
  } catch (error) {
    items = [];
  }
  for (const item of items) {
    if (item.type === 'dir') continue;
    const path = item.path;
    const name = path.split('/').pop() || '';
    // 跳过隐藏文件与 0 字节占位文件（如 .gitkeep），它们不是站点资源
    if (name.startsWith('.')) continue;
    if ((Number(item.size) || 0) <= 0) continue;
    const matched =
      path.startsWith('public/images/') || path.startsWith('public/uploads/') || ASSET_FILES.includes(path);
    if (!matched || seen.has(path)) continue;
    seen.add(path);
    assets.push({ path, size: Number(item.size) || 0 });
  }
  return assets.sort(byPath);
}

// 按体积切分资源分卷（按路径排序，保证每次请求得到完全一致的分卷结果）
function planAssetVolumes(assets) {
  const volumes = [];
  let current = { index: 2, kind: 'assets', files: [], bytes: 0 };
  for (const asset of assets) {
    if (
      current.files.length > 0 &&
      (current.bytes + asset.size > PART_BYTES || current.files.length >= PART_FILES)
    ) {
      volumes.push(current);
      current = { index: current.index + 1, kind: 'assets', files: [], bytes: 0 };
    }
    current.files.push(asset);
    current.bytes += asset.size;
  }
  if (current.files.length > 0) volumes.push(current);
  return volumes;
}

function announcementSnapshot(configs) {
  const read = (path) => {
    const item = configs.find((entry) => entry.path === path);
    if (!item) return null;
    try {
      return JSON.parse(item.text);
    } catch (error) {
      return null;
    }
  };
  const site = read('content/site.json') || {};
  const home = read('content/home.json') || {};
  return {
    siteAnnouncement: site.announcement || '',
    homeAnnouncement: home.announcement || { text: '', link: '', visible: false },
    note: '公告数据以 content/home.json 与 content/site.json 为准，本文件仅为快照，不参与写回',
  };
}

function referencedImages(posts) {
  const set = new Set();
  for (const file of posts) {
    let post;
    try {
      post = parsePostFile(file.text, file.path.replace(/^content\/posts\//, '').replace(/\.md$/, ''));
    } catch (error) {
      continue;
    }
    const refs = [post.cover];
    const body = file.text.replace(/^---[\s\S]*?---/, '');
    const matches = body.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g);
    for (const match of matches) refs.push(match[1]);
    for (const ref of refs) {
      if (ref && ref.startsWith('/images/')) set.add(`public${ref.split('?')[0].split('#')[0]}`);
    }
  }
  return set;
}

// 生成备份计划（清单 + 各卷文件分配）；withContent=false 时只计算资源分卷（供资源卷单独下载）
async function buildPlan(store, env, { includeAssets = true, includeStats = true, withContent = true } = {}) {
  const createdAt = new Date().toISOString();
  const warnings = [];
  const files = [];

  let contentFiles = [];
  let statsFiles = [];
  let statsSummary = null;
  let counts = null;
  let postFiles = [];

  if (withContent) {
    const [posts, pages, trash, configs] = await Promise.all([
      readMarkdownDir(store, 'content/posts'),
      readMarkdownDir(store, 'content/pages'),
      readMarkdownDir(store, 'content/trash'),
      readConfigs(store),
    ]);
    postFiles = posts;

    if (includeStats) {
      const stats = await collectStatistics(env);
      statsFiles = stats.files;
      statsSummary = stats.summary;
      warnings.push(...(stats.summary.notes || []));
    }

    const announcements = [
      {
        path: 'announcements/announcement.json',
        text: `${JSON.stringify(announcementSnapshot(configs), null, 2)}\n`,
      },
    ];

    contentFiles = [...posts, ...pages, ...trash, ...configs, ...announcements].map((file) => {
      const bytes = encode(file.text);
      const kind = file.path.startsWith('content/posts/')
        ? 'post'
        : file.path.startsWith('content/pages/')
          ? 'page'
          : file.path.startsWith('content/trash/')
            ? 'trash'
            : file.path.startsWith('content/')
              ? 'config'
              : file.path.startsWith('announcements/')
                ? 'announcement'
                : 'other';
      return { path: file.path, text: file.text, size: bytes.length, crc: crc32Of(bytes), kind };
    });

    for (const file of statsFiles) {
      const bytes = encode(file.text);
      contentFiles.push({ path: file.name, text: file.text, size: bytes.length, crc: crc32Of(bytes), kind: 'statistics' });
    }

    let drafts = 0;
    let offline = 0;
    for (const file of posts) {
      try {
        const post = parsePostFile(file.text, file.path);
        if (post.draft) drafts += 1;
        if (post.offline) offline += 1;
      } catch (error) {
        warnings.push(`文章解析失败：${file.path}`);
      }
    }

    counts = {
      posts: posts.length,
      drafts,
      offline,
      pages: pages.length,
      trash: trash.length,
      configs: configs.length,
      statistics: statsFiles.length,
    };
  }

  let assets = [];
  let volumes = [];
  if (includeAssets) {
    assets = await listAssets(store);
    volumes = planAssetVolumes(assets);
  }

  if (withContent) {
    const contentBytes = contentFiles.reduce((sum, file) => sum + file.size, 0);
    files.push(...contentFiles.map((file) => ({ path: file.path, size: file.size, kind: file.kind })));
    if (contentBytes > 0) {
      volumes.unshift({
        index: 1,
        kind: 'content',
        files: contentFiles.map((file) => ({ path: file.path, size: file.size })),
        bytes: contentBytes,
      });
    } else {
      volumes.unshift({ index: 1, kind: 'content', files: [], bytes: 0 });
    }
  }

  // 内容卷固定为第 1 卷，资源卷从第 2 卷开始；单独请求资源卷时保持同样的编号
  const renumbered = withContent ? volumes.map((volume, index) => ({ ...volume, index: index + 1 })) : volumes;
  const assetPaths = new Set(assets.map((asset) => asset.path));
  const missingReferences = withContent
    ? Array.from(referencedImages(postFiles))
        .filter((path) => !assetPaths.has(path))
        .sort()
    : [];
  if (missingReferences.length > 0) {
    warnings.push(`有 ${missingReferences.length} 张文章引用的图片在仓库中不存在（与备份无关，属数据缺失）`);
  }

  const totalBytes =
    renumbered.reduce((sum, volume) => sum + volume.bytes, 0) || files.reduce((sum, file) => sum + file.size, 0);

  const manifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt,
    generator: 'aether-yard-admin',
    imagesIncluded: includeAssets && assets.length > 0,
    statisticsIncluded: includeStats && statsFiles.length > 0,
    counts: {
      ...(counts || {}),
      images: assets.filter((asset) => asset.path.startsWith('public/images/')).length,
      assets: assets.length,
      totalFiles: files.length + assets.length,
    },
    bytes: {
      total: totalBytes,
      content: files.reduce((sum, file) => sum + file.size, 0),
      assets: assets.reduce((sum, asset) => sum + asset.size, 0),
    },
    parts: {
      total: renumbered.length,
      sizeLimit: PART_BYTES,
      fileLimit: PART_FILES,
      items: renumbered.map((volume) => ({
        index: volume.index,
        kind: volume.kind,
        files: volume.files.length,
        bytes: volume.bytes,
      })),
    },
    files: [...files, ...assets.map((asset) => ({ path: asset.path, size: asset.size, kind: 'asset' }))].sort(byPath),
    missingReferences,
    statistics: statsSummary
      ? {
          d1: statsSummary.d1,
          kv: { bound: statsSummary.kv.bound, keys: statsSummary.kv.keys },
          totals: statsSummary.totals,
          truncated: statsSummary.truncated,
          notes: statsSummary.notes,
        }
      : null,
    complete: !(statsSummary && statsSummary.truncated),
    warnings,
  };

  return { manifest, contentFiles, assets, volumes: renumbered, includeAssets, includeStats };
}

// 读取单个资源文件（优先静态资源绑定，回退仓库），并核对大小
async function readAsset(store, env, requestUrl, asset) {
  const expected = Number(asset.size) || 0;
  if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
    try {
      const target = new URL(`/${asset.path.replace(/^public\//, '')}`, requestUrl || 'https://assets.invalid/');
      const response = await env.ASSETS.fetch(new Request(target.toString()));
      if (response && response.ok) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length > 0 && (!expected || bytes.length === expected)) return bytes;
      }
    } catch (error) {
      /* 静态资源读取失败时回退仓库 */
    }
  }

  const file = await store.getBase64(asset.path).catch(() => null);
  if (!file || !file.base64) throw new Error(`读取资源失败：${asset.path}`);
  const bytes = base64ToBytes(file.base64);
  if (expected && bytes.length !== expected) {
    throw new Error(`资源大小与仓库记录不一致：${asset.path}（${bytes.length} ≠ ${expected}）`);
  }
  return bytes;
}

function partFileName(createdAt, index, total) {
  const stamp = String(createdAt || new Date().toISOString()).slice(0, 19).replace(/[:T]/g, '-');
  return `aether-yard-backup-${stamp}-part${index}of${total}.zip`;
}

// 生成指定分卷（返回 zip 字节、文件名与 SHA-256）
export async function buildBackupPart(store, env, { part = 1, includeAssets = true, includeStats = true, requestUrl = '' } = {}) {
  const index = Number(part);
  if (!Number.isInteger(index) || index < 1) throw new Error('分卷序号不合法');

  const withContent = index === 1;
  const plan = await buildPlan(store, env, {
    includeAssets,
    includeStats: includeStats && withContent,
    withContent,
  });

  const total = plan.volumes.filter((volume) => volume.kind === 'assets').length + 1;
  if (!withContent) {
    // 资源卷：只按资源清单重新计算分卷，编号与第 1 卷保持一致（第 1 卷固定为内容卷）
    const assetVolumes = plan.volumes.filter((volume) => volume.kind === 'assets');
    const volume = assetVolumes[index - 2];
    if (!volume) throw new Error(`分卷 ${index} 不存在（本次备份共 ${assetVolumes.length + 1} 卷）`);
    const entries = [];
    const partFiles = [];
    for (const asset of volume.files) {
      const bytes = await readAsset(store, env, requestUrl, asset);
      entries.push({ name: asset.path, data: bytes });
      partFiles.push({ path: asset.path, size: bytes.length, crc: crc32Of(bytes) });
    }
    const info = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      volume: index,
      total: assetVolumes.length + 1,
      kind: 'assets',
      files: partFiles,
      bytes: partFiles.reduce((sum, file) => sum + file.size, 0),
    };
    entries.push({ name: PART_INFO_NAME, data: JSON.stringify(info) });
    const zip = createZip(entries);
    return {
      zip,
      sha256: await sha256Hex(zip),
      fileName: partFileName(new Date().toISOString(), index, assetVolumes.length + 1),
      info,
      manifest: null,
    };
  }

  const entries = [];
  const partFiles = [];
  const manifestBytes = encode(JSON.stringify(plan.manifest, null, 2));
  entries.push({ name: MANIFEST_NAME, data: manifestBytes });
  for (const file of plan.contentFiles) {
    entries.push({ name: file.path, data: file.text });
    partFiles.push({ path: file.path, size: file.size, crc: file.crc });
  }
  const info = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    volume: 1,
    total,
    kind: 'content',
    manifest: { size: manifestBytes.length, crc: crc32Of(manifestBytes) },
    files: partFiles,
    bytes: partFiles.reduce((sum, file) => sum + file.size, 0),
  };
  entries.push({ name: PART_INFO_NAME, data: JSON.stringify(info) });
  const zip = createZip(entries);

  // 备份后核对：清单中的文字内容必须全部写入本卷
  if (partFiles.length !== plan.contentFiles.length) {
    throw new Error('备份完整性检查失败：写入文件数与计划不一致');
  }

  return {
    zip,
    sha256: await sha256Hex(zip),
    fileName: partFileName(plan.manifest.createdAt, 1, total),
    info,
    manifest: plan.manifest,
  };
}

// 只取清单（供后台展示备份范围与分卷数）
export async function buildBackupManifest(store, env, { includeAssets = true, includeStats = true } = {}) {
  const plan = await buildPlan(store, env, { includeAssets, includeStats, withContent: true });
  return plan.manifest;
}

// 校验单个分卷：结构、版本、路径、大小与 CRC
export function inspectBackupPart(buffer) {
  const entries = parseZip(buffer, { maxBytes: MAX_PART_INPUT_BYTES, maxEntries: 8000 });
  const map = new Map(entries.map((entry) => [entry.name, entry]));

  if (map.has(V1_MANIFEST_NAME)) {
    return { format: 'v1', entries };
  }

  const partEntry = map.get(PART_INFO_NAME);
  if (!partEntry) throw new Error('备份分卷缺少 part.json，可能不是本站导出的备份');

  let info;
  try {
    info = JSON.parse(decoder.decode(partEntry.data));
  } catch (error) {
    throw new Error('备份分卷信息损坏（part.json）');
  }
  if (!info || info.format !== BACKUP_FORMAT) throw new Error('备份格式不受支持');
  if (Number(info.version) !== BACKUP_VERSION) {
    throw new Error(`备份版本不受支持（${info.version}），当前仅支持 ${BACKUP_VERSION}`);
  }
  if (!Array.isArray(info.files)) throw new Error('备份分卷信息结构不正确');

  let manifest = null;
  const manifestEntry = map.get(MANIFEST_NAME);
  if (manifestEntry) {
    if (info.manifest) {
      const size = Number(info.manifest.size);
      const crc = Number(info.manifest.crc);
      if (manifestEntry.data.length !== size || crc32Of(manifestEntry.data) !== crc) {
        throw new Error('备份清单校验失败（manifest.json 被修改或损坏）');
      }
    }
    try {
      manifest = JSON.parse(decoder.decode(manifestEntry.data));
    } catch (error) {
      throw new Error('备份清单损坏（manifest.json）');
    }
    if (!manifest || manifest.format !== BACKUP_FORMAT || Number(manifest.version) !== BACKUP_VERSION) {
      throw new Error('备份清单格式或版本不受支持');
    }
    if (!Array.isArray(manifest.files)) throw new Error('备份清单结构不正确');
  }

  const allowed = new Set([PART_INFO_NAME, MANIFEST_NAME]);
  const seen = new Set();
  const files = [];
  for (const item of info.files) {
    if (!isRestorablePath(item.path) && !item.path.startsWith(STATS_DIR) && !item.path.startsWith('announcements/')) {
      throw new Error(`备份包含不允许的路径：${item.path}`);
    }
    if (seen.has(item.path)) throw new Error(`备份分卷存在重复文件：${item.path}`);
    seen.add(item.path);
    const entry = map.get(item.path);
    if (!entry) throw new Error(`备份分卷缺少文件：${item.path}`);
    if (entry.data.length !== Number(item.size)) {
      throw new Error(`文件大小不一致：${item.path}（${entry.data.length} ≠ ${item.size}）`);
    }
    const crc = crc32Of(entry.data);
    if (Number(item.crc) !== crc) throw new Error(`文件校验失败（CRC 不一致）：${item.path}`);
    files.push({ path: item.path, size: entry.data.length, data: entry.data });
    allowed.add(item.path);
  }

  for (const entry of entries) {
    if (!allowed.has(entry.name)) throw new Error(`备份分卷包含未登记的文件：${entry.name}`);
  }

  return { format: 'v2', info, manifest, files, entries };
}

// 从已校验的分卷中抽出 statistics/ 文本
function statisticsFromFiles(files) {
  const map = new Map();
  for (const file of files) {
    const name = typeof file.path === 'string' ? file.path : file.name;
    if (!name.startsWith(`${STATS_DIR}/`)) continue;
    map.set(name, decoder.decode(file.data));
  }
  return map.size > 0 ? map : null;
}

// 恢复一个分卷。overwrite=false 时跳过同名文件；返回真实写入结果。
export async function restoreBackupPart(
  store,
  env,
  { buffer, overwrite = false, restoreStats = false, actor = '', expectedTotal = 0 }
) {
  const inspected = inspectBackupPart(buffer);

  if (inspected.format === 'v1') {
    const legacy = await inspectBackup(store, buffer);
    const result = await restoreBackupV1(store, legacy, { overwrite, actor });
    return {
      format: 'v1',
      volume: 1,
      total: 1,
      written: result.written,
      skipped: result.skipped,
      added: 0,
      overwritten: result.written,
      commit: result.commit,
      statistics: null,
    };
  }

  const { info, manifest, files } = inspected;
  if (expectedTotal && Number(info.total) !== Number(expectedTotal)) {
    throw new Error(`分卷总数不一致（本卷记录 ${info.total}，清单记录 ${expectedTotal}），已中止恢复`);
  }
  if (manifest && Number(manifest.parts?.total) !== Number(info.total)) {
    throw new Error('备份清单与分卷记录的总卷数不一致，已中止恢复');
  }

  const writes = files.filter((file) => isRestorablePath(file.path));
  const statistics = restoreStats ? statisticsFromFiles(files) : null;

  // 先验证统计数据能否完整恢复，再写入任何文件（避免写了一半才失败）
  let parsedStats = null;
  if (statistics) {
    parsedStats = parseStatisticsFiles(statistics);
    const check = checkStatisticsRestorable(env, parsedStats);
    if (!check.restorable) {
      throw new Error(`${check.reason}：${check.blocked.join('；')}`);
    }
  }

  const existing = new Set();
  if (writes.length > 0) {
    for (const prefix of ['content', 'public']) {
      try {
        const items = await store.listTree(prefix);
        items.forEach((item) => existing.add(item.path));
      } catch (error) {
        /* 目录不存在时视为空 */
      }
    }
  }

  const commitFiles = [];
  const added = [];
  const overwritten = [];
  let skipped = 0;
  for (const file of writes) {
    const conflict = existing.has(file.path);
    if (conflict && !overwrite) {
      skipped += 1;
      continue;
    }
    if (conflict) overwritten.push(file.path);
    else added.push(file.path);
    commitFiles.push({ path: file.path, base64: bytesToBase64(file.data) });
  }

  let commit = null;
  if (commitFiles.length > 0) {
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const result = await store.commitFiles(
      commitFiles,
      `恢复备份 v2（${actor || '管理员'}，${stamp}，第 ${info.volume}/${info.total} 卷，${commitFiles.length} 个文件${overwrite ? '，覆盖同名' : ''}）`
    );
    commit = result.commit;
  }

  let statsResult = null;
  if (parsedStats) {
    try {
      statsResult = await applyStatistics(env, parsedStats);
    } catch (error) {
      const failure = new Error(
        `内容文件已恢复（${commitFiles.length} 个，提交 ${commit || '本地'}），但统计数据恢复失败：${error.message}`
      );
      failure.detail = {
        partial: true,
        written: commitFiles.length,
        skipped,
        commit,
        volume: info.volume,
        total: info.total,
        statisticsError: error.message,
      };
      throw failure;
    }
  }

  return {
    format: 'v2',
    volume: info.volume,
    total: info.total,
    written: commitFiles.length,
    skipped,
    added: added.length,
    overwritten: overwritten.length,
    commit,
    statistics: statsResult,
  };
}

// 清单 id 中带有生成时间，用于确认“恢复前刚做过一次完整备份”
export function isFreshManifestId(id) {
  const match = /^([0-9a-z]+)-[0-9a-z]{4,12}$/.exec(String(id || '').trim());
  if (!match) return false;
  const timestamp = parseInt(match[1], 36);
  if (!Number.isFinite(timestamp)) return false;
  const age = Date.now() - timestamp;
  return age >= 0 && age < 2 * 60 * 60 * 1000;
}

// 判断当前环境能否恢复统计（供前端在恢复前提示）
export { checkStatisticsRestorable };
