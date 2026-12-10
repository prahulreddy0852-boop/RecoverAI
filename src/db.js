import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let db = null;

export function getDb(dbPath = process.env.DB_PATH || path.join(process.cwd(), 'data', 'lostfound.db')) {
  if (db) return db;

  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  return db;
}

export function resetDbForTests(dbPath = ':memory:') {
  if (db) {
    try { db.close(); } catch {}
    db = null;
  }
  return getDb(dbPath);
}

function initSchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('lost', 'found')),
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'other',
      brand TEXT DEFAULT '',
      color TEXT DEFAULT '',
      hidden_details TEXT DEFAULT '',
      image_data TEXT DEFAULT '',
      image_features TEXT DEFAULT '{}',
      location_name TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      occurred_at TEXT NOT NULL,
      reporter_name TEXT NOT NULL,
      reporter_contact TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'MATCHED', 'VERIFIED', 'RECOVERED')),
      ai_tags TEXT DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      lost_item_id TEXT NOT NULL,
      found_item_id TEXT NOT NULL,
      overall_score REAL NOT NULL,
      image_score REAL NOT NULL,
      text_score REAL NOT NULL,
      location_score REAL NOT NULL,
      time_score REAL NOT NULL,
      score_breakdown TEXT DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'DETECTED' CHECK(status IN (
        'DETECTED', 'VERIFICATION_PENDING', 'VERIFIED', 'REJECTED', 'RECOVERY_SCHEDULED', 'RECOVERED'
      )),
      verification_questions TEXT DEFAULT '[]',
      verification_score REAL DEFAULT 0,
      handoff_location TEXT DEFAULT '',
      handoff_time TEXT DEFAULT '',
      handoff_code TEXT DEFAULT '',
      agent_notes TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (lost_item_id) REFERENCES items(id) ON DELETE CASCADE,
      FOREIGN KEY (found_item_id) REFERENCES items(id) ON DELETE CASCADE,
      UNIQUE(lost_item_id, found_item_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      recipient_contact TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      item_id TEXT,
      match_id TEXT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_logs (
      id TEXT PRIMARY KEY,
      agent_name TEXT NOT NULL,
      action TEXT NOT NULL,
      item_id TEXT,
      match_id TEXT,
      details TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);
}

