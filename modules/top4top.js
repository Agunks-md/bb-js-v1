'use strict';

/**
 * Modul uploader top4top.io (terisolasi).
 * Tidak berisi logic Discord, downloader, maupun database.
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');

const UPLOAD_URL = 'https://top4top.io/index.php';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Link audio (m_) diprioritaskan, link p_ sebagai fallback.
const AUDIO_LINK_REGEX = /(?:https?:)?\/\/(?:[a-z0-9-]+\.)*top4top\.io\/m_[^\s"'<>]+/gi;
const FALLBACK_LINK_REGEX = /(?:https?:)?\/\/(?:[a-z0-9-]+\.)*top4top\.io\/p_[^\s"'<>]+/gi;

/**
 * Ubah awalan https:// (atau //) menjadi http://
 * @param {string} link
 * @returns {string}
 */
function toHttp(link) {
  let out = String(link || '').trim();
  if (out.startsWith('//')) out = `http:${out}`;
  return out.replace(/^https:\/\//i, 'http://');
}

function cleanLink(raw) {
  return toHttp(raw.replace(/&amp;/g, '&').replace(/[),.;\]]+$/, ''));
}

/**
 * Ekstrak link hasil upload dari HTML respon top4top.
 * @param {string} html
 * @returns {string|null}
 */
function extractLink(html) {
  const text = String(html || '');
  const audio = text.match(AUDIO_LINK_REGEX);
  if (audio && audio.length) return cleanLink(audio[0]);
  const fallback = text.match(FALLBACK_LINK_REGEX);
  if (fallback && fallback.length) return cleanLink(fallback[0]);
  return null;
}

/* ------------------------------------------------------------------ */
/* Nama file upload                                                    */
/* ------------------------------------------------------------------ */

function splitExt(fileName) {
  const ext = path.extname(fileName);
  return { base: ext ? fileName.slice(0, -ext.length) : fileName, ext: ext || '.mp3' };
}

/**
 * top4top menolak (HTTP 503) nama file berisi karakter 4-byte UTF-8 (emoji di luar BMP, mis. U+1F60D).
 * Hapus karakter di luar BMP; karakter lain (huruf non-latin, simbol BMP, tanda baca) tetap.
 * @param {string} fileName
 */
function safeUploadName(fileName) {
  const { base, ext } = splitExt(String(fileName || ''));
  const clean = base
    .replace(/[\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[\uFE0E\uFE0F\u200D]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return `${clean || 'audio'}${ext}`;
}

/** Versi paling aman: hanya ASCII (dipakai pada percobaan terakhir). */
function asciiUploadName(fileName) {
  const { base, ext } = splitExt(safeUploadName(fileName));
  const clean = base
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ._()#,!-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${clean || 'audio'}${ext}`;
}

/* ------------------------------------------------------------------ */
/* Antrean + retry                                                     */
/* ------------------------------------------------------------------ */

const MIN_INTERVAL_MS = 3000; // top4top membatasi upload beruntun
const MAX_ATTEMPTS = 4;
let queue = Promise.resolve();
let lastFinished = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Upload dijalankan berurutan dengan jeda minimal (aman untuk banyak user sekaligus). */
function enqueue(fn) {
  const run = queue.then(async () => {
    const wait = lastFinished + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await fn();
    } finally {
      lastFinished = Date.now();
    }
  });
  queue = run.catch(() => {});
  return run;
}

async function postOnce(filePath, size, fileName) {
  const form = new FormData();
  form.append('file_0_', fs.createReadStream(filePath), {
    filename: fileName,
    contentType: 'audio/mpeg',
    knownLength: size,
  });
  form.append('submitr', '[ رفع الملفات ]');

  const response = await axios.post(UPLOAD_URL, form, {
    headers: {
      ...form.getHeaders(),
      'Content-Length': form.getLengthSync(),
      'User-Agent': USER_AGENT,
      Origin: 'https://top4top.io',
      Referer: 'https://top4top.io/',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    timeout: 20 * 60 * 1000, // file mendekati 100 MB di koneksi lambat
    responseType: 'text',
    validateStatus: (status) => status >= 200 && status < 400,
  });

  const link = extractLink(response.data);
  if (!link) {
    const error = new Error(`link hasil tidak ditemukan pada respon (HTTP ${response.status})`);
    error.retryable = true; // biasanya karena dibatasi (rate limit)
    throw error;
  }
  return link;
}

function isRetryable(error) {
  if (error.retryable) return true;
  const status = error.response && error.response.status;
  if (status) return status === 408 || status === 429 || status >= 500;
  return true; // jaringan: timeout, ECONNRESET, dll.
}

/**
 * Upload file ke top4top.io (antre + retry + nama file aman).
 * @param {string} filePath  path file lokal
 * @param {string} [fileName] nama file yang dikirim (default: basename filePath)
 * @returns {Promise<string>} link hasil upload berawalan http://
 */
async function uploadFile(filePath, fileName) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`File untuk upload tidak ditemukan: ${filePath}`);
  }
  const { size } = fs.statSync(filePath);
  if (!size) throw new Error('File untuk upload kosong (0 byte).');

  const original = fileName || path.basename(filePath);
  const errors = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const name = attempt === MAX_ATTEMPTS ? asciiUploadName(original) : safeUploadName(original);
    try {
      return await enqueue(() => postOnce(filePath, size, name));
    } catch (error) {
      const status = error.response && error.response.status;
      errors.push(`#${attempt}${status ? ` HTTP ${status}` : ''}: ${error.message}`);
      if (!isRetryable(error) || attempt === MAX_ATTEMPTS) break;
      await sleep(3000 * 2 ** (attempt - 1)); // 3s, 6s, 12s
    }
  }

  throw new Error(
    `Upload ke top4top gagal setelah ${errors.length}x percobaan (ukuran file ${(size / 1048576).toFixed(2)} MB). ` +
      `Server top4top mungkin sedang sibuk, coba lagi nanti. [${errors.join(' | ')}]`
  );
}

module.exports = { uploadFile, extractLink, toHttp, safeUploadName, asciiUploadName };
