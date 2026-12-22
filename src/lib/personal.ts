// 访客个人空间：收藏、浏览历史、公告已读、导入导出
// 全部数据只保存在当前浏览器 localStorage，不上传服务器、不引入账号系统。

export interface FavoriteEntry {
  slug: string;
  title: string;
  cover: string;
  description?: string;
  date: string;
  savedAt: number;
}

export interface HistoryEntry {
  slug: string;
  title: string;
  cover: string;
  description?: string;
  viewedAt: number;
}

export interface PersonalSettings {
  historyEnabled: boolean;
}

export interface PersonalBackup {
  app: 'AetherYard';
  version: 1;
  exportedAt: string;
  favorites: FavoriteEntry[];
  history: HistoryEntry[];
  settings: PersonalSettings;
}

const FAVORITES_KEY = 'ay_favorites_v1';
const HISTORY_KEY = 'ay_history_v1';
const SETTINGS_KEY = 'ay_personal_settings_v1';
const ANN_READ_KEY = 'ay_ann_read_v1';

export const FAVORITES_LIMIT = 200;
export const HISTORY_LIMIT = 100;

function readJson(key: string, fallback: unknown) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (error) {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    return false;
  }
}

function cleanText(value: unknown, max = 300) {
  return String(value || '').slice(0, max);
}

function cleanFavorite(input: any): FavoriteEntry | null {
  if (!input || typeof input !== 'object') return null;
  const slug = cleanText(input.slug, 200).trim();
  if (!slug) return null;
  return {
    slug,
    title: cleanText(input.title, 200),
    cover: cleanText(input.cover, 500),
    description: cleanText(input.description, 300),
    date: cleanText(input.date, 40),
    savedAt: Number(input.savedAt) || Date.now(),
  };
}

function cleanHistory(input: any): HistoryEntry | null {
  if (!input || typeof input !== 'object') return null;
  const slug = cleanText(input.slug, 200).trim();
  if (!slug) return null;
  return {
    slug,
    title: cleanText(input.title, 200),
    cover: cleanText(input.cover, 500),
    description: cleanText(input.description, 300),
    viewedAt: Number(input.viewedAt) || Date.now(),
  };
}

