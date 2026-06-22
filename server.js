'use strict';

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ─── Config ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.XCRAWL_BASE_URL || 'https://xcrawl-api-server-production.up.railway.app';
const API_KEY = process.env.XCRAWL_API_KEY || 'xc-pj5M4XpMkc27eJKiDrD49bZJ3Tlcok8De3pk0sV95DyGXwak';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = process.env.SMTP_PORT || 465;
const SMTP_USER = process.env.SMTP_USER || 'charlescome1995@gmail.com';
const SMTP_PASS = process.env.SMTP_PASS || 'Charles@1995';
const FROM_EMAIL = process.env.FROM_EMAIL || 'charlescome1995@gmail.com';
const DB_PATH = path.join(__dirname, 'data.db');

// ─── Database (sql.js — pure JS, no native compilation needed) ─────────────────
let db;
let SQL;

function rowsToObjects(result) {
  if (!result || !result[0]) return [];
  const { columns, values } = result[0];
  return values.map(v => Object.fromEntries(columns.map((c, i) => [c, v[i]])));
}

async function initDb() {
  SQL = await require('sql.js')();

  // Load existing DB from disk if available
  if (fs.existsSync(DB_PATH)) {
    try {
      const fileBuffer = fs.readFileSync(DB_PATH);
      db = new SQL.Database(fileBuffer);
      console.log('[DB] Loaded existing database from disk');
    } catch (err) {
      console.log('[DB] Could not load existing DB, creating fresh:', err.message);
      db = new SQL.Database();
    }
  } else {
    db = new SQL.Database();
    console.log('[DB] Created new in-memory database');
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      plan TEXT DEFAULT 'starter',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS urls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 1,
      url TEXT NOT NULL,
      name TEXT,
      last_check DATETIME,
      check_interval INTEGER DEFAULT 1440,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url_id INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      full_content TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (url_id) REFERENCES urls(id)
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url_id INTEGER NOT NULL,
      snapshot_old INTEGER,
      snapshot_new INTEGER,
      diff_summary TEXT,
      detected_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (url_id) REFERENCES urls(id),
      FOREIGN KEY (snapshot_old) REFERENCES snapshots(id),
      FOREIGN KEY (snapshot_new) REFERENCES snapshots(id)
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      plan TEXT,
      source TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT,
      path TEXT,
      ref TEXT,
      ua TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const existing = db.exec('SELECT id FROM users WHERE id = 1');
  if (existing.length === 0) {
    db.run('INSERT INTO users (id, email, plan) VALUES (1, ?, ?)', ['demo@example.com', 'starter']);
    saveDb();
  }

  console.log('[DB] Initialized sql.js with disk persistence at', DB_PATH);
}

// ─── Save DB on shutdown ───────────────────────────────────────────────────────
process.on('SIGTERM', () => { saveDb(); process.exit(0); });
process.on('SIGINT',  () => { saveDb(); process.exit(0); });

function saveDb() {
  if (!db) return;
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
  console.log('[DB] Saved to disk');
}

// ─── XCrawl Integration ───────────────────────────────────────────────────────
async function fetchPageContent(targetUrl) {
  const response = await fetch(`${BASE_URL}/scrape`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': API_KEY
    },
    body: JSON.stringify({
      url: targetUrl,
      mode: 'sync'
    })
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`XCrawl API error: ${response.status} ${response.statusText} — ${detail}`);
  }

  const data = await response.json();
  // Extract HTML content from XCrawl response
  // The API returns: { scrape_id, status, data: { content?, result?, html?, ... } }
  if (data.status === 'completed' && data.data) {
    if (typeof data.data.content === 'string') return data.data.content;
    if (typeof data.data.html === 'string') return data.data.html;
    if (typeof data.data.result === 'string') return data.data.result;
    if (typeof data.data.body === 'string') return data.data.body;
    if (data.data.markdown) return data.data.markdown;
    if (data.data.text) return data.data.text;
    return JSON.stringify(data.data);
  }
  if (typeof data.content === 'string') return data.content;
  return JSON.stringify(data);
}

