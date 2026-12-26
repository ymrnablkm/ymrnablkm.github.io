import siteData from '../../content/site.json';
import categoriesData from '../../content/categories.json';
import categoryMapData from '../../content/category-map.json';
import tagsData from '../../content/tags.json';
import navData from '../../content/nav.json';
import homeData from '../../content/home.json';
import announcementsData from '../../content/announcements.json';

export interface Profile {
  avatar: string;
  name: string;
  bio: string;
}

export interface SiteSettings {
  name: string;
  subtitle: string;
  description: string;
  logo: string;
  logoDark?: string;
  icon?: string;
  domain: string;
  announcement?: string;
  intro?: string;
  footerText: string;
  copyright: string;
  contact: string;
  icp: string;
  defaultCover: string;
  social: { label: string; href: string }[];
  profile?: Profile;
  seo: {
    title: string;
    description: string;
    keywords: string[];
    ogImage?: string;
  };
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  parent?: string | null;
  icon: string;
  description: string;
  cover: string;
  order: number;
  visible: boolean;
  seoTitle?: string;
  seoDescription?: string;
}

export interface Tag {
  id: string;
  name: string;
  slug: string;
  description?: string;
}

export interface NavItem {
  id: string;
  label: string;
  href: string;
  external: boolean;
  order: number;
  visible: boolean;
  parent: string | null;
}

export interface HomeModule {
  id: string;
  type: string;
  title: string;
  visible: boolean;
  limit?: number;
  text?: string;
  links?: { label: string; href: string }[];
}

export interface HomeSettings {
  announcement: { text: string; link: string; visible: boolean };
  hero: { title: string; subtitle: string; image: string; visible: boolean };
  slides: { id: string; image: string; title: string; link: string; visible: boolean }[];
  featured: string[];
  /** 首页热门资源：手动排序或按最近 30 天有效浏览自动排序，最多 3 篇 */
  hot?: { mode: 'manual' | 'auto'; items: string[]; pinFirst: string };
  modules: HomeModule[];
  footer?: string;
  categories?: string[];
}

export interface Announcement {
  id: string;
  title: string;
  summary: string;
  body: string;
  date: string;
  type: 'notice' | 'update' | 'maintenance';
  status: 'draft' | 'published';
  order: number;
}

const rawSite = (siteData || {}) as Partial<SiteSettings>;

export const site: SiteSettings = {
  name: rawSite.name || 'Aether Yard',
  subtitle: rawSite.subtitle || '',
  description: rawSite.description || '',
  logo: rawSite.logo || '/favicon.svg',
  logoDark: rawSite.logoDark || rawSite.logo || '/favicon.svg',
  icon: rawSite.icon || rawSite.logo || '/favicon.ico',
  domain: rawSite.domain || '',
  announcement: rawSite.announcement || '',
  intro: rawSite.intro || '',
  footerText: rawSite.footerText || '',
  copyright: rawSite.copyright || 'All rights reserved.',
  contact: rawSite.contact || '',
  icp: rawSite.icp || '',
  defaultCover: rawSite.defaultCover || '',
  social: Array.isArray(rawSite.social) ? rawSite.social : [],
  profile: {
    avatar: rawSite.profile?.avatar || '',
    name: rawSite.profile?.name || '',
    bio: rawSite.profile?.bio || '',
  },
  seo: {
    title: rawSite.seo?.title || rawSite.name || 'Aether Yard',
    description: rawSite.seo?.description || rawSite.description || '',
    keywords: Array.isArray(rawSite.seo?.keywords) ? rawSite.seo!.keywords : [],
    ogImage: rawSite.seo?.ogImage || '',
  },
};

export const allCategories: Category[] = Array.isArray(categoriesData) ? (categoriesData as Category[]) : [];

// 旧分类 slug → 新分类 slug 的兼容映射（content/category-map.json）
// 只影响解析，不改写文章 frontmatter，保证旧文章 URL 与内容完全不变
const rawCategoryMap = (categoryMapData || {}) as { map?: Record<string, string> };
export const categoryAliases: Record<string, string> = rawCategoryMap.map || {};

export function resolveCategorySlug(slug?: string | null) {
  if (!slug) return '';
  return categoryAliases[String(slug)] || String(slug);
}

// 临时关闭的板块：保留分类入口并展示维护页，数据与文章全部保留但不在前台展示
// 目前没有关闭的板块；如需关闭，把分类 slug 填入数组即可
export const CLOSED_CATEGORY_SLUGS: string[] = [];

export function isCategoryClosed(slug?: string | null) {
  return Boolean(slug) && CLOSED_CATEGORY_SLUGS.includes(String(slug));
}

type VisiblePost = { data: { draft?: boolean; offline?: boolean; category?: string } };

// 前台可见文章：排除草稿、已下架以及已关闭板块内的文章
export function isPostVisible(post: VisiblePost) {
  return !post.data.draft && !post.data.offline && !isCategoryClosed(post.data.category);
}

// 前台可见且允许出现在板块外列表的文章（旧「老司机」隔离逻辑已废弃，此处保留统一入口）
export function isPostListed(post: VisiblePost) {
  return isPostVisible(post);
}

// 两个新置顶字段都未写入时，回退到旧 pinned 的行为
function hasPinFields(data: { pinnedHome?: boolean; pinnedCategory?: boolean }) {
  return data.pinnedHome !== undefined || data.pinnedCategory !== undefined;
}

// 全局置顶：影响首页、全部文章与搜索结果，不影响分类页排序
export function isPinnedGlobally(data: { pinned?: boolean; pinnedHome?: boolean; pinnedCategory?: boolean }) {
  return hasPinFields(data) ? Boolean(data.pinnedHome) : Boolean(data.pinned);
}

