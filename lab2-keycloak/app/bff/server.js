import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import { SignJWT, jwtVerify, createRemoteJWKSet } from 'jose';

const { Pool } = pg;
const port = Number(process.env.PORT || 3000);
const PUBLIC_BASE = process.env.PUBLIC_BASE_URL || 'http://localhost:8080';
const INTERNAL_BASE = process.env.INTERNAL_BASE_URL || 'http://frontend';
const REALM = process.env.OIDC_REALM || 'pcis';
const CLIENT_ID = process.env.OIDC_CLIENT_ID || 'pcis-web';
const CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET || 'pcis-web-secret';
const SESSION_SECRET = new TextEncoder().encode(
  process.env.SESSION_SECRET || 'lab2-session-secret-change-me-32bytes-minimum'
);
const REDIRECT_URI = `${PUBLIC_BASE}/api/auth/callback`;
const ISSUER = `${PUBLIC_BASE}/realms/${REALM}`;
const AUTH_ENDPOINT = `${PUBLIC_BASE}/realms/${REALM}/protocol/openid-connect/auth`;
const LOGOUT_ENDPOINT = `${PUBLIC_BASE}/realms/${REALM}/protocol/openid-connect/logout`;
const TOKEN_ENDPOINT = `${INTERNAL_BASE}/realms/${REALM}/protocol/openid-connect/token`;
const JWKS = createRemoteJWKSet(
  new URL(`${INTERNAL_BASE}/realms/${REALM}/protocol/openid-connect/certs`)
);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 3000,
  idleTimeoutMillis: 10000,
  max: 10,
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.COOKIE_SECURE === 'true',
};

function pkcePair() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function signToken(payload, expiresIn) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(SESSION_SECRET);
}

async function loadUserFromSession(req) {
  const token = req.cookies?.session;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, SESSION_SECRET, { algorithms: ['HS256'] });
    const id = Number(payload.sub);
    if (!Number.isInteger(id)) return null;
    const { rows } = await pool.query(
      'SELECT id, kc_sub, username, email, roles FROM users WHERE id = $1',
      [id]
    );
    return rows[0] || null;
  } catch {
    return null;
  }
}

