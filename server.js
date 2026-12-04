'use strict';
// Haath ka Hunar shop server. No dependencies: needs only Node 18+.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = +process.env.PORT || 8080;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUB = path.join(__dirname, 'public');
const UP = path.join(DATA, 'uploads');
const DBF = path.join(DATA, 'store.json');
fs.mkdirSync(UP, { recursive: true });

const STATES = ["Andaman and Nicobar Islands","Andhra Pradesh","Arunachal Pradesh","Assam","Bihar","Chandigarh","Chhattisgarh","Dadra and Nagar Haveli and Daman and Diu","Delhi","Goa","Gujarat","Haryana","Himachal Pradesh","Jammu and Kashmir","Jharkhand","Karnataka","Kerala","Ladakh","Lakshadweep","Madhya Pradesh","Maharashtra","Manipur","Meghalaya","Mizoram","Nagaland","Odisha","Puducherry","Punjab","Rajasthan","Sikkim","Tamil Nadu","Telangana","Tripura","Uttar Pradesh","Uttarakhand","West Bengal"];
const STATUSES = ["New", "Confirmed", "Paid", "Packed", "Shipped", "Delivered", "Cancelled"];
const ARTS = ["jhumka", "necklace", "bangles", "diya", "candle", "toran", "potli", "rakhi"];

// ---------- storage ----------
const DEFAULTS = JSON.parse(fs.readFileSync(path.join(__dirname, 'defaults.json'), 'utf8'));
let db;
function save() { const t = DBF + '.tmp'; fs.writeFileSync(t, JSON.stringify(db, null, 1)); fs.renameSync(t, DBF); }
if (fs.existsSync(DBF)) {
  try { db = JSON.parse(fs.readFileSync(DBF, 'utf8')); }
  catch (e) { console.error('store.json could not be read; fix or restore it before starting.', e.message); process.exit(1); }
} else { db = structuredClone(DEFAULTS); save(); }
for (const k of Object.keys(DEFAULTS)) if (db[k] === undefined) db[k] = structuredClone(DEFAULTS[k]);

// ---------- helpers ----------
const bad = (msg, code = 400) => Object.assign(new Error(msg), { status: code });
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const need = (v, msg) => { if (!v) throw bad(msg); return v; };
const num = (v, min = 0, max = 1e7, label = 'a number') => {
  const n = Math.round(Number(v));
  if (v === '' || v === null || !Number.isFinite(n) || n < min || n > max) throw bad(`Check ${label}: it should be between ${min} and ${max}.`);
  return n;
};
const rs = n => '₹' + Number(n).toLocaleString('en-IN');
const kg = g => (g / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' kg';
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
const check = (pw, h) => { const [s, k] = String(h).split(':'); if (!s || !k) return false; const a = Buffer.from(k, 'hex'), b = crypto.scryptSync(pw, s, 64); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const pwd = v => { const s = String(v ?? ''); if (s.length < 8) throw bad('Password must be at least 8 characters.'); if (s.length > 200) throw bad('Password is too long.'); return s; };
const pub = u => ({ id: u.id, name: u.name, username: u.username, role: u.role });
const ipOf = req => String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf('='); return [s.slice(0, i), decodeURIComponent(s.slice(i + 1))]; }));

const hits = new Map();
function limit(key, max, ms) {
  const now = Date.now(), a = (hits.get(key) || []).filter(t => now - t < ms);
  if (a.length >= max) throw bad('Too many tries. Please wait a few minutes and try again.', 429);
  a.push(now); hits.set(key, a);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, a] of hits) if (!a.some(t => now - t < 3600e3)) hits.delete(k);
  let changed = false;
  for (const [k, s] of Object.entries(db.sessions)) if (s.exp < now) { delete db.sessions[k]; changed = true; }
  if (changed) save();
}, 600e3).unref();

