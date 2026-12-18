import { useCallback, useEffect, useState } from 'react';

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export default function App() {
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [items, setItems] = useState([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [h, list] = await Promise.all([api('/api/health'), api('/api/items')]);
      setHealth(h);
      setHealthError('');
      setItems(list);
    } catch (e) {
      setHealthError(e.message);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  async function submit(e) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/items', {
        method: 'POST',
        body: JSON.stringify({ title, body }),
      });
      setTitle('');
      setBody('');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id) {
    setError('');
    try {
      await api(`/api/items/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  const db = health?.db;

  return (
    <div className="page">
      <header className="header">
        <div>
          <p className="eyebrow">ПСИС · Лабораторная работа №1</p>
          <h1>Отказоустойчивый PostgreSQL</h1>
          <p className="subtitle">
            React + nginx + BFF → HAProxy → Patroni-кластер (3 узла) + etcd (3 узла)
          </p>
        </div>
        <div className={`status ${healthError ? 'down' : 'up'}`}>
          <span className="dot" />
          {healthError ? 'БД недоступна' : 'Кластер доступен'}
        </div>
      </header>

      <section className="cards">
        <article className="card">
          <p className="label">Текущий primary (через HAProxy)</p>
          <p className="value mono">{db?.server_addr || '—'}</p>
          <p className="hint">
            {db ? `PostgreSQL ${db.version}` : healthError || 'Проверка подключения…'}
          </p>
        </article>
        <article className="card">
          <p className="label">Режим узла</p>
          <p className="value">{db ? (db.in_recovery ? 'replica' : 'primary') : '—'}</p>
          <p className="hint">HAProxy направляет трафик только на лидера</p>
        </article>
        <article className="card">
          <p className="label">Записей в БД</p>
          <p className="value">{db?.item_count ?? '—'}</p>
          <p className="hint">База: {db?.database || 'appdb'}</p>
        </article>
      </section>

      <main className="grid">
        <section className="panel">
          <h2>Новая запись</h2>
          <form onSubmit={submit} className="form">
            <label>
              Заголовок
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                placeholder="Например, проверка отказоустойчивости"
                required
              />
            </label>
            <label>
              Текст
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={5000}
                rows={4}
                placeholder="Произвольное описание"
              />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button type="submit" disabled={busy || !title.trim()}>
              {busy ? 'Сохранение…' : 'Добавить'}
            </button>
          </form>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Записи</h2>
            <button className="ghost" onClick={load}>Обновить</button>
          </div>
          {items.length === 0 ? (
            <p className="empty">Пока нет записей. Добавьте первую.</p>
          ) : (
            <ul className="items">
              {items.map((item) => (
                <li key={item.id} className="item">
                  <div>
                    <h3>{item.title}</h3>
                    {item.body && <p>{item.body}</p>}
                    <time className="mono">
                      {new Date(item.created_at).toLocaleString('ru-RU')}
                    </time>
                  </div>
                  <button className="danger" onClick={() => remove(item.id)}>
                    Удалить
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      <footer className="footer">
        Попробуйте остановить узел-лидер: <code>docker compose stop patroniN</code> — через несколько
        секунд HAProxy переключит BFF на нового лидера, а данные сохранятся.
      </footer>
    </div>
  );
}
