/**
 * 构建后增强文章正文图片：
 * - 只处理 dist/posts 下的文章页 HTML
 * - 为本地 /images 路径的图片补 srcset、sizes、width、height、lazy、async
 * - 已有 srcset 的图片（如卡片图）跳过
 * - 未命中变体清单时保持原样
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let manifest = null;

function loadManifest() {
  if (manifest) return manifest;
  try {
    const file = path.join(process.cwd(), '.image-cache', 'image-manifest.json');
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    manifest = {};
  }
  return manifest;
}

function lookup(src) {
  if (!src.startsWith('/images/')) return null;
  const clean = src.split('?')[0].split('#')[0];
  const data = loadManifest();
  return data[clean] || data[decodeURIComponent(clean)] || null;
}

function enhanceTag(tag) {
  if (/\ssrcset=/i.test(tag)) return tag;
  const srcMatch = tag.match(/\ssrc="([^"]+)"/i);
  if (!srcMatch) return tag;

  const entry = lookup(srcMatch[1]);
  if (!entry || !entry.variants || entry.variants.length === 0) return tag;

  const srcset = entry.variants.map((variant) => `${variant.path} ${variant.w}w`).join(', ');
  let extra = ` srcset="${srcset}" sizes="(max-width: 767px) calc(100vw - 40px), 760px"`;
  if (!/\swidth=/i.test(tag)) extra += ` width="${entry.w}"`;
  if (!/\sheight=/i.test(tag)) extra += ` height="${entry.h}"`;
  if (!/\sloading=/i.test(tag)) extra += ' loading="lazy"';
  if (!/\sdecoding=/i.test(tag)) extra += ' decoding="async"';

  return tag.replace(/(\s*\/?>)$/, (end) => `${extra}${end}`);
}

function walkHtml(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkHtml(full, files);
    else if (entry.name.endsWith('.html')) files.push(full);
  }
  return files;
}

export function imageSrcsetIntegration() {
  return {
    name: 'image-srcset',
    hooks: {
      'astro:build:done': ({ dir, logger }) => {
        const root = fileURLToPath(dir);
        const postsDir = path.join(root, 'posts');
        if (!fs.existsSync(postsDir)) return;

        let changed = 0;
        let images = 0;
        for (const file of walkHtml(postsDir)) {
          const html = fs.readFileSync(file, 'utf8');
          const next = html.replace(/<img\b[^>]*>/gi, (tag) => {
            const enhanced = enhanceTag(tag);
            if (enhanced !== tag) {
              images += 1;
              return enhanced;
            }
            return tag;
          });
          if (next !== html) {
            fs.writeFileSync(file, next);
            changed += 1;
          }
        }
        logger.info(`正文图片增强：${changed} 个页面，${images} 张图片`);
      },
    },
  };
}