const requireAuth = asyncRoute(async (req, res, next) => {
  const user = await loadUserFromSession(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  req.user = user;
  next();
});

function requireRole(role) {
  return (req, res, next) => {
    if (!Array.isArray(req.user.roles) || !req.user.roles.includes(role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

app.get('/api/health', asyncRoute(async (_req, res) => {
  const { rows } = await pool.query('SELECT 1 AS ok');
  res.json({ status: 'ok', db: rows[0].ok === 1 });
}));

app.get('/api/config', (_req, res) => {
  res.json({
    publicBaseUrl: PUBLIC_BASE,
    realm: REALM,
    clientId: CLIENT_ID,
    issuer: ISSUER,
  });
});

app.get('/api/auth/login', asyncRoute(async (_req, res) => {
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const { verifier, challenge } = pkcePair();
  const tmp = await signToken({ state, nonce, verifier, purpose: 'oauth' }, '10m');
  res.cookie('oauth_tmp', tmp, { ...cookieOptions, path: '/api/auth', maxAge: 10 * 60 * 1000 });

  const url = new URL(AUTH_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid profile email',
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  res.redirect(url.toString());
}));

app.get('/api/auth/callback', asyncRoute(async (req, res) => {
  const { code, state, error: oauthError } = req.query;
  res.clearCookie('oauth_tmp', { ...cookieOptions, path: '/api/auth' });
  if (oauthError) return res.redirect('/?auth_error=denied');
  if (typeof code !== 'string' || typeof state !== 'string') {
    return res.status(400).json({ error: 'Missing code or state' });
  }

  const tmpCookie = req.cookies?.oauth_tmp;
  if (!tmpCookie) return res.status(400).json({ error: 'OAuth state cookie is missing' });

  let tmp;
  try {
    const verified = await jwtVerify(tmpCookie, SESSION_SECRET, { algorithms: ['HS256'] });
    tmp = verified.payload;
  } catch {
    return res.status(400).json({ error: 'OAuth state cookie is invalid' });
  }
  if (tmp.purpose !== 'oauth' || tmp.state !== state) {
    return res.status(400).json({ error: 'OAuth state mismatch' });
  }

  const tokenRes = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      code_verifier: tmp.verifier,
    }),
  });
  if (!tokenRes.ok) {
    console.error('Token exchange failed:', tokenRes.status, await tokenRes.text());
    return res.redirect('/?auth_error=token_exchange');
  }
  const tokens = await tokenRes.json();

  let idToken;
  try {
    idToken = await jwtVerify(tokens.id_token, JWKS, {
      issuer: ISSUER,
      audience: CLIENT_ID,
    });
    if (idToken.payload.nonce !== tmp.nonce) throw new Error('Nonce mismatch');
    await jwtVerify(tokens.access_token, JWKS, { issuer: ISSUER });
  } catch (err) {
    console.error('Token validation failed:', err.message);
    return res.redirect('/?auth_error=invalid_token');
  }

  const accessPayload = JSON.parse(
    Buffer.from(tokens.access_token.split('.')[1], 'base64url').toString('utf8')
  );
  const roles = Array.isArray(accessPayload.realm_access?.roles)
    ? accessPayload.realm_access.roles.filter((r) => r === 'app-user' || r === 'app-admin')
    : [];
  const username = idToken.payload.preferred_username || accessPayload.preferred_username;
  const email = idToken.payload.email || null;
  const sub = idToken.payload.sub;

  const { rows } = await pool.query(
    `INSERT INTO users (kc_sub, username, email, roles, last_login_at)
     VALUES ($1, $2, $3, $4::jsonb, now())
     ON CONFLICT (kc_sub) DO UPDATE
       SET username = EXCLUDED.username,
           email = EXCLUDED.email,
           roles = EXCLUDED.roles,
           last_login_at = now()
     RETURNING id, username, email, roles`,
    [sub, username, email, JSON.stringify(roles)]
  );

  const session = await signToken(
    { sub: String(rows[0].id), username: rows[0].username, roles: rows[0].roles },
    '8h'
  );
  res.cookie('session', session, { ...cookieOptions, path: '/', maxAge: 8 * 60 * 60 * 1000 });
  res.cookie('id_token', tokens.id_token, { ...cookieOptions, path: '/api/auth', maxAge: 8 * 60 * 60 * 1000 });
  res.redirect('/');
}));

app.get('/api/auth/logout', (req, res) => {
  res.clearCookie('session', { ...cookieOptions, path: '/' });
  res.clearCookie('id_token', { ...cookieOptions, path: '/api/auth' });
  const url = new URL(LOGOUT_ENDPOINT);
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    post_logout_redirect_uri: `${PUBLIC_BASE}/`,
  });
  if (typeof req.cookies?.id_token === 'string') {
    params.set('id_token_hint', req.cookies.id_token);
  }
  url.search = params.toString();
  res.redirect(url.toString());
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({
    id: req.user.id,
    username: req.user.username,
    email: req.user.email,
    roles: req.user.roles,
  });
});

app.get('/api/notes', requireAuth, asyncRoute(async (req, res) => {
  const isAdmin = req.user.roles.includes('app-admin');
  const { rows } = await pool.query(
    `SELECT n.id, n.title, n.body, n.created_at, n.owner_id, u.username AS owner_username
       FROM notes n
       JOIN users u ON u.id = n.owner_id
      ${isAdmin ? '' : 'WHERE n.owner_id = $1'}
      ORDER BY n.id DESC`,
    isAdmin ? [] : [req.user.id]
  );
  res.json(rows);
}));

app.post('/api/notes', requireAuth, asyncRoute(async (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!title || title.length > 200) {
    return res.status(400).json({ error: 'Title is required (1..200 chars)' });
  }
  if (body.length > 5000) {
    return res.status(400).json({ error: 'Body is too long (max 5000 chars)' });
  }
  const { rows } = await pool.query(
    `INSERT INTO notes (owner_id, title, body)
     VALUES ($1, $2, $3)
     RETURNING id, owner_id, title, body, created_at`,
    [req.user.id, title, body]
  );
  res.status(201).json({ ...rows[0], owner_username: req.user.username });
}));

app.delete('/api/notes/:id', requireAuth, asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
  const { rows } = await pool.query('SELECT id, owner_id FROM notes WHERE id = $1', [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const note = rows[0];
  const isAdmin = req.user.roles.includes('app-admin');
  if (note.owner_id !== req.user.id && !isAdmin) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  await pool.query('DELETE FROM notes WHERE id = $1', [note.id]);
  res.status(204).end();
}));

app.get('/api/admin/users', requireAuth, requireRole('app-admin'), asyncRoute(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.username, u.email, u.roles, u.created_at, u.last_login_at,
            (SELECT count(*)::int FROM notes n WHERE n.owner_id = u.id) AS note_count
       FROM users u
      ORDER BY u.id`
  );
  res.json(rows);
}));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(503).json({ error: 'Service is temporarily unavailable' });
});

app.listen(port, () => console.log(`lab2 bff listening on :${port}`));