function body(req, max) {
  return new Promise((ok, no) => {
    let n = 0; const c = [];
    req.on('data', d => { n += d.length; if (n > max) { no(bad('That is too large to send.', 413)); req.destroy(); } else c.push(d); });
    req.on('end', () => { try { ok(c.length ? JSON.parse(Buffer.concat(c).toString('utf8')) : {}); } catch { no(bad('Bad request')); } });
    req.on('error', no);
  });
}
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
function send(res, code, obj, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC, ...headers });
  res.end(JSON.stringify(obj));
}
function file(res, f, type, cache = 'no-cache') {
  return new Promise((ok, no) => fs.readFile(f, (err, b) => {
    if (err) return no(err.code === 'ENOENT' ? bad('Not found', 404) : err);
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, ...SEC, ...(type.startsWith('text/html') ? { 'Content-Security-Policy': CSP } : {}) });
    res.end(b); ok();
  }));
}

// ---------- sessions ----------
function who(req) {
  const t = cookies(req).sid; if (!t) return null;
  const s = db.sessions[sha(t)]; if (!s || s.exp < Date.now()) return null;
  return db.users.find(u => u.id === s.uid) || null;
}
function login(req, res, u) {
  const t = crypto.randomBytes(32).toString('hex');
  db.sessions[sha(t)] = { uid: u.id, exp: Date.now() + 30 * 864e5 };
  save();
  const secure = req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  send(res, 200, { user: pub(u) }, { 'Set-Cookie': `sid=${t}; Path=/; Max-Age=${30 * 86400}; HttpOnly; SameSite=Strict${secure}` });
}
const dropSessions = uid => { for (const [k, s] of Object.entries(db.sessions)) if (s.uid === uid) delete db.sessions[k]; };
function newUser(b, role) {
  const name = need(str(b.name, 60), 'Please enter a name.');
  const username = str(b.username, 30).toLowerCase();
  if (!/^[a-z0-9_.]{3,30}$/.test(username)) throw bad('Username: 3 to 30 letters, numbers, dots or underscores, no spaces.');
  if (db.users.some(u => u.username === username)) throw bad('That username is already taken.');
  return { id: crypto.randomBytes(6).toString('hex'), name, username, role, pw: hash(pwd(b.password)) };
}

