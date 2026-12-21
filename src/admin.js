// Cruising for Change board admin (cruisingforchange.org/admin).
//
// Sign-in reuses the parrotheadscruise.com admin accounts: same email, same password, checked against the
// `users` table in the shared D1 database. Only people listed in `cfc_admins` (by user id) get in, so the
// allowlist lives in the database and never in this public repository.
//
// Read only: `donations` and `shop_orders` belong to the parrotheadscruise.com Worker. This file never writes them.
// Owned here: cfc_admins, cfc_sessions, cfc_expenses, cfc_documents, and the files in the DOCS bucket.

const COOKIE = 'cfc_session';
const SESSION_DAYS = 30;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const enc = new TextEncoder();

export const CATEGORIES = [
  'Filing and registration fees',
  'Merchandise for resale',
  'Website and technology',
  'Bank and card fees',
  'Printing and postage',
  'Charitable grants and gifts',
  'Event costs',
  'Insurance',
  'Professional fees',
  'Other',
];
export const PAID_HOW = ['Charity account', 'Paid by a board member as a gift', 'Paid by a board member, to be repaid'];
export const FOLDERS = ['Legal and filings', 'Board', 'Receipts and bank'];
// Gifts entered by hand (anything that did not come through the Donate page and Stripe).
export const GIFT_METHODS = ['Check', 'Cash', 'Zelle, Venmo or PayPal', 'Bank transfer', 'Card (not through the website)', 'In-kind (goods or services)', 'Other'];
export const INKIND = GIFT_METHODS[5];

// ---------- helpers ----------
function json(obj, status = 200, headers) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers || {}),
  });
}
function hex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function sha256Hex(s) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
// Same PBKDF2 scheme as the parrotheadscruise.com admin (src/util.js there), so the same password works.
async function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('pbkdf2$')) return false;
  const [, iter, saltB64, hashB64] = stored.split('$');
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: b64ToBytes(saltB64), iterations: parseInt(iter, 10), hash: 'SHA-256' }, key, 256)
  );
  const a = bytesToB64(bits);
  if (a.length !== hashB64.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ hashB64.charCodeAt(i);
  return diff === 0;
}
const DUMMY_HASH = 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

function cookies(request) {
  const out = {};
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionCookie(value, maxAge) {
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function centsFrom(v) {
  const s = String(v == null ? '' : v).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100);
}
function clean(v, max = 300) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
}
function isDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T12:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s; // refuses Feb 30 and the like
}
function yearRange(year) {
  const y = parseInt(year, 10);
  if (!(y >= 2020 && y <= 2100)) return null;
  return { y, from: Date.UTC(y, 0, 1), to: Date.UTC(y + 1, 0, 1) };
}
function safeName(name) {
  const n = String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 140);
  return n || 'file';
}
function csv(rows) {
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    const t = /^[=+\-@]/.test(s) ? "'" + s : s; // keep spreadsheet formulas from running
    return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
function csvResponse(name, rows) {
  return new Response(csv(rows), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' },
  });
}
const money = (c) => (c / 100).toFixed(2);
const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');

// ---------- schema ----------
let schemaReady = false;
export async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS cfc_admins (user_id TEXT PRIMARY KEY, added_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS cfc_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS cfc_expenses (
        id TEXT PRIMARY KEY,
        spent_on TEXT NOT NULL,
        payee TEXT NOT NULL,
        category TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        paid_how TEXT NOT NULL,
        paid_by TEXT,
        note TEXT,
        receipt_key TEXT,
        receipt_name TEXT,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER
      )`,
      `CREATE TABLE IF NOT EXISTS cfc_gifts (
        id TEXT PRIMARY KEY,
        received_on TEXT NOT NULL,
        donor_name TEXT NOT NULL,
        donor_email TEXT,
        donor_phone TEXT,
        donor_address TEXT,
        amount_cents INTEGER NOT NULL,
        method TEXT NOT NULL,
        reference TEXT,
        inkind_desc TEXT,
        purpose TEXT,
        acknowledged_on TEXT,
        note TEXT,
        file_key TEXT,
        file_name TEXT,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER
      )`,
      `CREATE TABLE IF NOT EXISTS cfc_documents (
        id TEXT PRIMARY KEY,
        folder TEXT NOT NULL,
        title TEXT NOT NULL,
        file_key TEXT NOT NULL,
        file_name TEXT NOT NULL,
        content_type TEXT,
        size INTEGER NOT NULL DEFAULT 0,
        doc_date TEXT,
        note TEXT,
        uploaded_by TEXT,
        created_at INTEGER NOT NULL
      )`,
    ].map((s) => db.prepare(s))
  );
  schemaReady = true;
}

// ---------- auth ----------
async function currentAdmin(request, env) {
  const raw = cookies(request)[COOKIE];
  if (!raw) return null;
  const id = await sha256Hex(raw);
  const row = await env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.status, s.expires_at FROM cfc_sessions s
     JOIN users u ON u.id = s.user_id JOIN cfc_admins a ON a.user_id = u.id WHERE s.id = ?`
  ).bind(id).first();
  if (!row) return null;
  if (row.expires_at < Date.now() || row.status !== 'active') {
    await env.DB.prepare('DELETE FROM cfc_sessions WHERE id = ?').bind(id).run();
    return null;
  }
  return { id: row.id, name: row.name || row.email, email: row.email };
}

