import { getCollection } from 'astro:content';
import { isPostVisible } from '../lib/site';

// 提供给下载统计接口的校验清单：只包含“已发布且存在有效下载地址”的文章 slug
// 普通文章与 R18 文章都要计入下载统计，公告不在此列（公告没有下载资源也不参与统计）
export async function GET() {
  const [posts, r18Posts] = await Promise.all([getCollection('posts'), getCollection('r18')]);
  const slugs = [...posts, ...r18Posts]
    .filter(isPostVisible)
    .filter((post) => (post.data.resources || []).some((item) => item.visible && item.url))
    .map((post) => post.id);

  return new Response(JSON.stringify({ slugs }), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
