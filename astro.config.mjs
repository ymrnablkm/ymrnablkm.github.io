import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import sitemap from '@astrojs/sitemap';
import { imageSrcsetIntegration } from './src/integrations/image-srcset.mjs';

// 临时关闭的板块：分类页仅展示维护提示，不进入 Sitemap（目前无关闭板块）
const CLOSED_CATEGORY_SLUGS = [];

export default defineConfig({
  site: 'https://ymrnablkm.github.io',
  integrations: [
    sitemap({
      // 草稿不会生成页面；这里再排除后台/统计相关非内容路由与关闭板块的分类页
      filter: (page) => {
        if (page.includes('/admin') || page.includes('/download-manifest') || page.includes('/hot-manifest')) return false;
        // R18 专区不进入 Sitemap
        if (page.includes('/r18')) return false;
        const decoded = decodeURIComponent(page);
        return !CLOSED_CATEGORY_SLUGS.some((slug) => decoded.includes(`/category/${slug}`));
      },
    }),
    imageSrcsetIntegration(),
  ],
  vite: {
    plugins: [tailwindcss()],
    build: {
      cssMinify: true,
      minify: true,
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks: undefined,
        },
      },
    },
  },
  output: 'static',
  build: {
    inlineStylesheets: 'auto',
  },
  compressHTML: true,
  prefetch: {
    prefetchAll: true,
    defaultStrategy: 'viewport',
  },
  image: {
    remotePatterns: [{ protocol: 'https' }],
  },
});