export function loadFavorites(): FavoriteEntry[] {
  const raw = readJson(FAVORITES_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map(cleanFavorite)
    .filter((item): item is FavoriteEntry => Boolean(item))
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    .slice(0, FAVORITES_LIMIT);
}

export function isFavorite(slug: string) {
  return loadFavorites().some((item) => item.slug === slug);
}

export function toggleFavorite(entry: Omit<FavoriteEntry, 'savedAt'>) {
  const list = loadFavorites();
  const index = list.findIndex((item) => item.slug === entry.slug);
  if (index !== -1) {
    list.splice(index, 1);
    writeJson(FAVORITES_KEY, list);
    return false;
  }
  list.unshift({ ...entry, savedAt: Date.now() });
  writeJson(FAVORITES_KEY, list.slice(0, FAVORITES_LIMIT));
  return true;
}

export function removeFavorite(slug: string) {
  writeJson(
    FAVORITES_KEY,
    loadFavorites().filter((item) => item.slug !== slug)
  );
}

export function clearFavorites() {
  writeJson(FAVORITES_KEY, []);
}

export function loadSettings(): PersonalSettings {
  const raw = readJson(SETTINGS_KEY, null) as Partial<PersonalSettings> | null;
  return { historyEnabled: raw ? raw.historyEnabled !== false : true };
}

export function setHistoryEnabled(enabled: boolean) {
  writeJson(SETTINGS_KEY, { ...loadSettings(), historyEnabled: Boolean(enabled) });
}

export function loadHistory(): HistoryEntry[] {
  const raw = readJson(HISTORY_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map(cleanHistory)
    .filter((item): item is HistoryEntry => Boolean(item))
    .sort((a, b) => (b.viewedAt || 0) - (a.viewedAt || 0))
    .slice(0, HISTORY_LIMIT);
}

export function recordHistory(entry: Omit<HistoryEntry, 'viewedAt'>) {
  if (!loadSettings().historyEnabled) return;
  const list = loadHistory().filter((item) => item.slug !== entry.slug);
  list.unshift({ ...entry, viewedAt: Date.now() });
  writeJson(HISTORY_KEY, list.slice(0, HISTORY_LIMIT));
}

export function removeHistory(slug: string) {
  writeJson(
    HISTORY_KEY,
    loadHistory().filter((item) => item.slug !== slug)
  );
}

export function clearHistory() {
  writeJson(HISTORY_KEY, []);
}

export function loadAnnouncementRead(): string[] {
  const raw = readJson(ANN_READ_KEY, []);
  return Array.isArray(raw) ? raw.map((item) => String(item)).filter(Boolean) : [];
}

export function markAnnouncementRead(id: string) {
  const list = loadAnnouncementRead();
  if (!list.includes(id)) {
    list.push(id);
    writeJson(ANN_READ_KEY, list.slice(-500));
  }
}

export function buildPersonalBackup(): PersonalBackup {
  return {
    app: 'AetherYard',
    version: 1,
    exportedAt: new Date().toISOString(),
    favorites: loadFavorites(),
    history: loadHistory(),
    settings: loadSettings(),
  };
}

export function personalBackupFileName(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `AetherYard-Personal-Backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

export interface ImportResult {
  favorites: number;
  history: number;
}

// 导入前完整校验，校验失败不写入任何数据
export function importPersonalBackup(raw: string, mode: 'merge' | 'replace'): ImportResult {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error('文件不是有效的 JSON 格式');
  }
  if (!data || typeof data !== 'object') throw new Error('文件内容不完整');
  if (data.app !== 'AetherYard') throw new Error('这不是 Aether Yard 的个人空间备份文件');
  const version = Number(data.version);
  if (!Number.isFinite(version) || version < 1 || version > 1) {
    throw new Error('备份文件版本不受支持');
  }
  if (!Array.isArray(data.favorites) || !Array.isArray(data.history)) {
    throw new Error('备份文件缺少收藏或浏览历史数据');
  }

  const favorites = data.favorites
    .map(cleanFavorite)
    .filter((item): item is FavoriteEntry => Boolean(item));
  const history = data.history
    .map(cleanHistory)
    .filter((item): item is HistoryEntry => Boolean(item));

  if (favorites.length !== data.favorites.length || history.length !== data.history.length) {
    throw new Error('备份文件中有无法识别的数据条目');
  }

  let nextFavorites: FavoriteEntry[];
  let nextHistory: HistoryEntry[];

  if (mode === 'replace') {
    nextFavorites = favorites.slice(0, FAVORITES_LIMIT);
    nextHistory = history.slice(0, HISTORY_LIMIT);
  } else {
    const favoriteMap = new Map(loadFavorites().map((item) => [item.slug, item]));
    favorites.forEach((item) => favoriteMap.set(item.slug, item));
    nextFavorites = Array.from(favoriteMap.values())
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
      .slice(0, FAVORITES_LIMIT);

    const historyMap = new Map(loadHistory().map((item) => [item.slug, item]));
    history.forEach((item) => historyMap.set(item.slug, item));
    nextHistory = Array.from(historyMap.values())
      .sort((a, b) => (b.viewedAt || 0) - (a.viewedAt || 0))
      .slice(0, HISTORY_LIMIT);
  }

  // 先全部写入成功后再返回；写入失败时恢复原数据，避免只导入一半
  const previousFavorites = loadFavorites();
  const previousHistory = loadHistory();
  const previousSettings = loadSettings();
  const okFavorites = writeJson(FAVORITES_KEY, nextFavorites);
  const okHistory = writeJson(HISTORY_KEY, nextHistory);
  const settings = data.settings && typeof data.settings === 'object' ? data.settings : null;
  const nextSettings = settings
    ? { historyEnabled: settings.historyEnabled !== false }
    : previousSettings;
  const okSettings = writeJson(SETTINGS_KEY, nextSettings);

  if (!okFavorites || !okHistory || !okSettings) {
    writeJson(FAVORITES_KEY, previousFavorites);
    writeJson(HISTORY_KEY, previousHistory);
    writeJson(SETTINGS_KEY, previousSettings);
    throw new Error('浏览器本地存储空间不足，导入未生效');
  }

  return { favorites: nextFavorites.length, history: nextHistory.length };
}
