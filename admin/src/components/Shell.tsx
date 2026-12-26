import { useEffect, useState, type ReactNode } from 'react';
import { navigate } from './ui';

export const MENU: { path: string; label: string; icon: string; primary?: boolean }[] = [
  { path: '/', label: '仪表盘', icon: '📊', primary: true },
  { path: '/posts', label: '文章管理', icon: '📝', primary: true },
  { path: '/home', label: '首页管理', icon: '🖼', primary: true },
  { path: '/categories', label: '分类管理', icon: '🗂', primary: true },
  { path: '/announcements', label: '公告管理', icon: '📣', primary: true },
  { path: '/r18', label: 'R18 专区', icon: '🔞' },
  { path: '/profile', label: '个人资料', icon: '👤', primary: true },
  { path: '/analytics', label: '数据统计', icon: '📈', primary: true },
  { path: '/settings', label: '网站设置', icon: '⚙️', primary: true },
  { path: '/media', label: '媒体库', icon: '📷' },
  { path: '/resources', label: '资源管理', icon: '📦' },
  { path: '/downloads', label: '下载统计', icon: '📥' },
  { path: '/linkcheck', label: '链接检测', icon: '🔗' },
  { path: '/backup', label: '数据备份', icon: '💾' },
  { path: '/trash', label: '回收站', icon: '🗑' },
  { path: '/history', label: '版本管理', icon: '🕘' },
  { path: '/pages', label: '页面管理', icon: '📄' },
  { path: '/tags', label: '标签管理', icon: '🏷' },
  { path: '/nav', label: '导航管理', icon: '🧭' },
  { path: '/status', label: '系统状态', icon: '📡' },
  { path: '/account', label: '账号与安全', icon: '🔐' },
];

export function isActive(route: string, path: string) {
  if (path === '/') return route === '/' || route === '';
  return route === path || route.startsWith(`${path}/`);
}

export function Shell({
  route,
  title,
  me,
  onLogout,
  children,
}: {
  route: string;
  title: string;
  me: { login: string; name: string; avatar: string };
  onLogout: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const primary = MENU.filter((item) => item.primary);
  const more = MENU.filter((item) => !item.primary);

  useEffect(() => {
    setOpen(false);
  }, [route]);

  return (
    <div className="shell">
      {open && <div className="sidebar-mask" onClick={() => setOpen(false)} />}
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <span className="badge-logo">⌘</span>
          <span>网站管理中心</span>
        </div>
        <nav className="sidebar-nav">
          {primary.map((item) => (
            <button
              key={item.path}
              className={`sidebar-item ${isActive(route, item.path) ? 'active' : ''}`}
              onClick={() => {
                navigate(item.path);
                setOpen(false);
              }}
            >
              <span className="icon">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
          <div className="sidebar-group">更多工具</div>
          {more.map((item) => (
            <button
              key={item.path}
              className={`sidebar-item sidebar-item-sub ${isActive(route, item.path) ? 'active' : ''}`}
              onClick={() => {
                navigate(item.path);
                setOpen(false);
              }}
            >
              <span className="icon">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div style={{ marginBottom: 6 }}>{me.name || me.login}</div>
          <button className="link-btn" style={{ color: 'rgba(255,255,255,0.5)' }} onClick={onLogout}>
            退出登录
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="menu-toggle" onClick={() => setOpen(true)} aria-label="打开菜单">
            ☰
          </button>
          <div className="topbar-title">{title}</div>
          <a className="btn btn-sm" href="/" target="_blank" rel="noreferrer">
            查看网站 ↗
          </a>
          <div className="avatar" title={me.name || me.login}>
            {me.avatar ? <img src={me.avatar} alt={me.login} /> : (me.name || me.login || 'A').slice(0, 1)}
          </div>
        </header>
        <div className="content">{children}</div>
      </div>
    </div>
  );
}
