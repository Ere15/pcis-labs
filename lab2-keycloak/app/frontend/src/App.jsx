import { useCallback, useEffect, useState } from 'react';

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || `HTTP ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return data;
}

function Login({ authError }) {
  return (
    <main className="login-wrap">
      <section className="login-card">
        <p className="eyebrow">ПСИС · Лабораторная работа №2</p>
        <h1>Вход через Keycloak</h1>
        <p className="muted">
          Приложение не хранит пароли: аутентификация проходит по OAuth 2.0 / OpenID Connect
          (Authorization Code + PKCE) через кластер из двух реплик Keycloak.
        </p>
        {authError && (
          <p className="error" role="alert">
            Не удалось завершить вход ({authError}). Попробуйте ещё раз.
          </p>
        )}
        <a className="primary-link" href="/api/auth/login">
          Войти через Keycloak
        </a>
        <div className="demo-users">
          <p className="label">Тестовые пользователи</p>
          <p>
            <code>alice</code> / <code>alice</code> — роль <code>app-user</code>
          </p>
          <p>
            <code>admin</code> / <code>admin</code> — роли <code>app-user</code>,{' '}
            <code>app-admin</code>
          </p>
        </div>
      </section>
    </main>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const [notes, setNotes] = useState([]);
  const [users, setUsers] = useState([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState(null);

  const authError = new URLSearchParams(window.location.search).get('auth_error');
  const isAdmin = Array.isArray(user?.roles) && user.roles.includes('app-admin');

  const loadNotes = useCallback(async () => {
    try {
      setNotes(await api('/api/notes'));
    } catch (e) {
      if (e.status === 401) setUser(null);
      else setError(e.message);
    }
  }, []);

  const loadAdmin = useCallback(async () => {
    if (!isAdmin) return;
    try {
      setUsers(await api('/api/admin/users'));
    } catch (e) {
      setError(e.message);
    }
  }, [isAdmin]);

  useEffect(() => {
    (async () => {
      try {
        const me = await api('/api/me');
        setUser(me);
      } catch {
        setUser(null);
      }
      try {
        setHealth(await api('/api/health'));
      } catch {
        setHealth(null);
      }
    })();
  }, []);

  useEffect(() => {
    if (!user) return;
    loadNotes();
    loadAdmin();
  }, [user, loadNotes, loadAdmin]);

  async function submit(e) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/notes', { method: 'POST', body: JSON.stringify({ title, body }) });
      setTitle('');
      setBody('');
      await loadNotes();
      await loadAdmin();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id) {
    setError('');
    try {
      await api(`/api/notes/${id}`, { method: 'DELETE' });
      await loadNotes();
      await loadAdmin();
    } catch (err) {
      setError(err.message);
    }
  }

  if (user === undefined) {
    return (
      <main className="login-wrap">
        <p className="muted">Проверка сессии…</p>
      </main>
    );
  }

  if (user === null) return <Login authError={authError} />;

  return (
    <div className="page">
      <header className="topbar">
        <div>
          <p className="eyebrow">ПСИС · Лабораторная работа №2</p>
          <h1>Заметки с авторизацией Keycloak</h1>
          <p className="muted">
            React + nginx → BFF (Node.js, OIDC confidential client) → PostgreSQL · Keycloak ×2
          </p>
        </div>
        <div className="session">
          <div className="avatar">{user.username.slice(0, 1).toUpperCase()}</div>
          <div>
            <strong>{user.username}</strong>
            <div className="roles">
              {(user.roles || []).map((r) => (
                <span key={r} className="badge">
                  {r}
                </span>
              ))}
            </div>
          </div>
          <a className="ghost-link" href="/api/auth/logout">
            Выйти
          </a>
        </div>
      </header>

      <div className="strip">
        <span className={`pill ${health?.db ? 'ok' : 'bad'}`}>
          <span className="dot" />
          {health?.db ? 'BFF и БД доступны' : 'Сервис недоступен'}
        </span>
        <span className="muted small">
          {isAdmin
            ? 'Режим администратора: видны все заметки и список пользователей'
            : 'Обычный пользователь: доступны только собственные заметки'}
        </span>
      </div>

      <main className="grid">
        <section className="panel">
          <h2>Новая заметка</h2>
          <form className="form" onSubmit={submit}>
            <label>
              Заголовок
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                placeholder="Что нужно запомнить"
                required
              />
            </label>
            <label>
              Текст
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={5000}
                rows={5}
                placeholder="Содержимое заметки"
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" disabled={busy || !title.trim()}>
              {busy ? 'Сохранение…' : 'Сохранить'}
            </button>
          </form>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{isAdmin ? 'Все заметки' : 'Мои заметки'}</h2>
            <button className="ghost" onClick={loadNotes}>
              Обновить
            </button>
          </div>
          {notes.length === 0 ? (
            <p className="empty">Заметок пока нет.</p>
          ) : (
            <ul className="notes">
              {notes.map((note) => (
                <li key={note.id} className="note">
                  <div className="note-body">
                    <div className="note-title">
                      <h3>{note.title}</h3>
                      {isAdmin && <span className="owner">@{note.owner_username}</span>}
                    </div>
                    {note.body && <p>{note.body}</p>}
                    <time>{new Date(note.created_at).toLocaleString('ru-RU')}</time>
                  </div>
                  <button className="danger" onClick={() => remove(note.id)}>
                    Удалить
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {isAdmin && (
        <section className="panel users-panel">
          <h2>Пользователи, вошедшие в приложение</h2>
          <p className="muted small">
            Данные синхронизируются с Keycloak в момент входа. Пароли в приложении не хранятся.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Логин</th>
                  <th>Email</th>
                  <th>Роли</th>
                  <th>Заметок</th>
                  <th>Последний вход</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.id}</td>
                    <td>{u.username}</td>
                    <td>{u.email || '—'}</td>
                    <td>{(u.roles || []).join(', ') || '—'}</td>
                    <td>{u.note_count}</td>
                    <td>{new Date(u.last_login_at).toLocaleString('ru-RU')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <footer className="footer">
        Keycloak доступен по <code>/realms/</code> через тот же nginx, который балансирует запросы
        между <code>keycloak1</code> и <code>keycloak2</code>.
      </footer>
    </div>
  );
}
