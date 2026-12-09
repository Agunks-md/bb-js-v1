'use strict';

/**
 * Database lokal berbasis database.json.
 * Format entri: { title, link (http://), source, addedAt (WIB) }
 * Entri terbaru disimpan di index 0 (unshift).
 */

const fs = require('fs');
const path = require('path');
const { nowWIB } = require('./errorHandler');

const DB_PATH = path.join(__dirname, '..', 'database.json');

function ensureFile() {
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify({ history: [] }, null, 2), 'utf8');
  }
}

function load() {
  ensureFile();
  try {
    const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
    if (!data || typeof data !== 'object') return { history: [] };
    if (!Array.isArray(data.history)) data.history = [];
    return data;
  } catch (error) {
    // File rusak: cadangkan lalu mulai ulang agar bot tetap berjalan.
    const backup = DB_PATH.replace(/\.json$/, `.corrupt-${Date.now()}.json`);
    try {
      fs.copyFileSync(DB_PATH, backup);
    } catch {
      /* abaikan */
    }
    const fresh = { history: [] };
    save(fresh);
    return fresh;
  }
}

function save(data) {
  const tmp = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DB_PATH);
}

function normalize(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Cari entri berdasarkan judul.
 * @param {string} title
 * @param {{exact?: boolean}} [options]
 * @returns {object|null}
 */
function findByTitle(title, { exact = false } = {}) {
  const q = normalize(title);
  if (!q) return null;
  const { history } = load();
  const exactHit = history.find((entry) => normalize(entry.title) === q);
  if (exactHit || exact) return exactHit || null;
  if (q.length < 4) return null;
  return history.find((entry) => normalize(entry.title).includes(q)) || null;
}

/**
 * Tambah entri baru di urutan paling atas.
 * @param {{title: string, link: string, source: string}} item
 * @returns {object} entri yang tersimpan
 */
function addEntry({ title, link, source }) {
  const data = load();
  const entry = {
    title: String(title),
    link: String(link).replace(/^https:\/\//i, 'http://'),
    source: String(source),
    addedAt: nowWIB(),
  };
  data.history = data.history.filter((e) => e.link !== entry.link);
  data.history.unshift(entry);
  save(data);
  return entry;
}

function getHistory() {
  return load().history;
}

module.exports = {
  DB_PATH,
  ensureFile,
  findByTitle,
  addEntry,
  getHistory,
};
