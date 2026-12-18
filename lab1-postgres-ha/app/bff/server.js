import express from 'express';
import pg from 'pg';

const { Pool } = pg;
const port = Number(process.env.PORT || 3000);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 3000,
  idleTimeoutMillis: 10000,
  max: 10,
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

app.get('/api/health', asyncRoute(async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT inet_server_addr()::text AS server_addr,
           pg_is_in_recovery() AS in_recovery,
           current_setting('server_version') AS version,
           current_database() AS database,
           (SELECT count(*)::int FROM items) AS item_count
  `);
  res.json({ status: 'ok', db: rows[0] });
}));

app.get('/api/items', asyncRoute(async (_req, res) => {
  const { rows } = await pool.query(
    'SELECT id, title, body, created_at FROM items ORDER BY id DESC'
  );
  res.json(rows);
}));

app.post('/api/items', asyncRoute(async (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!title || title.length > 200) {
    return res.status(400).json({ error: 'Title is required (1..200 chars)' });
  }
  if (body.length > 5000) {
    return res.status(400).json({ error: 'Body is too long (max 5000 chars)' });
  }
  const { rows } = await pool.query(
    'INSERT INTO items (title, body) VALUES ($1, $2) RETURNING id, title, body, created_at',
    [title, body]
  );
  res.status(201).json(rows[0]);
}));

app.delete('/api/items/:id', asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid id' });
  }
  const { rows } = await pool.query('DELETE FROM items WHERE id = $1 RETURNING id', [req.params.id]);
  if (rows.length === 0) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.status(204).end();
}));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(503).json({ error: 'Database is temporarily unavailable' });
});

app.listen(port, () => console.log(`lab1 bff listening on :${port}`));