// ─── Diff Engine ───────────────────────────────────────────────────────────────
function computeHash(content) {
  return crypto.createHash('sha256').update(content || '').digest('hex');
}

function computeDiff(oldContent, newContent) {
  if (!oldContent || !newContent) return 'Initial snapshot captured.';

  const oldBlocks = (oldContent || '').split(/\n\n+/).filter(Boolean);
  const newBlocks = (newContent || '').split(/\n\n+/).filter(Boolean);

  const changes = [];
  const oldSet = new Set(oldBlocks);
  const newSet = new Set(newBlocks);

  for (const block of newBlocks) {
    if (!oldSet.has(block)) {
      changes.push(`+ ${block.slice(0, 120)}`);
    }
  }

  for (const block of oldBlocks) {
    if (!newSet.has(block)) {
      changes.push(`- ${block.slice(0, 120)}`);
    }
  }

  if (changes.length === 0) return 'No text-level changes detected.';
  return changes.slice(0, 20).join('\n');
}

// ─── Email Alert ───────────────────────────────────────────────────────────────
let mailer;

async function getMailer() {
  if (!mailer) {
    mailer = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: true,
      auth: {
        user: SMTP_USER,
        pass: SMTP_PASS
      }
    });
  }
  return mailer;
}

function dbGetUserEmail(userId) {
  const r = db.exec('SELECT email FROM users WHERE id = ?', [userId]);
  return r[0]?.values[0]?.[0] || SMTP_USER;
}

async function sendChangeAlert(urlRecord, diffSummary) {
  try {
    const transport = await getMailer();
    const userEmail = dbGetUserEmail(urlRecord.user_id);

    await transport.sendMail({
      from: `"Web Change Intelligence" <${FROM_EMAIL}>`,
      to: userEmail,
      subject: `[Alert] Change detected on ${urlRecord.name || urlRecord.url}`,
      text: `A change was detected on the page you monitor:\n\nURL: ${urlRecord.url}\nName: ${urlRecord.name || 'N/A'}\n\nChange Summary:\n${diffSummary}\n\nVisit your dashboard to view the full diff.`
    });

    console.log(`[EMAIL] Alert sent for URL ${urlRecord.id}`);
  } catch (err) {
    console.error('[EMAIL] Failed to send alert:', err.message);
  }
}

// ─── Routes ────────────────────────────────────────────────────────────────────

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── Lead capture + lightweight analytics ────────────────────────────
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'wci-admin-2026';

