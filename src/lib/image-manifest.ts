import fs from 'node:fs';
import path from 'node:path';

export interface ImageVariant {
  w: number;
  h: number;
  path: string;
  bytes: number;
}

export interface ImageEntry {
  w: number;
  h: number;
  variants: ImageVariant[];
}

let cache: Record<string, ImageEntry> | null = null;

function loadManifest(): Record<string, ImageEntry> {
  if (cache) return cache;
  try {
    const file = path.join(process.cwd(), '.image-cache', 'image-manifest.json');
    cache = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, ImageEntry>;
  } catch {
    cache = {};
  }
  return cache;
}

/** 根据原始图片路径读取构建期生成的变体信息，未命中时返回 null（使用原图） */
export function imageEntry(src?: string | null): ImageEntry | null {
  if (!src || !src.startsWith('/images/')) return null;
  const clean = src.split('?')[0].split('#')[0];
  const manifest = loadManifest();
  return manifest[clean] || manifest[decodeURIComponent(clean)] || null;
}

/** 生成 srcset 字符串；无可用变体时返回 undefined */
export function imageSrcSet(src?: string | null): string | undefined {
  const entry = imageEntry(src);
  if (!entry || entry.variants.length === 0) return undefined;
  return entry.variants.map((variant) => `${variant.path} ${variant.w}w`).join(', ');
}