async function login(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  const email = clean(body.email, 200).toLowerCase();
  const password = String(body.password || '');
  const user = await env.DB.prepare('SELECT u.*, a.user_id AS allowed FROM users u LEFT JOIN cfc_admins a ON a.user_id = u.id WHERE lower(u.email) = ?')
    .bind(email).first();
  const ok = await verifyPassword(password, user && user.password_hash ? user.password_hash : DUMMY_HASH);
  if (!user || !user.password_hash || !ok) return json({ error: 'invalid_credentials' }, 401);
  if (!user.allowed || user.status !== 'active') return json({ error: 'not_board' }, 403);
  const raw = hex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.prepare('DELETE FROM cfc_sessions WHERE expires_at < ?').bind(now).run();
  await env.DB.prepare('INSERT INTO cfc_sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(raw), user.id, now, now + SESSION_DAYS * 86400000).run();
  return json({ user: { name: user.name || user.email } }, 200, { 'Set-Cookie': sessionCookie(raw, SESSION_DAYS * 86400) });
}

async function logout(request, env) {
  const raw = cookies(request)[COOKIE];
  if (raw) await env.DB.prepare('DELETE FROM cfc_sessions WHERE id = ?').bind(await sha256Hex(raw)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

// ---------- gifts and sales (read only) ----------
// A test row is one made with Stripe test keys, or by a test cabin (reservation numbers starting 999).
const GIFT_TEST = `(mode IS NULL OR mode <> 'live')`;
const ORDER_TEST = `(mode = 'test' OR res_number LIKE '999%')`;

// Every gift for the year in one shape: Stripe gifts from the Donate page (read only) and gifts entered here.
async function gifts(env, r, withTest) {
  const { results } = await env.DB.prepare(
    `SELECT id, created_at, paid_at, status, amount_cents, fee_cents, paid_cents, refunded_cents, refunded_at, name, email, note, mode
     FROM donations WHERE status IN ('paid','refunded') AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) < ?
     ${withTest ? '' : `AND NOT ${GIFT_TEST}`}`
  ).bind(r.from, r.to).all();
  const online = results.map((g) => {
    const received = g.paid_cents != null ? g.paid_cents : g.amount_cents + (g.fee_cents || 0);
    return {
      source: 'stripe',
      id: g.id,
      date: g.paid_at || g.created_at,
      received_on: day(g.paid_at || g.created_at),
      name: g.name,
      email: g.email,
      method: 'Card (Donate page)',
      amount_cents: g.amount_cents,
      fee_cents: g.fee_cents || 0,
      received_cents: received,
      refunded_cents: g.refunded_cents || 0,
      net_cents: received - (g.refunded_cents || 0),
      status: g.status,
      note: g.note,
      test: g.mode !== 'live',
    };
  });
  const { results: hand } = await env.DB.prepare(
    `SELECT * FROM cfc_gifts WHERE received_on >= ? AND received_on < ?`
  ).bind(`${r.y}-01-01`, `${r.y + 1}-01-01`).all();
  const entered = hand.map((g) => ({
    source: 'entered',
    id: g.id,
    date: Date.parse(g.received_on + 'T12:00:00Z'),
    received_on: g.received_on,
    name: g.donor_name,
    email: g.donor_email,
    phone: g.donor_phone,
    address: g.donor_address,
    method: g.method,
    reference: g.reference,
    inkind_desc: g.inkind_desc,
    purpose: g.purpose,
    acknowledged_on: g.acknowledged_on,
    amount_cents: g.amount_cents,
    fee_cents: 0,
    received_cents: g.amount_cents,
    refunded_cents: 0,
    net_cents: g.amount_cents,
    status: 'received',
    note: g.note,
    file_name: g.file_name,
    created_by: g.created_by,
    test: false,
  }));
  return online.concat(entered).sort((a, b) => b.date - a.date);
}

function readGift(form) {
  const g = {
    received_on: clean(form.get('received_on'), 10),
    donor_name: clean(form.get('donor_name'), 200),
    donor_email: clean(form.get('donor_email'), 200),
    donor_phone: clean(form.get('donor_phone'), 40),
    donor_address: clean(form.get('donor_address'), 400),
    amount_cents: centsFrom(form.get('amount')),
    method: clean(form.get('method'), 60),
    reference: clean(form.get('reference'), 120),
    inkind_desc: clean(form.get('inkind_desc'), 1000),
    purpose: clean(form.get('purpose'), 200),
    acknowledged_on: clean(form.get('acknowledged_on'), 10),
    note: clean(form.get('note'), 1000),
  };
  if (!isDate(g.received_on)) return { error: 'Enter the date the gift was received.' };
  if (!g.donor_name) return { error: 'Enter who gave it (or "Anonymous").' };
  if (g.amount_cents == null || g.amount_cents <= 0) return { error: 'Enter the amount, like 100.00. For goods or services, enter their fair value.' };
  if (!GIFT_METHODS.includes(g.method)) return { error: 'Pick how it was given.' };
  if (g.method === INKIND && !g.inkind_desc) return { error: 'Describe the goods or services that were given.' };
  if (g.acknowledged_on && !isDate(g.acknowledged_on)) return { error: 'The thank-you date does not look right.' };
  if (g.donor_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(g.donor_email)) return { error: 'That email does not look right.' };
  return { g };
}

async function saveGift(request, env, admin) {
  const form = await request.formData();
  const { g, error } = readGift(form);
  if (error) return json({ error }, 400);
  let up;
  try {
    up = await putFile(env, 'gifts', form.get('file'));
  } catch {
    return json({ error: 'That file is over 25 MB.' }, 400);
  }
  const cols = ['received_on', 'donor_name', 'donor_email', 'donor_phone', 'donor_address', 'amount_cents', 'method', 'reference', 'inkind_desc', 'purpose', 'acknowledged_on', 'note'];
  const vals = cols.map((c) => (g[c] === '' ? null : g[c]));
  const id = clean(form.get('id'), 60);
  const now = Date.now();
  if (id) {
    const old = await env.DB.prepare('SELECT file_key FROM cfc_gifts WHERE id = ?').bind(id).first();
    if (!old) return json({ error: 'That gift is gone.' }, 404);
    await env.DB.prepare(
      `UPDATE cfc_gifts SET ${cols.map((c) => c + '=?').join(', ')}, updated_at=? ${up ? ', file_key=?, file_name=?' : ''} WHERE id=?`
    ).bind(...vals, now, ...(up ? [up.key, up.name] : []), id).run();
    if (up && old.file_key) await env.DOCS.delete(old.file_key);
    return json({ ok: true, id });
  }
  const newId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO cfc_gifts (id, ${cols.join(', ')}, file_key, file_name, created_by, created_at) VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?, ?, ?)`
  ).bind(newId, ...vals, up ? up.key : null, up ? up.name : null, admin.name, now).run();
  return json({ ok: true, id: newId });
}

async function deleteGift(request, env) {
  const { id } = await request.json().catch(() => ({}));
  const row = await env.DB.prepare('SELECT file_key FROM cfc_gifts WHERE id = ?').bind(String(id || '')).first();
  if (!row) return json({ error: 'not_found' }, 404);
  await env.DB.prepare('DELETE FROM cfc_gifts WHERE id = ?').bind(id).run();
  if (row.file_key) await env.DOCS.delete(row.file_key);
  return json({ ok: true });
}

function orderLines(items) {
  try {
    const lines = JSON.parse(items || '[]');
    return lines.map((l) => `${l.qty || 1} x ${l.name}`).join('; ');
  } catch {
    return '';
  }
}

async function orders(env, r, withTest) {
  const { results } = await env.DB.prepare(
    `SELECT id, created_at, paid_at, status, mode, res_number, name, email, items, items_cents, shipping_cents, tax_cents, total_cents,
            paid_cents, refunded_cents, delivery, ship_to, handed_out_at, shipped_at
     FROM shop_orders WHERE status IN ('paid','refunded','reserved') AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) < ?
     ${withTest ? '' : `AND NOT ${ORDER_TEST}`} ORDER BY COALESCE(paid_at, created_at) DESC`
  ).bind(r.from, r.to).all();
  return results.map((o) => {
    let state = '';
    try {
      state = (JSON.parse(o.ship_to || '{}').state || '').toUpperCase();
    } catch {}
    return {
      id: o.id,
      date: o.paid_at || o.created_at,
      status: o.status,
      paid: o.status === 'paid' || o.status === 'refunded',
      test: o.mode === 'test' || String(o.res_number || '').startsWith('999'),
      name: o.name,
      email: o.email,
      res_number: o.res_number,
      lines: orderLines(o.items),
      delivery: o.delivery,
      ship_state: state,
      items_cents: o.items_cents || 0,
      shipping_cents: o.shipping_cents || 0,
      tax_cents: o.tax_cents || 0,
      total_cents: o.total_cents || 0,
      paid_cents: o.paid_cents,
      refunded_cents: o.refunded_cents || 0,
      handed_out: !!o.handed_out_at,
      shipped: !!o.shipped_at,
    };
  });
}

// Monthly figures for the Florida sales tax return (DR-15), from PAID orders by the month they were paid.
// Florida sales are pickup orders plus orders shipped to a Florida address; out of state shipments are exempt.
function taxMonths(list) {
  const m = {};
  for (const o of list) {
    if (!o.paid) continue;
    const k = new Date(o.date).toISOString().slice(0, 7);
    const row = (m[k] = m[k] || { month: k, gross_cents: 0, exempt_cents: 0, taxable_cents: 0, tax_cents: 0, refunded_cents: 0, orders: 0 });
    const gross = o.items_cents + o.shipping_cents;
    const florida = o.delivery !== 'ship' || o.ship_state === 'FL' || o.ship_state === 'FLORIDA';
    row.orders++;
    row.gross_cents += gross;
    if (o.tax_cents > 0 || florida) row.taxable_cents += gross;
    else row.exempt_cents += gross;
    row.tax_cents += o.tax_cents;
    row.refunded_cents += o.refunded_cents;
  }
  return Object.values(m).sort((a, b) => (a.month < b.month ? 1 : -1));
}

// ---------- expenses ----------
async function listExpenses(env, r) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM cfc_expenses WHERE spent_on >= ? AND spent_on < ? ORDER BY spent_on DESC, created_at DESC`
  ).bind(`${r.y}-01-01`, `${r.y + 1}-01-01`).all();
  return results;
}