app.post('/api/leads', (req, res) => {
  const { email, plan, source } = req.body || {};
  if (!email || !/.+@.+\..+/.test(email)) return res.status(400).json({ error: 'valid email required' });
  try {
    db.run('INSERT INTO leads (email, plan, source) VALUES (?, ?, ?)', [email, plan || 'trial', source || 'landing']);
    saveDb();
    res.status(201).json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/track', (req, res) => {
  const { type, path: p, ref } = req.body || {};
  try {
    db.run('INSERT INTO events (type, path, ref, ua) VALUES (?, ?, ?, ?)', [
      (type || 'pageview').slice(0, 40), (p || '/').slice(0, 200), (ref || '').slice(0, 200),
      (req.headers['user-agent'] || '').slice(0, 200)
    ]);
    saveDb();
    res.json({ ok: true });
  } catch (err) {
    res.json({ ok: false });
  }
});

app.get('/api/admin/stats', (req, res) => {
  if (req.query.token !== ADMIN_TOKEN) return res.status(401).json({ error: 'unauthorized' });
  try {
    const leads = rowsToObjects(db.exec('SELECT * FROM leads ORDER BY created_at DESC'));
    const totalViews = rowsToObjects(db.exec("SELECT COUNT(*) AS n FROM events WHERE type='pageview'"))[0]?.n || 0;
    const clicks = rowsToObjects(db.exec("SELECT COUNT(*) AS n FROM events WHERE type='cta_click'"))[0]?.n || 0;
    res.json({ totalLeads: leads.length, totalPageviews: totalViews, ctaClicks: clicks, leads });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/urls', (req, res) => {
  const { url, name, checkInterval } = req.body;
  if (!url) return res.status(400).json({ error: 'url is required' });

  try {
    db.run('INSERT INTO urls (url, name, check_interval) VALUES (?, ?, ?)', [
      url, name || url, checkInterval || 1440
    ]);
    const lastId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    const result = rowsToObjects(db.exec('SELECT * FROM urls WHERE id = last_insert_rowid()'));
    saveDb();
    res.status(201).json(result[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/urls', (req, res) => {
  try {
    res.json(rowsToObjects(db.exec('SELECT * FROM urls ORDER BY created_at DESC')));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/urls/:id', (req, res) => {
  try {
    db.run('DELETE FROM changes WHERE url_id = ?', [req.params.id]);
    db.run('DELETE FROM snapshots WHERE url_id = ?', [req.params.id]);
    db.run('DELETE FROM urls WHERE id = ?', [req.params.id]);
    saveDb();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/changes', (req, res) => {
  try {
    const changes = rowsToObjects(db.exec(`
      SELECT c.*, u.url, u.name as url_name
      FROM changes c
      JOIN urls u ON c.url_id = u.id
      ORDER BY c.detected_at DESC
      LIMIT 100
    `));
    res.json(changes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/changes/:urlId', (req, res) => {
  try {
    const changes = rowsToObjects(db.exec(`
      SELECT c.*, u.url, u.name as url_name
      FROM changes c
      JOIN urls u ON c.url_id = u.id
      WHERE c.url_id = ?
      ORDER BY c.detected_at DESC
      LIMIT 50
    `, [req.params.urlId]));
    res.json(changes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/scan', async (req, res) => {
  const { urlId } = req.body;
  if (!urlId) return res.status(400).json({ error: 'urlId is required' });

  try {
    const rows = rowsToObjects(db.exec('SELECT * FROM urls WHERE id = ?', [urlId]));
    if (!rows.length) return res.status(404).json({ error: 'URL not found' });
    const urlRecord = rows[0];

    console.log(`[SCAN] Scanning URL ${urlId}: ${urlRecord.url}`);

    const newContent = await fetchPageContent(urlRecord.url);
    const newHash = computeHash(newContent);

    const snapRows = rowsToObjects(db.exec(
      'SELECT * FROM snapshots WHERE url_id = ? ORDER BY created_at DESC LIMIT 1',
      [urlId]
    ));

    if (!snapRows.length) {
      db.run('INSERT INTO snapshots (url_id, content_hash, full_content) VALUES (?, ?, ?)', [
        urlId, newHash, newContent
      ]);
      db.run('UPDATE urls SET last_check = CURRENT_TIMESTAMP WHERE id = ?', [urlId]);
      saveDb();
      return res.json({ changed: false, message: 'Initial snapshot captured.' });
    }

    const latestSnapshot = snapRows[0];

    if (latestSnapshot.content_hash === newHash) {
      db.run('UPDATE urls SET last_check = CURRENT_TIMESTAMP WHERE id = ?', [urlId]);
      saveDb();
      return res.json({ changed: false, message: 'No changes detected.' });
    }

    const diffSummary = computeDiff(latestSnapshot.full_content, newContent);

    db.run('INSERT INTO changes (url_id, snapshot_old, snapshot_new, diff_summary) VALUES (?, ?, ?, ?)', [
      urlId, latestSnapshot.id, null, diffSummary
    ]);
    db.run('INSERT INTO snapshots (url_id, content_hash, full_content) VALUES (?, ?, ?)', [
      urlId, newHash, newContent
    ]);
    db.run('UPDATE urls SET last_check = CURRENT_TIMESTAMP WHERE id = ?', [urlId]);
    saveDb();

    await sendChangeAlert(urlRecord, diffSummary);

    const changeRows = rowsToObjects(db.exec('SELECT * FROM changes WHERE id = last_insert_rowid()'));
    res.json({ changed: true, change: changeRows[0] });

  } catch (err) {
    console.error('[SCAN] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/cron-scan', async (req, res) => {
  try {
    const allUrls = rowsToObjects(db.exec('SELECT * FROM urls'));
    const results = [];

    for (const url of allUrls) {
      try {
        const newContent = await fetchPageContent(url.url);
        const newHash = computeHash(newContent);
        const snapRows = rowsToObjects(db.exec(
          'SELECT * FROM snapshots WHERE url_id = ? ORDER BY created_at DESC LIMIT 1',
          [url.id]
        ));

        if (!snapRows.length) {
          db.run('INSERT INTO snapshots (url_id, content_hash, full_content) VALUES (?, ?, ?)', [
            url.id, newHash, newContent
          ]);
          results.push({ url_id: url.id, status: 'snapshot_created' });
        } else if (snapRows[0].content_hash !== newHash) {
          const diffSummary = computeDiff(snapRows[0].full_content, newContent);
          db.run('INSERT INTO changes (url_id, snapshot_old, snapshot_new, diff_summary) VALUES (?, ?, ?, ?)', [
            url.id, snapRows[0].id, null, diffSummary
          ]);
          db.run('INSERT INTO snapshots (url_id, content_hash, full_content) VALUES (?, ?, ?)', [
            url.id, newHash, newContent
          ]);
          await sendChangeAlert(url, diffSummary);
          results.push({ url_id: url.id, status: 'change_detected' });
        }

        db.run('UPDATE urls SET last_check = CURRENT_TIMESTAMP WHERE id = ?', [url.id]);
      } catch (e) {
        results.push({ url_id: url.id, status: 'error', error: e.message });
      }
    }

    saveDb();
    res.json({ scanned: allUrls.length, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Periodic Scanner ──────────────────────────────────────────────────────────
let scannerIntervalId = null;

function startPeriodicScanner(intervalMs) {
  if (scannerIntervalId) clearInterval(scannerIntervalId);
  scannerIntervalId = setInterval(async () => {
    console.log('[SCANNER] Periodic scan triggered');
    try {
      const allUrls = rowsToObjects(db.exec('SELECT * FROM urls'));
      for (const url of allUrls) {
        try {
          const newContent = await fetchPageContent(url.url);
          const newHash = computeHash(newContent);
          const snapRows = rowsToObjects(db.exec(
            'SELECT * FROM snapshots WHERE url_id = ? ORDER BY created_at DESC LIMIT 1',
            [url.id]
          ));

          if (!snapRows.length) {
            db.run('INSERT INTO snapshots (url_id, content_hash, full_content) VALUES (?, ?, ?)', [
              url.id, newHash, newContent
            ]);
          } else if (snapRows[0].content_hash !== newHash) {
            const diffSummary = computeDiff(snapRows[0].full_content, newContent);
            db.run('INSERT INTO changes (url_id, snapshot_old, snapshot_new, diff_summary) VALUES (?, ?, ?, ?)', [
              url.id, snapRows[0].id, null, diffSummary
            ]);
            db.run('INSERT INTO snapshots (url_id, content_hash, full_content) VALUES (?, ?, ?)', [
              url.id, newHash, newContent
            ]);
            await sendChangeAlert(url, diffSummary);
          }

          db.run('UPDATE urls SET last_check = CURRENT_TIMESTAMP WHERE id = ?', [url.id]);
        } catch (e) {
          console.error(`[SCANNER] Error scanning URL ${url.id}:`, e.message);
        }
      }
      saveDb();
    } catch (err) {
      console.error('[SCANNER] Periodic scan error:', err.message);
    }
  }, intervalMs);

  console.log(`[SCANNER] Started — scans every ${intervalMs / 1000 / 60} min`);
}

// ─── Start ─────────────────────────────────────────────────────────────────────
initDb().then(() => {
  app.listen(PORT, () => {
    console.log(`[SERVER] Web Change Intelligence API running on port ${PORT}`);
    startPeriodicScanner(15 * 60 * 1000); // 15 minutes
  });
}).catch(err => {
  console.error('[SERVER] Failed to initialize DB:', err.message);
  process.exit(1);
});