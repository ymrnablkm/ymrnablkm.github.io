import siteData from '../../content/site.json';
import categoriesData from '../../content/categories.json';
import tagsData from '../../content/tags.json';
import navData from '../../content/nav.json';
import homeData from '../../content/home.json';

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
  modules: HomeModule[];
  footer?: string;
  categories?: string[];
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
  seo: {
    title: rawSite.seo?.title || rawSite.name || 'Aether Yard',
    description: rawSite.seo?.description || rawSite.description || '',
    keywords: Array.isArray(rawSite.seo?.keywords) ? rawSite.seo!.keywords : [],
    ogImage: rawSite.seo?.ogImage || '',
  },
};

export const allCategories: Category[] = Array.isArray(categoriesData) ? (categoriesData as Category[]) : [];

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

// 只在所属板块内展示的分类：其文章不出现在首页、全部文章、搜索、标签、热门排行与订阅
export const ISOLATED_CATEGORY_SLUGS: string[] = ['老司机'];

export function isCategoryIsolated(slug?: string | null) {
  return Boolean(slug) && ISOLATED_CATEGORY_SLUGS.includes(String(slug));
}

// 前台可见且允许出现在板块外列表的文章
export function isPostListed(post: VisiblePost) {
  return isPostVisible(post) && !isCategoryIsolated(post.data.category);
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

// 需要首次访问年龄与法律合规提示的分类（按真实分类 slug 判断，不匹配页面文字）
export const AGE_GATE_CATEGORY_SLUGS: string[] = ['老司机'];

export function isAgeGateCategory(slug?: string | null) {
  return Boolean(slug) && AGE_GATE_CATEGORY_SLUGS.includes(String(slug));
}

export const categories: Category[] = allCategories
  .filter((item) => item.visible)
  .sort((a, b) => a.order - b.order);

export const tags: Tag[] = Array.isArray(tagsData) ? (tagsData as Tag[]) : [];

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
  categories: Array.isArray(rawHome.categories) ? rawHome.categories : [],
  footer: typeof rawHome.footer === 'string' ? rawHome.footer : '',
  modules: Array.isArray(rawHome.modules)
    ? rawHome.modules
    : [
        { id: 'latest', type: 'latest', title: '最新发布', visible: true, limit: 12 },
        { id: 'categories', type: 'categories', title: '内容分类', visible: true },
      ],
};

export function categoryBySlug(slug: string) {
  return allCategories.find((item) => item.slug === slug);
}

export function tagBySlug(slug: string) {
  return tags.find((item) => item.slug === slug);
}

export function navChildren(parentId: string) {
  return navAll
    .filter((item) => item.visible && item.parent === parentId)
    .sort((a, b) => a.order - b.order);
}