function readExpense(form) {
  const e = {
    spent_on: clean(form.get('spent_on'), 10),
    payee: clean(form.get('payee'), 200),
    category: clean(form.get('category'), 80),
    amount_cents: centsFrom(form.get('amount')),
    paid_how: clean(form.get('paid_how'), 80),
    paid_by: clean(form.get('paid_by'), 120),
    note: clean(form.get('note'), 1000),
  };
  if (!isDate(e.spent_on)) return { error: 'Enter the date it was paid.' };
  if (!e.payee) return { error: 'Enter who was paid.' };
  if (!CATEGORIES.includes(e.category)) return { error: 'Pick a category.' };
  if (e.amount_cents == null || e.amount_cents <= 0) return { error: 'Enter the amount, like 70.00.' };
  if (!PAID_HOW.includes(e.paid_how)) return { error: 'Pick how it was paid.' };
  if (e.paid_how !== PAID_HOW[0] && !e.paid_by) return { error: 'Enter which board member paid it.' };
  if (e.paid_how === PAID_HOW[0]) e.paid_by = '';
  return { e };
}

async function putFile(env, prefix, file) {
  if (!file || typeof file === 'string' || !file.size) return null;
  if (file.size > MAX_FILE_BYTES) throw new Error('too_big');
  const name = safeName(file.name);
  const key = `${prefix}/${crypto.randomUUID()}/${name}`;
  await env.DOCS.put(key, file.stream(), { httpMetadata: { contentType: file.type || 'application/octet-stream' } });
  return { key, name, type: file.type || 'application/octet-stream', size: file.size };
}