// 板块内置顶：只影响所属分类页内的排序
export function isPinnedInCategory(data: { pinned?: boolean; pinnedHome?: boolean; pinnedCategory?: boolean }) {
  return hasPinFields(data) ? Boolean(data.pinnedCategory) : Boolean(data.pinned);
}

// 需要首次访问年龄与法律合规提示的分类：旧「老司机」板块已下线，当前没有此类分类
export const AGE_GATE_CATEGORY_SLUGS: string[] = [];

export function isAgeGateCategory(slug?: string | null) {
  return Boolean(slug) && AGE_GATE_CATEGORY_SLUGS.includes(String(slug));
}

export const categories: Category[] = allCategories
  .filter((item) => item.visible)
  .sort((a, b) => a.order - b.order);

// 大分类（parent 为空）；子分类通过 childrenOf() 取
export const topCategories: Category[] = categories.filter((item) => !item.parent);

function normalizeParent(value?: string | null) {
  const parent = String(value || '').trim();
  return parent || null;
}

// 某个大分类下的子分类（按 id 或 slug 匹配父级）
export function childrenOf(parentIdOrSlug: string): Category[] {
  const key = resolveCategorySlug(parentIdOrSlug);
  return categories
    .filter((item) => {
      const parent = normalizeParent(item.parent);
      if (!parent) return false;
      return parent === parentIdOrSlug || parent === key;
    })
    .sort((a, b) => a.order - b.order);
}

// 分类页需要聚合的文章分类 slug：大分类包含其子分类
export function categoryScopeSlugs(category: Category): string[] {
  const children = childrenOf(category.slug);
  return [category.slug, ...children.map((item) => item.slug)];
}

// 旧 slug 列表（category-map.json 中指向该分类的键），用于保持旧链接可用
export function legacySlugsFor(slug: string): string[] {
  return Object.entries(categoryAliases)
    .filter(([, target]) => target === slug)
    .map(([legacy]) => legacy);
}

// 系统自动生成的「最新」入口：不是后台真实分类，不需要管理员创建
export const latestEntry = {
  id: 'latest',
  name: '最新',
  slug: 'latest',
  href: '/posts',
  icon: '🆕',
  description: '按发布时间从新到旧浏览全部已发布文章',
};

export const tags: Tag[] = Array.isArray(tagsData) ? (tagsData as Tag[]) : [];

// 站主资料：全站统一展示（未填写时回退到网站名称 / Logo / 简介）
export const profile: Profile = {
  avatar: site.profile?.avatar || site.logo,
  name: site.profile?.name || site.name,
  bio: site.profile?.bio || site.intro || site.description,
};

// 公告与普通文章完全分离：只读取 content/announcements.json 中已发布的内容
// 排序：发布日期倒序（最新在最上），同一天按 order 倒序（order 随新建递增）
export const announcements: Announcement[] = (Array.isArray(announcementsData) ? announcementsData : [])
  .filter((item) => item && item.status === 'published' && item.title)
  .sort((a, b) => {
    const dateDiff = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateDiff !== 0) return dateDiff;
    return (Number(b.order) || 0) - (Number(a.order) || 0);
  });

export function announcementById(id: string) {
  return announcements.find((item) => item.id === id);
}

export const navAll: NavItem[] = Array.isArray(navData) ? (navData as NavItem[]) : [];

export const nav: NavItem[] = navAll
  .filter((item) => item.visible && !item.parent)
  .sort((a, b) => a.order - b.order);

const rawHome = (homeData || {}) as Partial<HomeSettings>;

export const home: HomeSettings = {
  announcement: {
    text: rawHome.announcement?.text || '',
    link: rawHome.announcement?.link || '',
    visible: Boolean(rawHome.announcement?.visible),
  },
  hero: {
    title: rawHome.hero?.title || '',
    subtitle: rawHome.hero?.subtitle || '',
    image: rawHome.hero?.image || '',
    visible: rawHome.hero ? rawHome.hero.visible !== false : true,
  },
  slides: Array.isArray(rawHome.slides) ? rawHome.slides : [],
  featured: Array.isArray(rawHome.featured) ? rawHome.featured : [],
  hot: {
    mode: rawHome.hot?.mode === 'manual' ? 'manual' : 'auto',
    items: Array.isArray(rawHome.hot?.items) ? rawHome.hot.items : [],
    pinFirst: typeof rawHome.hot?.pinFirst === 'string' ? rawHome.hot.pinFirst : '',
  },
  categories: Array.isArray(rawHome.categories) ? rawHome.categories : [],
  footer: typeof rawHome.footer === 'string' ? rawHome.footer : '',
  modules: Array.isArray(rawHome.modules)
    ? rawHome.modules
    : [
        { id: 'latest', type: 'latest', title: '最新发布', visible: true, limit: 12 },
        { id: 'categories', type: 'categories', title: '内容分类', visible: true },
      ],
};

// 按 slug 查分类：优先精确匹配，其次按旧 slug 映射解析
export function categoryBySlug(slug: string) {
  if (!slug) return undefined;
  const resolved = resolveCategorySlug(slug);
  return allCategories.find((item) => item.slug === resolved || item.id === resolved);
}

// 查文章所属的大分类：子分类会返回其顶级父分类
export function topCategoryBySlug(slug: string) {
  const category = categoryBySlug(slug);
  if (!category?.parent) return category;
  return categoryBySlug(category.parent) || category;
}

export function tagBySlug(slug: string) {
  return tags.find((item) => item.slug === slug);
}

export function navChildren(parentId: string) {
  return navAll
    .filter((item) => item.visible && item.parent === parentId)
    .sort((a, b) => a.order - b.order);
}
