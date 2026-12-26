// 本地联调服务器：同时提供 dist 静态站点、后台 SPA 和真实可用的管理 API
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../server/router.js';
import { createLocalStore } from '../server/lib/local-store.js';
import { createViewsStore } from '../server/lib/views-store.js';
import { createDownloadsStore } from '../server/lib/downloads-store.js';
import { createLinkcheckStore } from '../server/lib/linkcheck-store.js';
import { createAnalyticsStore } from '../server/lib/analytics-store.js';
import { createLocalD1 } from '../server/lib/local-d1.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const port = Number(process.env.PORT || 4322);

const env = {
  LOCAL_ROOT: root,
  ALLOW_DEV_LOGIN: '1',
  SESSION_SECRET: process.env.SESSION_SECRET || 'local-dev-secret-change-me',
  GITHUB_REPO: 'ymrnablkm/ymrnablkm.github.io',
  GITHUB_BRANCH: 'main',
  LINKCHECK_STORE: createLinkcheckStore({}),
};

const store = createLocalStore(env);

// 本地也走 D1 逻辑（Node 内置 SQLite），与线上 SQL 行为一致；
// 若当前 Node 不支持 node:sqlite，阅读数自动退回内存存储。
try {
  env.VIEWS_DB = await createLocalD1(path.join(root, '.data', 'views.db'));
  console.log('阅读数存储：本地 D1（.data/views.db）');
} catch (error) {
  console.warn('本地 D1 不可用，阅读数改用内存存储：', error.message);
}

// 下载与访问统计的共享实例必须在 VIEWS_DB 绑定之后再创建，
// 否则会拿到空 env 退化成内存存储，本地就无法验证真实统计链路。
env.DOWNLOADS_STORE = createDownloadsStore(env);
env.ANALYTICS_STORE = createAnalyticsStore(env);
console.log('下载统计存储：' + env.DOWNLOADS_STORE.kind + '｜访问统计存储：' + env.ANALYTICS_STORE.kind);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  return fs.readFile(filePath).then((buffer) => {
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(buffer);
  });
}

async function serveStatic(res, pathname) {
  const decoded = decodeURIComponent(pathname);
  const relative = decoded.replace(/^\/+/, '');
  const target = path.resolve(dist, relative);
  if (!target.startsWith(dist)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  const candidates = [];
  if (decoded === '/') candidates.push(path.join(dist, 'index.html'));
  else candidates.push(target, `${target}.html`, path.join(target, 'index.html'));
  for (const candidate of candidates) {
    try {
      const info = await fs.stat(candidate);
      if (info.isFile()) return sendFile(res, candidate);
    } catch {
      /* 继续尝试下一个候选路径 */
    }
  }
  // 后台 SPA 路由回退
  if (decoded.startsWith('/admin/app')) {
    try {
      return await sendFile(res, path.join(dist, 'admin/app/index.html'));
    } catch {
      /* 后台尚未构建 */
    }
  }
  if (decoded.startsWith('/admin')) {
    try {
      return await sendFile(res, path.join(dist, 'admin/index.html'));
    } catch {
      /* ignore */
    }
  }
  const notFound = path.join(dist, '404.html');
  try {
    await fs.access(notFound);
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(await fs.readFile(notFound));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || `127.0.0.1:${port}`}`);

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    try {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) value.forEach((item) => headers.append(key, item));
        else if (value !== undefined) headers.set(key, String(value));
      }
      const body = await readBody(req);
      const request = new Request(url.toString(), { method: req.method, headers, body });
      const response = await handleApi(request, env, store);

      res.statusCode = response.status;
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() === 'set-cookie') return;
        res.setHeader(key, value);
      });
      const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
      if (cookies.length) res.setHeader('Set-Cookie', cookies);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: error.message }));
    }
    return;
  }

  if (url.pathname === '/admin') {
    res.writeHead(302, { Location: '/admin/app/' });
    res.end();
    return;
  }

  serveStatic(res, url.pathname).catch((error) => {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`本地服务器错误：${error.message}`);
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`本地联调服务器已启动：http://127.0.0.1:${port}`);
  console.log(`前台首页：http://127.0.0.1:${port}/`);
  console.log(`管理后台：http://127.0.0.1:${port}/admin/app/`);
});