async function saveExpense(request, env, admin) {
  const form = await request.formData();
  const { e, error } = readExpense(form);
  if (error) return json({ error }, 400);
  const id = clean(form.get('id'), 60);
  let up;
  try {
    up = await putFile(env, 'receipts', form.get('receipt'));
  } catch {
    return json({ error: 'That file is over 25 MB.' }, 400);
  }
  const now = Date.now();
  if (id) {
    const old = await env.DB.prepare('SELECT receipt_key FROM cfc_expenses WHERE id = ?').bind(id).first();
    if (!old) return json({ error: 'That expense is gone.' }, 404);
    await env.DB.prepare(
      `UPDATE cfc_expenses SET spent_on=?, payee=?, category=?, amount_cents=?, paid_how=?, paid_by=?, note=?, updated_at=?
       ${up ? ', receipt_key=?, receipt_name=?' : ''} WHERE id=?`
    ).bind(e.spent_on, e.payee, e.category, e.amount_cents, e.paid_how, e.paid_by, e.note, now, ...(up ? [up.key, up.name] : []), id).run();
    if (up && old.receipt_key) await env.DOCS.delete(old.receipt_key);
    return json({ ok: true, id });
  }
  const newId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO cfc_expenses (id, spent_on, payee, category, amount_cents, paid_how, paid_by, note, receipt_key, receipt_name, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(newId, e.spent_on, e.payee, e.category, e.amount_cents, e.paid_how, e.paid_by, e.note, up ? up.key : null, up ? up.name : null, admin.name, now).run();
  return json({ ok: true, id: newId });
}

async function deleteExpense(request, env) {
  const { id } = await request.json().catch(() => ({}));
  const row = await env.DB.prepare('SELECT receipt_key FROM cfc_expenses WHERE id = ?').bind(String(id || '')).first();
  if (!row) return json({ error: 'not_found' }, 404);
  await env.DB.prepare('DELETE FROM cfc_expenses WHERE id = ?').bind(id).run();
  if (row.receipt_key) await env.DOCS.delete(row.receipt_key);
  return json({ ok: true });
}

// ---------- documents ----------
async function uploadDoc(request, env, admin) {
  const form = await request.formData();
  const folder = clean(form.get('folder'), 60);
  const file = form.get('file');
  if (!folder) return json({ error: 'Pick or name a folder.' }, 400);
  if (!file || typeof file === 'string' || !file.size) return json({ error: 'Choose a file to upload.' }, 400);
  const docDate = clean(form.get('doc_date'), 10);
  if (docDate && !isDate(docDate)) return json({ error: 'That date does not look right.' }, 400);
  let up;
  try {
    up = await putFile(env, 'documents', file);
  } catch {
    return json({ error: 'That file is over 25 MB.' }, 400);
  }
  const id = crypto.randomUUID();
  const title = clean(form.get('title'), 200) || up.name.replace(/\.[a-z0-9]{1,5}$/i, '');
  await env.DB.prepare(
    `INSERT INTO cfc_documents (id, folder, title, file_key, file_name, content_type, size, doc_date, note, uploaded_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(id, folder, title, up.key, up.name, up.type, up.size, docDate || null, clean(form.get('note'), 1000), admin.name, Date.now()).run();
  return json({ ok: true, id });
}

async function updateDoc(request, env) {
  const b = await request.json().catch(() => ({}));
  const folder = clean(b.folder, 60);
  const title = clean(b.title, 200);
  const docDate = clean(b.doc_date, 10);
  if (!folder || !title) return json({ error: 'A document needs a title and a folder.' }, 400);
  if (docDate && !isDate(docDate)) return json({ error: 'That date does not look right.' }, 400);
  const r = await env.DB.prepare('UPDATE cfc_documents SET folder=?, title=?, doc_date=?, note=? WHERE id=?')
    .bind(folder, title, docDate || null, clean(b.note, 1000), String(b.id || '')).run();
  if (!r.meta.changes) return json({ error: 'not_found' }, 404);
  return json({ ok: true });
}

async function deleteDoc(request, env) {
  const { id } = await request.json().catch(() => ({}));
  const row = await env.DB.prepare('SELECT file_key FROM cfc_documents WHERE id = ?').bind(String(id || '')).first();
  if (!row) return json({ error: 'not_found' }, 404);
  await env.DB.prepare('DELETE FROM cfc_documents WHERE id = ?').bind(id).run();
  await env.DOCS.delete(row.file_key);
  return json({ ok: true });
}

// Streams a stored file to a signed-in board member. Only keys recorded in our own tables can be fetched.
async function sendFile(url, env) {
  const kind = url.searchParams.get('kind');
  const id = url.searchParams.get('id') || '';
  const row =
    kind === 'receipt'
      ? await env.DB.prepare('SELECT receipt_key AS k, receipt_name AS n FROM cfc_expenses WHERE id = ?').bind(id).first()
      : kind === 'gift'
      ? await env.DB.prepare('SELECT file_key AS k, file_name AS n FROM cfc_gifts WHERE id = ?').bind(id).first()
      : await env.DB.prepare('SELECT file_key AS k, file_name AS n FROM cfc_documents WHERE id = ?').bind(id).first();
  if (!row || !row.k) return new Response('Not found', { status: 404 });
  const obj = await env.DOCS.get(row.k);
  if (!obj) return new Response('Not found', { status: 404 });
  const type = (obj.httpMetadata && obj.httpMetadata.contentType) || 'application/octet-stream';
  const inline = url.searchParams.get('view') === '1' && /^(application\/pdf|image\/(png|jpe?g|gif|webp))$/.test(type);
  return new Response(obj.body, {
    headers: {
      'Content-Type': type,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.n)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
}

// ---------- overview ----------
async function summary(env, r, withTest) {
  const [g, o, ex] = await Promise.all([gifts(env, r, withTest), orders(env, r, withTest), listExpenses(env, r)]);
  const sum = (arr, f) => arr.reduce((t, x) => t + f(x), 0);
  const paid = o.filter((x) => x.paid);
  const reserved = o.filter((x) => x.status === 'reserved');
  const byCat = {};
  for (const e of ex) byCat[e.category] = (byCat[e.category] || 0) + e.amount_cents;
  const boardGifts = ex.filter((e) => e.paid_how === PAID_HOW[1]);
  const owed = ex.filter((e) => e.paid_how === PAID_HOW[2]);
  const giftsNet = sum(g, (x) => x.net_cents);
  // Sales are counted before tax (the tax belongs to the state). A refund gives back tax too, so only its
  // share of items and shipping comes off.
  const preTax = (x) => x.items_cents + x.shipping_cents;
  const refundedPreTax = (x) => (x.refunded_cents && x.total_cents ? Math.round((x.refunded_cents * preTax(x)) / x.total_cents) : 0);
  const salesNet = sum(paid, (x) => preTax(x) - refundedPreTax(x));
  const boardGiftCents = sum(boardGifts, (x) => x.amount_cents);
  const expenseCents = sum(ex, (x) => x.amount_cents);
  return {
    year: r.y,
    gifts: {
      count: g.length,
      net_cents: giftsNet,
      refunded_cents: sum(g, (x) => x.refunded_cents || 0),
      online_cents: sum(g.filter((x) => x.source === 'stripe'), (x) => x.net_cents),
      inkind_cents: sum(g.filter((x) => x.method === INKIND), (x) => x.net_cents),
    },
    board_gifts: { count: boardGifts.length, cents: boardGiftCents },
    sales: {
      count: paid.length,
      net_cents: salesNet,
      tax_cents: sum(paid, (x) => x.tax_cents),
      reserved_count: reserved.length,
      reserved_cents: sum(reserved, (x) => x.items_cents + x.shipping_cents),
    },
    expenses: { count: ex.length, cents: expenseCents, by_category: byCat, owed_cents: sum(owed, (x) => x.amount_cents) },
    net_cents: giftsNet + boardGiftCents + salesNet - expenseCents,
  };
}

// ---------- router ----------
export async function handleApi(request, env, url) {
  if (!env.DB || !env.DOCS) return json({ error: 'not_configured' }, 503);
  await ensureSchema(env.DB);
  const p = url.pathname;
  const post = request.method === 'POST';
  if (post) {
    // Refuse posts from other sites (the cookie is SameSite=Lax too; this is a second lock).
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return json({ error: 'bad_origin' }, 403);
  }
  if (p === '/api/login' && post) return login(request, env);
  if (p === '/api/logout' && post) return logout(request, env);

  const admin = await currentAdmin(request, env);
  if (p === '/api/me') return json({ user: admin ? { name: admin.name } : null, categories: CATEGORIES, paid_how: PAID_HOW, folders: FOLDERS, gift_methods: GIFT_METHODS });
  if (!admin) return json({ error: 'signed_out' }, 401);

  const r = yearRange(url.searchParams.get('year') || new Date().getUTCFullYear());
  const withTest = url.searchParams.get('test') === '1';
  const asCsv = url.searchParams.get('format') === 'csv';

  if (p === '/api/summary') return r ? json(await summary(env, r, withTest)) : json({ error: 'bad_year' }, 400);

  if (p === '/api/gifts' && post) return saveGift(request, env, admin);
  if (p === '/api/gifts/delete' && post) return deleteGift(request, env);
  if (p === '/api/gifts') {
    if (!r) return json({ error: 'bad_year' }, 400);
    const list = await gifts(env, r, withTest);
    if (asCsv)
      return csvResponse(`gifts-${r.y}.csv`, [
        ['Date', 'Donor', 'Email', 'Phone', 'Address', 'How given', 'Check or reference', 'Goods or services given', 'For', 'Gift', 'Card fee covered', 'Received', 'Refunded', 'Net', 'Status', 'Thank-you sent', 'Note', 'Source', 'Test'],
        ...list.map((g) => [g.received_on, g.name, g.email, g.phone, g.address, g.method, g.reference, g.inkind_desc, g.purpose, money(g.amount_cents), money(g.fee_cents), money(g.received_cents), money(g.refunded_cents), money(g.net_cents), g.status, g.acknowledged_on, g.note, g.source === 'stripe' ? 'Donate page' : 'Entered by ' + (g.created_by || ''), g.test ? 'yes' : '']),
      ]);
    return json({ gifts: list });
  }

  if (p === '/api/sales') {
    if (!r) return json({ error: 'bad_year' }, 400);
    const list = await orders(env, r, withTest);
    if (asCsv)
      return csvResponse(`shop-sales-${r.y}.csv`, [
        ['Date', 'Status', 'Name', 'Email', 'Reservation', 'Items', 'Delivery', 'Ship to state', 'Items $', 'Shipping $', 'Sales tax $', 'Refunded $', 'Test'],
        ...list.map((o) => [day(o.date), o.status, o.name, o.email, o.res_number, o.lines, o.delivery, o.ship_state, money(o.items_cents), money(o.shipping_cents), money(o.tax_cents), money(o.refunded_cents), o.test ? 'yes' : '']),
      ]);
    return json({ orders: list, tax_months: taxMonths(list.filter((o) => !o.test)) });
  }

  if (p === '/api/expenses' && !post) {
    if (!r) return json({ error: 'bad_year' }, 400);
    const list = await listExpenses(env, r);
    if (asCsv)
      return csvResponse(`expenses-${r.y}.csv`, [
        ['Date', 'Paid to', 'Category', 'Amount', 'How it was paid', 'Board member', 'Note', 'Receipt', 'Entered by'],
        ...list.map((e) => [e.spent_on, e.payee, e.category, money(e.amount_cents), e.paid_how, e.paid_by, e.note, e.receipt_name ? 'yes' : '', e.created_by]),
      ]);
    return json({ expenses: list });
  }
  if (p === '/api/expenses' && post) return saveExpense(request, env, admin);
  if (p === '/api/expenses/delete' && post) return deleteExpense(request, env);

  if (p === '/api/docs' && !post) {
    const { results } = await env.DB.prepare(
      'SELECT id, folder, title, file_name, content_type, size, doc_date, note, uploaded_by, created_at FROM cfc_documents ORDER BY folder, COALESCE(doc_date, \'\') DESC, created_at DESC'
    ).all();
    return json({ documents: results });
  }
  if (p === '/api/docs' && post) return uploadDoc(request, env, admin);
  if (p === '/api/docs/update' && post) return updateDoc(request, env);
  if (p === '/api/docs/delete' && post) return deleteDoc(request, env);
  if (p === '/api/file') return sendFile(url, env);

  return json({ error: 'not_found' }, 404);
}