// ---------- shop logic ----------
function shipping(grams, zone, sub) {
  const S = db.settings.shipping;
  if (S.freeAbove > 0 && sub >= S.freeAbove) return 0;
  const r = S[zone], n = Math.max(1, Math.ceil(grams / S.slabGrams));
  return r.first + (n - 1) * r.extra;
}
function publicData() {
  const s = db.settings;
  return {
    settings: { name: s.name, heroTitle: s.heroTitle, heroText: s.heroText, about: s.about, whatsapp: s.whatsapp, city: s.city, payUpi: s.payUpi, payCod: s.payCod, shipping: s.shipping },
    categories: db.categories, products: db.products, states: STATES
  };
}
function orderMessage(o) {
  const c = o.customer;
  return `New order #${o.no} for ${db.settings.name}\n\n` +
    o.items.map(i => `• ${i.name} × ${i.qty} = ${rs(i.price * i.qty)}`).join('\n') +
    `\n\nItems: ${rs(o.sub)}\nParcel weight: about ${kg(o.grams)}\nShipping (${c.state}): ${o.shipping ? rs(o.shipping) : 'Free'}\nTotal: ${rs(o.total)}` +
    `\n\nName: ${c.name}\nPhone: ${c.phone}\nAddress: ${c.address}, ${c.state} ${c.pin}\nPayment: ${o.pay}${c.note ? '\nNote: ' + c.note : ''}`;
}
function createOrder(b) {
  const s = db.settings;
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 50) throw bad('Your cart is empty.');
  const items = [];
  for (const it of b.items) {
    const p = db.products.find(x => x.id === Number(it.id));
    if (!p) throw bad('An item in your cart is no longer available. Please refresh the page.');
    if (p.out) throw bad(`${p.name} is sold out. Please remove it from your cart.`);
    items.push({ id: p.id, name: p.name, price: p.price, qty: num(it.qty, 1, 99, 'the quantity'), w: p.w });
  }
  const c = b.customer || {};
  const name = need(str(c.name, 80), 'Please enter your name.');
  const phone = String(c.phone ?? '').replace(/\D/g, '').slice(-10);
  if (!/^\d{10}$/.test(phone)) throw bad('Please enter a 10-digit phone number.');
  const address = str(c.address, 400); if (address.length < 10) throw bad('Please enter your full address.');
  if (!STATES.includes(c.state)) throw bad('Please choose your state.');
  const pin = str(c.pin, 6); if (!/^\d{6}$/.test(pin)) throw bad('PIN code should be 6 digits.');
  const pays = [s.payUpi && 'UPI', s.payCod && 'Cash on delivery'].filter(Boolean);
  if (!pays.includes(b.pay)) throw bad('Please choose a payment method.');
  const sub = items.reduce((a, i) => a + i.price * i.qty, 0);
  const grams = items.reduce((a, i) => a + i.w * i.qty, 0) + s.shipping.packingGrams;
  const zone = c.state === s.shipping.homeState ? 'home' : 'other';
  const ship = shipping(grams, zone, sub);
  const o = { no: db.nextOrder++, at: Date.now(), status: 'New', items, sub, grams, zone, shipping: ship, total: sub + ship,
    customer: { name, phone, address, state: c.state, pin, note: str(c.note, 300) }, pay: b.pay, tracking: '' };
  db.orders.unshift(o); save();
  return { no: o.no, total: o.total, message: orderMessage(o) };
}
function setSettings(b) {
  const sh = b.shipping || {};
  const homeState = STATES.includes(sh.homeState) ? sh.homeState : null;
  if (!homeState) throw bad('Choose your home state for shipping.');
  const zone = (z, def, who) => ({ label: str(z?.label, 40) || def, first: num(z?.first, 0, 100000, `${who} first-slab charge`), extra: num(z?.extra, 0, 100000, `${who} extra-slab charge`) });
  let wa = String(b.whatsapp ?? '').replace(/\D/g, '');
  if (wa.length === 10) wa = '91' + wa;
  if (!/^\d{11,15}$/.test(wa)) throw bad('WhatsApp number should be 10 digits (or with country code).');
  const cats = [...new Set((Array.isArray(b.categories) ? b.categories : []).map(x => str(x, 40)).filter(Boolean))].slice(0, 20);
  if (!cats.length) throw bad('Add at least one category.');
  const s = {
    name: need(str(b.name, 60), 'Shop name is needed.'), heroTitle: str(b.heroTitle, 120), heroText: str(b.heroText, 400), about: str(b.about, 1500),
    whatsapp: wa, city: str(b.city, 80), upiId: str(b.upiId, 80), payUpi: !!b.payUpi, payCod: !!b.payCod,
    shipping: {
      slabGrams: num(sh.slabGrams, 50, 10000, 'the slab size'), packingGrams: num(sh.packingGrams, 0, 10000, 'the packing weight'), homeState,
      home: zone(sh.home, 'Within ' + homeState, 'the home-state'), other: zone(sh.other, 'Other states', 'the other-states'),
      freeAbove: num(sh.freeAbove || 0, 0, 10000000, 'the free-shipping amount')
    }
  };
  if (!s.payUpi && !s.payCod) throw bad('Turn on at least one payment method.');
  db.settings = s; db.categories = cats;
}
function cleanProduct(b) {
  const id = b.id ? num(b.id, 1, 1e9) : Math.max(0, ...db.products.map(p => p.id)) + 1;
  if (b.id && !db.products.some(p => p.id === id)) throw bad('Product not found', 404);
  const cat = str(b.cat, 40); if (!db.categories.includes(cat)) throw bad('Pick a category.');
  const price = num(b.price, 1, 10000000, 'the price');
  const mrp = b.mrp ? num(b.mrp, 0, 10000000, 'the MRP') : 0;
  if (mrp && mrp <= price) throw bad('MRP should be more than the price, or left empty.');
  const img = str(b.img, 80);
  if (img && !/^\/uploads\/[a-f0-9]{24}\.(jpg|png|webp)$/.test(img)) throw bad('Bad photo link.');
  return {
    id, name: need(str(b.name, 80), 'Product name is needed.'), cat, price, mrp, w: num(b.w, 1, 50000, 'the weight in grams'),
    d: str(b.d, 300), art: ARTS.includes(b.art) ? b.art : 'potli', c: /^#[0-9a-f]{6}$/i.test(b.c) ? b.c : '#b0124f',
    img, out: !!b.out, pop: num(b.pop ?? 5, 0, 100, 'the popularity')
  };
}
function saveImage(data) {
  const m = String(data ?? '').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw bad('Upload a JPG, PNG or WebP photo.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 5e6) throw bad('Photo is too large (5 MB max).');
  const ok = { jpeg: b => b[0] === 0xff && b[1] === 0xd8, png: b => b[0] === 0x89 && b[1] === 0x50, webp: b => b.subarray(8, 12).toString() === 'WEBP' }[m[1]](buf);
  if (!ok) throw bad('That file is not a valid photo.');
  const name = crypto.randomBytes(12).toString('hex') + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
  fs.writeFileSync(path.join(UP, name), buf);
  return '/uploads/' + name;
}

// ---------- API ----------
async function api(req, res, m, p) {
  if (m !== 'GET' && req.headers['x-requested-with'] !== 'shop') throw bad('Bad request', 403);
  const me = who(req);
  if (m === 'GET' && p === '/api/public') return send(res, 200, publicData());
  if (m === 'POST' && p === '/api/orders') { limit('order:' + ipOf(req), 10, 3600e3); return send(res, 200, createOrder(await body(req, 20000))); }
  if (m === 'GET' && p === '/api/me') return send(res, 200, { user: me && pub(me), needsSetup: !db.users.length, shopName: db.settings.name });
  if (m === 'POST' && p === '/api/setup') {
    if (db.users.length) throw bad('The admin account already exists.', 403);
    const u = newUser(await body(req, 5000), 'admin'); db.users.push(u); return login(req, res, u);
  }
  if (m === 'POST' && p === '/api/login') {
    limit('login:' + ipOf(req), 10, 900e3);
    const b = await body(req, 5000);
    const u = db.users.find(x => x.username === str(b.username, 30).toLowerCase());
    if (!u || !check(String(b.password ?? ''), u.pw)) throw bad('Wrong username or password.', 401);
    return login(req, res, u);
  }
  if (m === 'POST' && p === '/api/logout') {
    const t = cookies(req).sid; if (t && db.sessions[sha(t)]) { delete db.sessions[sha(t)]; save(); }
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict' });
  }

  if (!me) throw bad('Please log in again.', 401);
  const isAdmin = me.role === 'admin';
  const adminOnly = () => { if (!isAdmin) throw bad('Only the admin can do this.', 403); };
  let r;

  if (m === 'GET' && p === '/api/admin/data') return send(res, 200, {
    me: pub(me), settings: db.settings, categories: db.categories, products: db.products, orders: db.orders,
    statuses: STATUSES, arts: ARTS, states: STATES, users: isAdmin ? db.users.map(pub) : []
  });
  if (m === 'PUT' && p === '/api/admin/settings') { adminOnly(); setSettings(await body(req, 50000)); save(); return send(res, 200, { settings: db.settings, categories: db.categories }); }
  if (m === 'POST' && p === '/api/admin/products') {
    adminOnly(); const pr = cleanProduct(await body(req, 20000));
    const i = db.products.findIndex(x => x.id === pr.id); if (i >= 0) db.products[i] = pr; else db.products.push(pr);
    save(); return send(res, 200, { product: pr });
  }
  if ((r = p.match(/^\/api\/admin\/products\/(\d+)$/))) {
    const pr = db.products.find(x => x.id === +r[1]); if (!pr) throw bad('Product not found', 404);
    if (m === 'DELETE') { adminOnly(); db.products = db.products.filter(x => x !== pr); save(); return send(res, 200, { ok: true }); }
    if (m === 'PATCH') { const b = await body(req, 1000); pr.out = !!b.out; save(); return send(res, 200, { product: pr }); }
  }
  if (m === 'POST' && p === '/api/admin/upload') { adminOnly(); const b = await body(req, 8e6); return send(res, 200, { url: saveImage(b.data) }); }
  if ((r = p.match(/^\/api\/admin\/orders\/(\d+)$/)) && m === 'PATCH') {
    const o = db.orders.find(x => x.no === +r[1]); if (!o) throw bad('Order not found', 404);
    const b = await body(req, 2000);
    if (b.status !== undefined) { if (!STATUSES.includes(b.status)) throw bad('Unknown status.'); o.status = b.status; }
    if (b.tracking !== undefined) o.tracking = str(b.tracking, 80);
    o.updatedBy = me.name; o.updatedAt = Date.now(); save(); return send(res, 200, { order: o });
  }
  if (m === 'POST' && p === '/api/admin/users') {
    adminOnly(); const b = await body(req, 5000);
    const u = newUser(b, b.role === 'admin' ? 'admin' : 'staff'); db.users.push(u); save(); return send(res, 200, { user: pub(u) });
  }
  if ((r = p.match(/^\/api\/admin\/users\/([a-f0-9]{12})$/))) {
    adminOnly(); const u = db.users.find(x => x.id === r[1]); if (!u) throw bad('User not found', 404);
    if (m === 'DELETE') {
      if (u.id === me.id) throw bad("You can't remove your own account.");
      db.users = db.users.filter(x => x !== u); dropSessions(u.id); save(); return send(res, 200, { ok: true });
    }
    if (m === 'PUT') {
      const b = await body(req, 5000);
      if (b.role !== undefined) { const role = b.role === 'admin' ? 'admin' : 'staff'; if (u.id === me.id && role !== 'admin') throw bad("You can't remove your own admin access."); u.role = role; }
      if (b.password !== undefined) { u.pw = hash(pwd(b.password)); dropSessions(u.id); }
      save(); return send(res, 200, { user: pub(u) });
    }
  }
  if (m === 'POST' && p === '/api/admin/password') {
    const b = await body(req, 5000);
    if (!check(String(b.current ?? ''), me.pw)) throw bad('Your current password is wrong.');
    me.pw = hash(pwd(b.password)); dropSessions(me.id); return login(req, res, me);
  }
  throw bad('Not found', 404);
}

http.createServer(async (req, res) => {
  try {
    const p = new URL(req.url, 'http://x').pathname, m = req.method;
    if (p.startsWith('/api/')) return await api(req, res, m, p);
    if (m !== 'GET' && m !== 'HEAD') throw bad('Not found', 404);
    if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }
    if (p === '/' || p === '/index.html') return await file(res, path.join(PUB, 'index.html'), 'text/html; charset=utf-8');
    if (p === '/icon-512.png' || p === '/favicon.ico') return await file(res, path.join(PUB, 'icon-512.png'), 'image/png', 'public, max-age=86400');
    if (['/admin', '/login', '/staff'].includes(p)) return await file(res, path.join(PUB, 'admin.html'), 'text/html; charset=utf-8');
    const up = p.match(/^\/uploads\/([a-f0-9]{24})\.(jpg|png|webp)$/);
    if (up) return await file(res, path.join(UP, up[1] + '.' + up[2]), { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[up[2]], 'public, max-age=31536000, immutable');
    throw bad('Not found', 404);
  } catch (e) {
    const c = Number.isInteger(e.status) ? e.status : 500;
    if (c === 500) console.error(e);
    if (!res.headersSent) send(res, c, { error: c === 500 ? 'Something went wrong on the server.' : e.message });
  }
}).listen(PORT, () => console.log(`Shop running on port ${PORT}. Data in ${DATA}`));
