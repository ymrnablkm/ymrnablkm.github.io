import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

// 兼容手工编辑时把日期/数字写成非字符串的情况，避免整站构建失败
const optionalText = z.preprocess((value) => {
  if (value === null || value === undefined || value === '') return undefined;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}, z.string().optional());

const downloadSchema = z.object({
  name: z.coerce.string(),
  channel: optionalText,
  updated: optionalText,
  summary: optionalText,
  url: z.coerce.string(),
  code: optionalText,
  password: optionalText,
  instructions: optionalText,
  buttonText: optionalText,
  visible: z.boolean().default(true),
});

const postSchema = z.object({
    title: z.string(),
    date: z.coerce.date(),
    description: z.string().optional(),
    cover: z.string().optional(),
    subtitle: z.string().optional(),
    category: z.string().optional(),
    tags: z.array(z.string()).default([]),
    featured: z.boolean().default(false),
    // 旧字段：保留以兼容历史文章，未设置新字段时按原行为（首页+分类同时置顶）处理
    pinned: z.boolean().optional(),
    pinnedHome: z.boolean().optional(),
    pinnedCategory: z.boolean().optional(),
    hotPinned: z.boolean().default(false),
    // 资源状态（后台管理，前台可按开关展示提示）
    status: z.enum(['normal', 'paused', 'invalid', 'expired']).default('normal'),
    statusNote: z.string().optional(),
    showStatusNotice: z.boolean().default(true),
    // 定时发布时间（北京时间，格式 YYYY-MM-DDTHH:mm），到点后由 GitHub Actions 自动发布
    scheduledAt: optionalText,
    draft: z.boolean().default(false),
    // 已下架：已发布过但主动隐藏，前台不展示，内容与统计保留
    offline: z.boolean().default(false),
    seoTitle: z.string().optional(),
    seoDescription: z.string().optional(),
    keywords: z.array(z.string()).default([]),
    resources: z.array(downloadSchema).default([]),
});

const posts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './content/posts' }),
  schema: postSchema,
});

// R18 专区：独立目录，普通文章集合不会读到，前台首页/分类/搜索也不会加载
const r18 = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './content/r18' }),
  schema: postSchema,
});

const pages = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './content/pages' }),
  schema: z.object({
    title: z.string(),
    date: z.coerce.date().optional(),
    updated: z.coerce.date().optional(),
    description: z.string().optional(),
    seoTitle: z.string().optional(),
    seoDescription: z.string().optional(),
    keywords: z.array(z.string()).default([]),
    showInNav: z.boolean().default(false),
    draft: z.boolean().default(false),
    order: z.number().default(0),
  }),
});

export const collections = { posts, r18, pages };