function parseJson(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

export function hydrateItem(row) {
  if (!row) return null;
  return {
    ...row,
    image_features: parseJson(row.image_features, {}),
    ai_tags: parseJson(row.ai_tags, [])
  };
}

export function hydrateMatch(row) {
  if (!row) return null;
  return {
    ...row,
    score_breakdown: parseJson(row.score_breakdown, {}),
    verification_questions: parseJson(row.verification_questions, [])
  };
}

export function createItem(input) {
  const database = getDb();
  const id = input.id || `itm_${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const stmt = database.prepare(`
    INSERT INTO items (
      id, type, title, description, category, brand, color, hidden_details,
      image_data, image_features, location_name, latitude, longitude,
      occurred_at, reporter_name, reporter_contact, status, ai_tags, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    id,
    input.type,
    input.title,
    input.description,
    input.category || 'other',
    input.brand || '',
    input.color || '',
    input.hidden_details || '',
    input.image_data || '',
    JSON.stringify(input.image_features || {}),
    input.location_name,
    input.latitude ?? null,
    input.longitude ?? null,
    input.occurred_at || now,
    input.reporter_name,
    input.reporter_contact,
    input.status || 'OPEN',
    JSON.stringify(input.ai_tags || []),
    input.created_at || now
  );
  return getItemById(id);
}

export function getItemById(id) {
  const database = getDb();
  const row = database.prepare('SELECT * FROM items WHERE id = ?').get(id);
  return hydrateItem(row);
}

export function listItems({ type, status, category, search } = {}) {
  const database = getDb();
  const conditions = [];
  const params = [];

  if (type) {
    conditions.push('type = ?');
    params.push(type);
  }
  if (status) {
    conditions.push('status = ?');
    params.push(status);
  }
  if (category && category !== 'all') {
    conditions.push('category = ?');
    params.push(category);
  }
  if (search) {
    conditions.push('(LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(location_name) LIKE ? OR LOWER(brand) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q, q, q);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = database.prepare(`SELECT * FROM items ${where} ORDER BY created_at DESC`).all(...params);
  return rows.map(hydrateItem);
}

export function updateItemStatus(id, status) {
  const database = getDb();
  database.prepare('UPDATE items SET status = ? WHERE id = ?').run(status, id);
  return getItemById(id);
}

export function upsertMatch(input) {
  const database = getDb();
  const existing = database
    .prepare('SELECT * FROM matches WHERE lost_item_id = ? AND found_item_id = ?')
    .get(input.lost_item_id, input.found_item_id);

  const now = new Date().toISOString();

  if (existing) {
    database.prepare(`
      UPDATE matches SET
        overall_score = ?, image_score = ?, text_score = ?, location_score = ?, time_score = ?,
        score_breakdown = ?, agent_notes = ?, updated_at = ?
      WHERE id = ?
    `).run(
      input.overall_score,
      input.image_score,
      input.text_score,
      input.location_score,
      input.time_score,
      JSON.stringify(input.score_breakdown || {}),
      input.agent_notes || existing.agent_notes,
      now,
      existing.id
    );
    return getMatchById(existing.id);
  }

  const id = input.id || `mch_${randomUUID().slice(0, 8)}`;
  database.prepare(`
    INSERT INTO matches (
      id, lost_item_id, found_item_id, overall_score, image_score, text_score,
      location_score, time_score, score_breakdown, status, verification_questions,
      verification_score, handoff_location, handoff_time, handoff_code, agent_notes,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.lost_item_id,
    input.found_item_id,
    input.overall_score,
    input.image_score,
    input.text_score,
    input.location_score,
    input.time_score,
    JSON.stringify(input.score_breakdown || {}),
    input.status || 'DETECTED',
    JSON.stringify(input.verification_questions || []),
    input.verification_score ?? 0,
    input.handoff_location || '',
    input.handoff_time || '',
    input.handoff_code || '',
    input.agent_notes || '',
    now,
    now
  );
  return getMatchById(id);
}

export function getMatchById(id) {
  const database = getDb();
  const row = database.prepare('SELECT * FROM matches WHERE id = ?').get(id);
  if (!row) return null;
  const match = hydrateMatch(row);
  match.lost_item = getItemById(match.lost_item_id);
  match.found_item = getItemById(match.found_item_id);
  return match;
}

export function listMatches({ status, itemId } = {}) {
  const database = getDb();
  const conditions = [];
  const params = [];

  if (status && status !== 'all') {
    conditions.push('status = ?');
    params.push(status);
  }
  if (itemId) {
    conditions.push('(lost_item_id = ? OR found_item_id = ?)');
    params.push(itemId, itemId);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = database.prepare(`SELECT * FROM matches ${where} ORDER BY overall_score DESC, updated_at DESC`).all(...params);
  return rows.map((row) => {
    const m = hydrateMatch(row);
    m.lost_item = getItemById(m.lost_item_id);
    m.found_item = getItemById(m.found_item_id);
    return m;
  });
}

export function updateMatch(id, fields) {
  const database = getDb();
  const existing = database.prepare('SELECT * FROM matches WHERE id = ?').get(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const next = {
    status: fields.status ?? existing.status,
    verification_questions: fields.verification_questions !== undefined
      ? JSON.stringify(fields.verification_questions)
      : existing.verification_questions,
    verification_score: fields.verification_score ?? existing.verification_score,
    handoff_location: fields.handoff_location ?? existing.handoff_location,
    handoff_time: fields.handoff_time ?? existing.handoff_time,
    handoff_code: fields.handoff_code ?? existing.handoff_code,
    agent_notes: fields.agent_notes ?? existing.agent_notes,
    updated_at: now
  };

  database.prepare(`
    UPDATE matches SET
      status = ?, verification_questions = ?, verification_score = ?,
      handoff_location = ?, handoff_time = ?, handoff_code = ?,
      agent_notes = ?, updated_at = ?
    WHERE id = ?
  `).run(
    next.status,
    next.verification_questions,
    next.verification_score,
    next.handoff_location,
    next.handoff_time,
    next.handoff_code,
    next.agent_notes,
    next.updated_at,
    id
  );
  return getMatchById(id);
}

export function createNotification(input) {
  const database = getDb();
  const id = `ntf_${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  database.prepare(`
    INSERT INTO notifications (
      id, recipient_contact, recipient_name, item_id, match_id,
      type, title, message, is_read, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    id,
    input.recipient_contact,
    input.recipient_name,
    input.item_id || null,
    input.match_id || null,
    input.type,
    input.title,
    input.message,
    now
  );
  return database.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
}

export function listNotifications({ contact, unreadOnly } = {}) {
  const database = getDb();
  const conditions = [];
  const params = [];

  if (contact) {
    conditions.push('recipient_contact = ?');
    params.push(contact);
  }
  if (unreadOnly) {
    conditions.push('is_read = 0');
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return database.prepare(`SELECT * FROM notifications ${where} ORDER BY created_at DESC LIMIT 100`).all(...params);
}

export function markNotificationRead(id) {
  const database = getDb();
  database.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(id);
  return database.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
}

export function markAllNotificationsRead() {
  const database = getDb();
  database.prepare('UPDATE notifications SET is_read = 1 WHERE is_read = 0').run();
}

export function logAgentAction({ agent_name, action, item_id = null, match_id = null, details = {} }) {
  const database = getDb();
  const id = `log_${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  database.prepare(`
    INSERT INTO agent_logs (id, agent_name, action, item_id, match_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, agent_name, action, item_id, match_id, JSON.stringify(details), now);
  return { id, agent_name, action, item_id, match_id, details, created_at: now };
}

export function listAgentLogs(limit = 60) {
  const database = getDb();
  const rows = database.prepare('SELECT * FROM agent_logs ORDER BY created_at DESC LIMIT ?').all(limit);
  return rows.map((r) => ({ ...r, details: parseJson(r.details, {}) }));
}

export function getStats() {
  const database = getDb();
  const totalItems = database.prepare('SELECT COUNT(*) as c FROM items').get().c;
  const lostItems = database.prepare("SELECT COUNT(*) as c FROM items WHERE type = 'lost'").get().c;
  const foundItems = database.prepare("SELECT COUNT(*) as c FROM items WHERE type = 'found'").get().c;
  const totalMatches = database.prepare('SELECT COUNT(*) as c FROM matches').get().c;
  const verifiedMatches = database.prepare("SELECT COUNT(*) as c FROM matches WHERE status IN ('VERIFIED', 'RECOVERY_SCHEDULED', 'RECOVERED')").get().c;
  const recoveredItems = database.prepare("SELECT COUNT(*) as c FROM matches WHERE status = 'RECOVERED'").get().c;
  const unreadNotifications = database.prepare('SELECT COUNT(*) as c FROM notifications WHERE is_read = 0').get().c;
  return {
    totalItems,
    lostItems,
    foundItems,
    totalMatches,
    verifiedMatches,
    recoveredItems,
    unreadNotifications
  };
}
