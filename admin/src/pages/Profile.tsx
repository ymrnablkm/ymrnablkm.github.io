import { useState } from 'react';
import { api } from '../api';
import { useData } from '../context';
import { MediaPicker } from '../components/MediaPicker';
import { Field, useToast } from '../components/ui';

export function ProfilePage() {
  const { data, refresh } = useData();
  const toast = useToast();
  const [profile, setProfile] = useState(() => ({
    avatar: data.site.profile?.avatar || '',
    name: data.site.profile?.name || '',
    bio: data.site.profile?.bio || '',
  }));
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);

  const save = async () => {
    if (!profile.name.trim()) {
      toast('请填写展示名称', 'error');
      return;
    }
    setBusy(true);
    try {
      const site = {
        ...data.site,
        profile: {
          avatar: profile.avatar.trim(),
          name: profile.name.trim(),
          bio: profile.bio.trim(),
        },
      };
      await api('site', { method: 'PUT', body: { site, sha: data.siteSha } });
      await refresh();
      toast('个人资料已保存并同步', 'success');
    } catch (error: any) {
      toast(error.message || '保存失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>个人资料</h2>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? '保存中…' : '保存资料'}
          </button>
        </div>
        <div className="card-body stack">
          <div className="alert">
            这里设置的头像、名称和简介会统一展示在网站前台与「我的」页面，所有访客看到相同资料。
            不需要注册、登录或访客账号。
          </div>
          <div className="grid-2">
            <Field label="展示名称 *" hint="留空时前台回退到网站名称">
              <input
                className="input"
                value={profile.name}
                placeholder={data.site.name}
                onChange={(event) => setProfile({ ...profile, name: event.target.value })}
              />
            </Field>
            <Field label="头像" hint="建议使用正方形透明背景图片">
              <div className="row">
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={profile.avatar}
                  placeholder="留空时使用网站 Logo"
                  onChange={(event) => setProfile({ ...profile, avatar: event.target.value })}
                />
                <button className="btn" onClick={() => setPicker(true)}>
                  选择图片
                </button>
                {profile.avatar && (
                  <button className="btn btn-danger" onClick={() => setProfile({ ...profile, avatar: '' })}>
                    移除
                  </button>
                )}
              </div>
            </Field>
          </div>
          <Field label="简介" hint="展示在「我的」页面顶部">
            <textarea
              className="textarea"
              value={profile.bio}
              placeholder={data.site.intro || data.site.description}
              onChange={(event) => setProfile({ ...profile, bio: event.target.value })}
            />
          </Field>

          <div className="profile-preview">
            <span className="profile-preview-avatar">
              {profile.avatar || data.site.logo ? (
                <img src={profile.avatar || data.site.logo} alt="" />
              ) : (
                (profile.name || data.site.name).slice(0, 1)
              )}
            </span>
            <span>
              <strong>{profile.name || data.site.name}</strong>
              <span className="muted" style={{ display: 'block' }}>
                {profile.bio || data.site.intro || data.site.description || '暂无简介'}
              </span>
            </span>
          </div>
        </div>
      </div>

      <MediaPicker
        open={picker}
        onClose={() => setPicker(false)}
        onPick={(urls) => {
          if (!urls[0]) return;
          setProfile({ ...profile, avatar: urls[0] });
          setPicker(false);
        }}
      />
    </div>
  );
}
