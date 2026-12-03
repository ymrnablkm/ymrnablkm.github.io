/**
 * 构建前图片优化：
 * - 读取 public/images 下的 JPG/PNG/WebP 原图（原图不做任何修改）
 * - 生成 400 / 600 / 原宽 三档 WebP（Logo 只生成 96px，供 30px 显示使用）
 * - 输出到 public/img-opt/，文件名带内容哈希，便于长缓存
 * - 生成 .image-cache/image-manifest.json 供页面组件读取
 * - 任何失败都只跳过该图片，构建继续使用原图
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, 'public', 'images');
const OUT_DIR = path.join(ROOT, 'public', 'img-opt');
const CACHE_DIR = path.join(ROOT, '.image-cache');
const MANIFEST_FILE = path.join(CACHE_DIR, 'image-manifest.json');
const SUPPORTED = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const QUALITY = 82;
const CONCURRENCY = 4;

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (SUPPORTED.has(path.extname(entry.name).toLowerCase())) out.push(full);
  }
  return out;
}

function mb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(2)}MB`;
}

async function processFile(file, sharp) {
  const rel = path.relative(SRC_DIR, file).split(path.sep).join('/');
  if (rel.startsWith('_opt/') || rel.includes('/_opt/')) return null;

  const key = `/images/${rel}`;
  const input = fs.readFileSync(file);
  const meta = await sharp(input).metadata();
  if (!meta.width || !meta.height) return null;

  const isLogo = /aether-yard-logo/i.test(rel);
  const widths = isLogo
    ? [96].filter((w) => w < meta.width)
    : [...new Set([400, 600, meta.width].map((w) => Math.min(w, meta.width)))].sort((a, b) => a - b);

  const hash = crypto.createHash('sha1').update(input).digest('hex').slice(0, 8);
  const baseName = rel.replace(/\.[^.]+$/, '');
  const variants = [];

  for (const width of widths) {
    const outRel = `${baseName}-w${width}.${hash}.webp`;
    const outAbs = path.join(OUT_DIR, ...outRel.split('/'));
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    try {
      const info = await sharp(input)
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: QUALITY, effort: 4, alphaQuality: 90 })
        .toFile(outAbs);
      // 优化后反而更大时丢弃该变体，保留原图
      if (info.size >= input.length * 0.98) {
        fs.rmSync(outAbs, { force: true });
        continue;
      }
      variants.push({
        w: info.width,
        h: info.height,
        path: `/img-opt/${outRel}`,
        bytes: info.size,
      });
    } catch (error) {
      fs.rmSync(outAbs, { force: true });
      throw error;
    }
  }

  if (variants.length === 0) return null;
  return {
    key,
    entry: { w: meta.width, h: meta.height, variants },
    inBytes: input.length,
    outBytes: variants.reduce((sum, item) => sum + item.bytes, 0),
  };
}

async function main() {
  let sharp;
  try {
    sharp = (await import('sharp')).default;
  } catch {
    console.warn('[images] 未安装 sharp，跳过本次优化，页面将使用原图');
    return;
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const files = walk(SRC_DIR);
  const queue = [...files];
  const manifest = {};
  let converted = 0;
  let failed = 0;
  let inBytes = 0;
  let outBytes = 0;

  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length > 0) {
      const file = queue.shift();
      if (!file) break;
      try {
        const result = await processFile(file, sharp);
        if (!result) continue;
        manifest[result.key] = result.entry;
        converted += 1;
        inBytes += result.inBytes;
        outBytes += result.outBytes;
      } catch (error) {
        failed += 1;
        console.warn(`[images] 跳过 ${path.relative(ROOT, file)}：${error.message}`);
      }
    }
  });
  await Promise.all(workers);

  fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest));
  console.log(
    `[images] 完成 ${converted}/${files.length} 张，原图 ${mb(inBytes)} → 变体合计 ${mb(outBytes)}，失败 ${failed} 张`
  );
}

main().catch((error) => {
  console.warn(`[images] 图片优化失败，继续使用原图：${error.message}`);
});
