'use strict';

/**
 * Script pembersih otomatis (dijalankan via "prestart" di package.json).
 * - Memastikan folder temp/ dan database.json tersedia.
 * - Membersihkan semua file di temp/ kecuali .gitkeep.
 * - Menjalankan `npm prune --omit=dev`.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = __dirname;
const TEMP_DIR = path.join(ROOT, 'temp');
const GITKEEP = path.join(TEMP_DIR, '.gitkeep');
const DB_PATH = path.join(ROOT, 'database.json');

function ensureTempDir() {
  if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });
  if (!fs.existsSync(GITKEEP)) fs.writeFileSync(GITKEEP, '');
}

function ensureDatabase() {
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify({ history: [] }, null, 2), 'utf8');
    console.log('[start] database.json dibuat.');
    return;
  }
  try {
    const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
    if (!data || !Array.isArray(data.history)) throw new Error('struktur tidak valid');
  } catch (error) {
    const backup = path.join(ROOT, `database.corrupt-${Date.now()}.json`);
    fs.copyFileSync(DB_PATH, backup);
    fs.writeFileSync(DB_PATH, JSON.stringify({ history: [] }, null, 2), 'utf8');
    console.warn(`[start] database.json rusak (${error.message}), dicadangkan ke ${path.basename(backup)} dan direset.`);
  }
}

function cleanTempDir() {
  let removed = 0;
  for (const name of fs.readdirSync(TEMP_DIR)) {
    if (name === '.gitkeep') continue;
    try {
      fs.rmSync(path.join(TEMP_DIR, name), { recursive: true, force: true });
      removed += 1;
    } catch (error) {
      console.warn(`[start] Gagal menghapus temp/${name}: ${error.message}`);
    }
  }
  console.log(`[start] temp/ dibersihkan (${removed} item dihapus).`);
}

function pruneDevDependencies() {
  if (!fs.existsSync(path.join(ROOT, 'node_modules'))) {
    console.log('[start] node_modules belum ada, npm prune dilewati.');
    return;
  }
  try {
    execSync('npm prune --omit=dev', { cwd: ROOT, stdio: 'inherit' });
    console.log('[start] npm prune --omit=dev selesai.');
  } catch (error) {
    console.warn(`[start] npm prune gagal: ${error.message}`);
  }
}

/**
 * @param {{prune?: boolean}} [options]
 */
function prepare({ prune = true } = {}) {
  ensureTempDir();
  ensureDatabase();
  cleanTempDir();
  if (prune) pruneDevDependencies();
}

module.exports = { prepare, ensureTempDir, ensureDatabase, cleanTempDir, pruneDevDependencies };

if (require.main === module) {
  prepare({ prune: true });
}
