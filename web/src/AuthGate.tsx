import React, { useEffect, useMemo, useState } from 'react';
import { App } from '../../artifact-riso/src/App.tsx';
import { serverBackend } from '../../artifact-riso/src/backend.ts';
import type { AuthControls } from '../../artifact/src/components/Settings.tsx';

interface AuthUser {
  id: string;
  username: string;
}

type Mode = 'login' | 'register';

export function AuthGate() {
  const [status, setStatus] = useState<'loading' | 'single' | 'guest' | 'authed'>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
        const body = (await res.json().catch(() => ({}))) as { authRequired?: boolean; user?: AuthUser | null };
        if (!live) return;
        if (!body.authRequired) {
          setStatus('single');
        } else if (body.user) {
          setUser(body.user);
          setStatus('authed');
        } else {
          setStatus('guest');
        }
      } catch {
        if (live) setStatus('single');
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const backend = useMemo(
    () =>
      serverBackend({
        onUnauthorized: () => {
          setUser(null);
          setStatus((s) => (s === 'authed' ? 'guest' : s));
        },
      }),
    [],
  );

  const authControls: AuthControls | undefined = useMemo(() => {
    if (!user) return undefined;
    return {
      username: user.username,
      changePassword: async (oldPassword, newPassword) => {
        const res = await fetch('/api/auth/password', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ oldPassword, newPassword }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return res.ok ? null : (body.error ?? `HTTP ${res.status}`);
      },
      logout: async () => {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
        setUser(null);
        setPassword('');
        setPassword2('');
        setError(null);
        setStatus('guest');
      },
    };
  }, [user]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'register') {
      if (!inviteCode.trim()) return setError('请填写邀请码');
      if (password.length < 6) return setError('密码至少需要 6 位');
      if (password !== password2) return setError('两次输入的密码不一致');
    }
    setBusy(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const payload = mode === 'login' ? { username, password } : { username, password, inviteCode };
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as { user?: AuthUser; error?: string };
      if (!res.ok || !body.user) {
        setError(body.error ?? `请求失败（HTTP ${res.status}）`);
        return;
      }
      setUser(body.user);
      setPassword('');
      setPassword2('');
      setInviteCode('');
      setStatus('authed');
    } catch {
      setError('连不上服务器，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  if (status === 'single') return <App backend={backend} />;
  if (status === 'authed' && user) return <App key={user.id} backend={backend} auth={authControls} />;

  return (
    <div className="press" style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', padding: '24px 16px' }}>
      <span className="crop tl" />
      <span className="crop tr" />
      <span className="crop bl" />
      <span className="crop br" />
      <div
        className="card"
        style={{
          position: 'relative',
          zIndex: 2,
          width: 'min(440px, 100%)',
          maxHeight: 'none',
          border: '2.5px solid var(--k)',
          boxShadow: '7px 7px 0 var(--k)',
          background: 'var(--paper)',
          padding: '26px 24px 22px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
          <div className="logo" style={{ fontSize: 52 }} aria-label="ClassFlow">
            <span className="l1">CLASSFLOW</span>
            <span className="l2" aria-hidden="true">
              CLASSFLOW
            </span>
          </div>
          <div className="kicker">IB × SAT 学生周报 · 云端独立空间</div>
          <div className="colorbar" aria-hidden="true" style={{ width: '100%', height: 10 }}>
            {['var(--yellow)', 'var(--orange)', 'var(--green)', 'var(--blue)', 'var(--violet)', 'var(--pink)', 'var(--k)'].map((c) => (
              <i key={c} style={{ background: c }} />
            ))}
          </div>
        </div>

        {status === 'loading' ? (
          <div className="note" style={{ textAlign: 'center', padding: '18px 0' }}>
            正在检查登录状态…
          </div>
        ) : (
          <>
            <div className="ctabs" role="tablist" style={{ marginBottom: 14 }}>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                className={`ctab${mode === 'login' ? ' on' : ''}`}
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
              >
                登录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                className={`ctab${mode === 'register' ? ' on' : ''}`}
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
              >
                邀请码注册
              </button>
            </div>

            <form onSubmit={(e) => void submit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {mode === 'register' && (
                <label className="field">
                  邀请码
                  <input
                    id="auth-invite"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="向同学索取注册邀请码"
                    autoComplete="off"
                    required
                  />
                </label>
              )}
              <label className="field">
                用户名
                <input
                  id="auth-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={mode === 'register' ? '2–24 个字符，支持中英文' : '输入你的用户名'}
                  autoComplete="username"
                  autoFocus
                  required
                />
              </label>
              <label className="field">
                密码
                <input
                  id="auth-pass"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? '至少 6 位' : '输入密码'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                />
              </label>
              {mode === 'register' && (
                <label className="field">
                  确认密码
                  <input
                    id="auth-pass2"
                    type="password"
                    value={password2}
                    onChange={(e) => setPassword2(e.target.value)}
                    placeholder="再输入一次密码"
                    autoComplete="new-password"
                    required
                  />
                </label>
              )}
              {error && <div className="warn" style={{ marginTop: 2 }}>⚠️ {error}</div>}
              <div className="actions" style={{ marginTop: 6 }}>
                <button type="submit" className="btn-ink solid" disabled={busy} style={{ width: '100%', padding: '10px 16px' }}>
                  {busy ? '处理中…' : mode === 'login' ? '进入我的周报' : '注册并创建独立空间'}
                </button>
              </div>
            </form>
            <div className="note" style={{ marginTop: 14 }}>
              每位同学拥有独立的课表、任务、成绩与 AI 额度，登录态自动保存 30 天；手机浏览器可「添加到主屏幕」作为 App 使用。
            </div>
          </>
        )}
      </div>
    </div>
  );
}
