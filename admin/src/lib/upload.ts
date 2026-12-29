// 图片压缩与上传（浏览器端）
import { api, ApiError } from '../api';

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解析失败'));
    image.src = dataUrl;
  });
}

export async function compressImage(file: File): Promise<{ dataUrl: string; ext: string }> {
  const type = file.type || '';
  if (type === 'image/gif' || type === 'image/svg+xml') {
    return { dataUrl: await fileToDataUrl(file), ext: (file.name.split('.').pop() || 'png').toLowerCase() };
  }

  const raw = await fileToDataUrl(file);
  const image = await loadImage(raw);
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return { dataUrl: raw, ext: (file.name.split('.').pop() || 'png').toLowerCase() };
  context.drawImage(image, 0, 0, width, height);

  const useWebp = document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp');
  if (useWebp) {
    return { dataUrl: canvas.toDataURL('image/webp', 0.85), ext: 'webp' };
  }
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.85), ext: 'jpg' };
}

export function safeFileName(name: string) {
  const base = name
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return base || 'image';
}

/** 仓库内路径 → 可访问地址 */
export function publicImageUrl(path: string) {
  return `/${String(path).replace(/^public\//, '')}`;
}

/** 同一张图片（名称+大小+修改时间一致）始终映射到同一路径，重试不会产生重复文件 */
function fileStamp(file: File) {
  const raw = `${file.name}|${file.size}|${file.lastModified}`;
  let hash = 5381;
  for (let i = 0; i < raw.length; i += 1) hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

/** 生成图片在仓库中的固定路径：重试与二次点击都复用同一路径，避免产生重复文件 */
export function imageUploadPath(file: File, ext: string) {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `public/images/${now.getFullYear()}/${month}/${fileStamp(file)}-${safeFileName(file.name)}.${ext}`;
}

export async function uploadImage(
  file: File,
  options: { path?: string; timeoutMs?: number } = {}
): Promise<{ url: string; path: string }> {
  const { dataUrl, ext } = await compressImage(file);
  const path = options.path || imageUploadPath(file, ext);
  try {
    const data = await api<{ url: string; path: string }>('media', {
      method: 'POST',
      body: { path, data: dataUrl },
      timeoutMs: options.timeoutMs ?? 60_000,
    });
    return { url: data.url, path: data.path };
  } catch (error) {
    // 上一次请求其实已经写成功（响应丢失后重试会命中同名文件），视为上传成功
    if (error instanceof ApiError && error.status === 409) {
      return { url: publicImageUrl(path), path };
    }
    throw error;
  }
}

/** 可重试的错误：超时/断网（status 0）、408、429、5xx */
function isRetryable(error: unknown) {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 0 || status === 408 || status === 429) return true;
  return status >= 500;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 单张图片上传：最多尝试 3 次，指数退避；不可重试的错误立即抛出 */
export async function uploadImageWithRetry(
  file: File,
  options: { path?: string; attempts?: number; timeoutMs?: number; onAttempt?: (attempt: number, attempts: number) => void } = {}
): Promise<{ url: string; path: string }> {
  const attempts = Math.max(1, options.attempts ?? 3);
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    options.onAttempt?.(attempt, attempts);
    try {
      return await uploadImage(file, { path: options.path, timeoutMs: options.timeoutMs });
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === attempts) break;
      // 退避：0.8s → 2s，加一点随机抖动，避免多张图片同时重试
      await sleep(800 * 2 ** (attempt - 1) + Math.floor(Math.random() * 300));
    }
  }
  throw lastError;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

async function convertDataUrl(dataUrl: string, ext: string): Promise<string> {
  const mime = MIME_BY_EXT[ext];
  if (!mime) return dataUrl;
  const image = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  if (!context) return dataUrl;
  if (mime === 'image/jpeg') {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(image, 0, 0);
  return canvas.toDataURL(mime, 0.9);
}

/** 用新图片替换已有图片，保持原文件路径不变，避免文章中的图片地址失效。 */
export async function replaceImage(
  file: File,
  targetPath: string
): Promise<{ url: string; path: string; sha?: string }> {
  const ext = (targetPath.split('.').pop() || '').toLowerCase();
  if (!['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) {
    throw new Error('该图片格式不支持替换');
  }
  const { dataUrl } = await compressImage(file);
  let finalData = dataUrl;
  if (MIME_BY_EXT[ext]) {
    finalData = await convertDataUrl(dataUrl, ext);
  } else {
    const actual = /^data:([^;]+)/.exec(dataUrl)?.[1] || '';
    if (!actual.includes(ext)) {
      throw new Error(`请选择 ${ext.toUpperCase()} 格式的图片来替换`);
    }
  }
  const data = await api<{ url: string; path: string; sha?: string }>('media', {
    method: 'POST',
    body: { path: targetPath, data: finalData, replace: true },
  });
  return { url: data.url, path: data.path, sha: data.sha };
}
