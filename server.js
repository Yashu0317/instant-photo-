// =========================================================
//  SnapFind - backend (Node.js + Express + MySQL)
// =========================================================
const express = require('express');
const mysql = require('mysql2/promise');
const multer = require('multer');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const env = process.env;
const PORT = env.PORT || 3000;
// Public address phones will open (QR code link).
// On Railway this is filled in automatically from RAILWAY_PUBLIC_DOMAIN.
const BASE_URL = (env.BASE_URL ||
  (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${PORT}`)).replace(/\/$/, '');
// Face distance threshold: lower = stricter. 0.45-0.55 works well.
const MATCH_THRESHOLD = parseFloat(env.MATCH_THRESHOLD || '0.5');

// Database settings: Railway's MYSQL* variables, or DB_* on your own computer
const DB_HOST = env.MYSQLHOST || env.DB_HOST || 'localhost';
const pool = mysql.createPool({
  host: DB_HOST,
  port: Number(env.MYSQLPORT || env.DB_PORT || 3306),
  user: env.MYSQLUSER || env.DB_USER || 'root',
  password: env.MYSQLPASSWORD || env.DB_PASS || '',
  database: env.MYSQLDATABASE || env.DB_NAME || 'instant_photo_share',
  // MySQL 8 login (caching_sha2_password) without SSL: only allowed for a database on
  // this same computer or on Railway's private network (not reachable from the internet)
  allowPublicKeyRetrieval: ['localhost', '127.0.0.1', '::1'].includes(DB_HOST) || DB_HOST.endsWith('.railway.internal'),
  waitForConnections: true,
  connectionLimit: 10,
});

// Creates the tables automatically if they don't exist (no need to import database.sql on Railway)
async function initDb() {
  const tables = [
    `CREATE TABLE IF NOT EXISTS events (
      id INT AUTO_INCREMENT PRIMARY KEY, code VARCHAR(12) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL,
      event_date DATE NULL, pin_hash CHAR(64) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS photos (
      id INT AUTO_INCREMENT PRIMARY KEY, event_id INT NOT NULL, filename VARCHAR(255) NOT NULL,
      original_name VARCHAR(255), face_count INT DEFAULT 0, uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_photos_event (event_id), FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE)`,
    `CREATE TABLE IF NOT EXISTS faces (
      id INT AUTO_INCREMENT PRIMARY KEY, photo_id INT NOT NULL, descriptor JSON NOT NULL,
      INDEX idx_faces_photo (photo_id), FOREIGN KEY (photo_id) REFERENCES photos(id) ON DELETE CASCADE)`,
    `CREATE TABLE IF NOT EXISTS guests (
      id INT AUTO_INCREMENT PRIMARY KEY, event_id INT NOT NULL, name VARCHAR(100), phone VARCHAR(20),
      descriptor JSON NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_guests_event (event_id), FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE)`,
    `CREATE TABLE IF NOT EXISTS guest_matches (
      guest_id INT NOT NULL, photo_id INT NOT NULL, distance FLOAT NOT NULL,
      matched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (guest_id, photo_id),
      FOREIGN KEY (guest_id) REFERENCES guests(id) ON DELETE CASCADE,
      FOREIGN KEY (photo_id) REFERENCES photos(id) ON DELETE CASCADE)`,
  ];
  for (const sql of tables) await pool.query(sql);
}

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Photos folder: Railway volume if attached (survives restarts), otherwise ./uploads
const UPLOAD_DIR = env.UPLOAD_DIR || env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR));

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) =>
      cb(null, Date.now() + '-' + crypto.randomBytes(4).toString('hex') +
        path.extname(file.originalname).toLowerCase()),
  }),
  // No file-size limit: any size photo is accepted.
  // fieldSize raised so photos with hundreds of faces can send all their face data.
  limits: { fieldSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

// ---------- helpers ----------
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);
const hashPin = (code, pin) => crypto.createHash('sha256').update(code + ':' + pin).digest('hex');
const makeCode = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const parseJSON = v => (typeof v === 'string' ? JSON.parse(v) : v);
const guestUrl = code => `${BASE_URL}/guest.html?event=${code}`;

function isDescriptor(d) {
  return Array.isArray(d) && d.length === 128 && d.every(n => typeof n === 'number' && isFinite(n));
}
function euclidean(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}
async function getEvent(code) {
  if (!/^[A-Z0-9]{6}$/i.test(String(code))) return undefined;   // not a valid event code
  const [rows] = await pool.query('SELECT * FROM events WHERE code = ?', [String(code).toUpperCase()]);
  return rows[0];
}
async function requirePhotographer(req, res) {
  const ev = await getEvent(req.params.code);
  if (!ev) { res.status(404).json({ error: 'Event not found' }); return null; }
  const pin = req.get('x-pin') || req.body?.pin || '';
  if (hashPin(ev.code, pin) !== ev.pin_hash) { res.status(401).json({ error: 'Wrong PIN' }); return null; }
  return ev;
}

// ---------- API ----------

// Create event -> returns QR code
app.post('/api/events', wrap(async (req, res) => {
  const { name, eventDate, pin } = req.body || {};
  if (!name || !pin || String(pin).length < 4)
    return res.status(400).json({ error: 'Event name and a 4+ digit PIN are required' });

  let code;
  do { code = makeCode(); } while (await getEvent(code));

  await pool.query('INSERT INTO events (code, name, event_date, pin_hash) VALUES (?,?,?,?)',
    [code, String(name).slice(0, 150), eventDate || null, hashPin(code, String(pin))]);

  const url = guestUrl(code);
  const qr = await QRCode.toDataURL(url, { width: 480, margin: 2 });
  res.json({ code, name, guestUrl: url, qr });
}));

// Public event info (guest page header)
app.get('/api/events/:code', wrap(async (req, res) => {
  const ev = await getEvent(req.params.code);
  if (!ev) return res.status(404).json({ error: 'Event not found' });
  const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM photos WHERE event_id = ?', [ev.id]);
  res.json({ code: ev.code, name: ev.name, eventDate: ev.event_date, photoCount: c.n });
}));

// QR image for an event
app.get('/api/events/:code/qr', wrap(async (req, res) => {
  const ev = await getEvent(req.params.code);
  if (!ev) return res.status(404).json({ error: 'Event not found' });
  const url = guestUrl(ev.code);
  res.json({ guestUrl: url, qr: await QRCode.toDataURL(url, { width: 480, margin: 2 }) });
}));

// Photographer login
app.post('/api/events/:code/login', wrap(async (req, res) => {
  const ev = await requirePhotographer(req, res);
  if (ev) res.json({ ok: true, code: ev.code, name: ev.name });
}));

// Upload one photo + its face descriptors (computed in the photographer's browser)
app.post('/api/events/:code/photos', upload.single('photo'), wrap(async (req, res) => {
  const ev = await requirePhotographer(req, res);
  if (!ev) { if (req.file) fs.unlink(req.file.path, () => {}); return; }
  if (!req.file) return res.status(400).json({ error: 'An image file is required' });

  let descriptors = [];
  try { descriptors = JSON.parse(req.body.descriptors || '[]').filter(isDescriptor); } catch { }

  const [r] = await pool.query(
    'INSERT INTO photos (event_id, filename, original_name, face_count) VALUES (?,?,?,?)',
    [ev.id, req.file.filename, req.file.originalname.slice(0, 255), descriptors.length]);

  if (descriptors.length)
    await pool.query('INSERT INTO faces (photo_id, descriptor) VALUES ?',
      [descriptors.map(d => [r.insertId, JSON.stringify(d)])]);

  res.json({ id: r.insertId, url: '/uploads/' + req.file.filename, faces: descriptors.length });
}));

// Photographer gallery
app.get('/api/events/:code/photos', wrap(async (req, res) => {
  const ev = await requirePhotographer(req, res);
  if (!ev) return;
  const [rows] = await pool.query(
    'SELECT id, filename, face_count, uploaded_at FROM photos WHERE event_id = ? ORDER BY id DESC', [ev.id]);
  res.json(rows.map(p => ({ id: p.id, url: '/uploads/' + p.filename, faces: p.face_count, uploadedAt: p.uploaded_at })));
}));

// Delete a photo
app.delete('/api/events/:code/photos/:id', wrap(async (req, res) => {
  const ev = await requirePhotographer(req, res);
  if (!ev) return;
  const [[p]] = await pool.query('SELECT * FROM photos WHERE id = ? AND event_id = ?', [req.params.id, ev.id]);
  if (!p) return res.status(404).json({ error: 'Photo not found' });
  await pool.query('DELETE FROM photos WHERE id = ?', [p.id]);
  fs.unlink(path.join(UPLOAD_DIR, p.filename), () => {});
  res.json({ ok: true });
}));

// Guest: send selfie descriptor -> get matched photos only
app.post('/api/events/:code/match', wrap(async (req, res) => {
  const ev = await getEvent(req.params.code);
  if (!ev) return res.status(404).json({ error: 'Event not found' });
  const { descriptor, name, phone, guestId } = req.body || {};
  if (!isDescriptor(descriptor)) return res.status(400).json({ error: 'Invalid face data' });

  // Guest profile: reuse if it already exists for this event
  let gid = null;
  if (guestId) {
    const [[g]] = await pool.query('SELECT id FROM guests WHERE id = ? AND event_id = ?', [guestId, ev.id]);
    if (g) {
      gid = g.id;
      await pool.query('UPDATE guests SET descriptor = ?, name = COALESCE(?, name), phone = COALESCE(?, phone) WHERE id = ?',
        [JSON.stringify(descriptor), name || null, phone || null, gid]);
    }
  }
  if (!gid) {
    const [r] = await pool.query('INSERT INTO guests (event_id, name, phone, descriptor) VALUES (?,?,?,?)',
      [ev.id, name ? String(name).slice(0, 100) : null, phone ? String(phone).slice(0, 20) : null, JSON.stringify(descriptor)]);
    gid = r.insertId;
  }

  // Compare with every face in this event's photos
  const [faces] = await pool.query(
    `SELECT f.photo_id, f.descriptor, p.filename, p.uploaded_at
       FROM faces f JOIN photos p ON p.id = f.photo_id
      WHERE p.event_id = ?`, [ev.id]);

  const best = new Map();
  for (const f of faces) {
    const dist = euclidean(descriptor, parseJSON(f.descriptor));
    if (dist > MATCH_THRESHOLD) continue;
    const prev = best.get(f.photo_id);
    if (!prev || dist < prev.distance)
      best.set(f.photo_id, { id: f.photo_id, url: '/uploads/' + f.filename, distance: +dist.toFixed(3), uploadedAt: f.uploaded_at });
  }
  const matches = [...best.values()].sort((a, b) => a.distance - b.distance);

  if (matches.length)
    await pool.query(
      'INSERT INTO guest_matches (guest_id, photo_id, distance) VALUES ? ON DUPLICATE KEY UPDATE distance = VALUES(distance)',
      [matches.map(m => [gid, m.id, m.distance])]);

  res.json({ guestId: gid, event: ev.name, matches });
}));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Server error: ' + err.message });
});

// Check the database connection at startup so problems show clearly
initDb()
  .then(() => console.log('✅ Connected to MySQL database (tables ready)'))
  .catch(err => {
    console.error('❌ DATABASE PROBLEM:', err.code || '', err.message);
    if (err.code === 'ECONNREFUSED') console.error('   → MySQL is not running. Start it in XAMPP.');
    if (err.code === 'ER_ACCESS_DENIED_ERROR') console.error('   → Wrong MySQL password. PowerShell: $env:DB_PASS="yourpassword"   CMD: set DB_PASS=yourpassword');
    if (err.code === 'ER_BAD_DB_ERROR') console.error('   → Database does not exist. Run database.sql once (locally) or check MYSQLDATABASE (Railway).');
    if (err.code === 'ENOTFOUND') console.error('   → Database host not found. On Railway, check the MYSQLHOST variable reference.');
  });

app.listen(PORT, () => {
  console.log(`📸 SnapFind running at http://localhost:${PORT}`);
  console.log(`   QR codes will point to ${BASE_URL}`);
});
