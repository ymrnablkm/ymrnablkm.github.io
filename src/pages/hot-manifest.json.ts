import { getCollection } from 'astro:content';
import { isPostVisible } from '../lib/site';

// 提供给热门排行接口的文章清单：只包含前台可见文章（不含草稿/已下架/关闭板块），
// 用于判断「发布时间是否在最近 30 天内」以及展示标题。
export async function GET() {
  const posts = await getCollection('posts');
  const items = posts
    .filter(isPostVisible)
    .map((post) => ({
      slug: post.id,
      title: post.data.title,
      // 统一成 YYYY-MM-DD（前端写入的日期即北京时间）
      date: post.data.date.toISOString().slice(0, 10),
    }))
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));

  return new Response(JSON.stringify({ posts: items }), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
