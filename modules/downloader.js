'use strict';

/**
 * Downloader audio 100% JavaScript (tanpa yt-dlp / Python).
 * - YouTube   : @distube/ytdl-core (fallback play-dl)
 * - Pencarian : youtube-sr (fallback @distube/ytdl-core search & play-dl)
 * - TikTok    : axios (TikWM API)
 * - SoundCloud: play-dl
 * - Spotify   : Playwright headless Chromium ke spotifydown.com (fallback YouTube berdasarkan metadata Spotify)
 * Semua output dikonversi ke .mp3 valid via ffmpeg-static + fluent-ffmpeg
 * dan diberi nama sesuai JUDUL ASLI media.
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('ffmpeg-static');
const play = require('play-dl');
const YouTube = require('youtube-sr').default;

if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);

const TEMP_DIR = path.join(__dirname, '..', 'temp');
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SPOTIFYDOWN_URL = 'https://spotifydown.com/';
const CONVERT_TIMEOUT_MS = 45 * 60 * 1000; // cukup untuk audio berdurasi beberapa jam
const DEFAULT_BITRATE = 192;
// top4top: MP3 tamu maks 100 MB (top4top.io/go.php?go=guide). Sisakan ruang untuk header multipart.
const MAX_MP3_BYTES = 95 * 1024 * 1024;
const MP3_BITRATES = [192, 160, 128, 112, 96, 80, 64, 56, 48, 40, 32]; // bitrate CBR valid MPEG-1 Layer III

const PLATFORMS = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  soundcloud: 'SoundCloud',
  spotify: 'Spotify',
};

const URL_PATTERNS = {
  youtube: /^https?:\/\/(?:[a-z0-9-]+\.)*(?:youtube\.com|youtu\.be)\//i,
  tiktok: /^https?:\/\/(?:[a-z0-9-]+\.)*tiktok\.com\//i,
  soundcloud: /^https?:\/\/(?:[a-z0-9-]+\.)*soundcloud\.(?:com|app\.goo\.gl)\//i,
  spotify: /^https?:\/\/(?:open\.spotify\.com|spotify\.link|spotify\.app\.link)\//i,
};

/* ------------------------------------------------------------------ */
/* Utilitas file & nama                                                */
/* ------------------------------------------------------------------ */

function ensureTempDir() {
  if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });
}

/**
 * Sanitasi judul agar aman dipakai sebagai nama file.
 * @param {string} title
 * @returns {string}
 */
function sanitizeFileName(title) {
  let name = String(title || '')
    .normalize('NFKC')
    .replace(/[\\/|]/g, '-')
    .replace(/[:*?"<>]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();

  if (name.length > 100) name = name.slice(0, 100).replace(/[.\s]+$/g, '').trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) name = `${name}_`;
  if (!name) throw new Error('Judul asli media tidak valid untuk dijadikan nama file.');
  return name;
}

function uniqueFilePath(baseName, ext) {
  let candidate = path.join(TEMP_DIR, `${baseName}${ext}`);
  let i = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(TEMP_DIR, `${baseName} (${i})${ext}`);
    i += 1;
  }
  return candidate;
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    /* abaikan */
  }
}

/**
 * Hapus file di folder temp/ (dipanggil setelah upload selesai).
 * @param {string} filePath
 */
async function cleanupFile(filePath) {
  if (!filePath) return;
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(TEMP_DIR) + path.sep)) return;
  if (path.basename(resolved) === '.gitkeep') return;
  try {
    await fs.promises.unlink(resolved);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function decodeHtml(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function cleanTitle(title) {
  return String(title || '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function resolveRedirect(url) {
  try {
    const res = await axios.get(url, {
      headers: { 'User-Agent': USER_AGENT },
      maxRedirects: 10,
      timeout: 20000,
      responseType: 'stream',
    });
    res.data.destroy();
    return (res.request && res.request.res && res.request.res.responseUrl) || url;
  } catch {
    return url;
  }
}

/* ------------------------------------------------------------------ */
/* Konversi MP3                                                        */
/* ------------------------------------------------------------------ */

function convertToMp3(input, outputPath, inputOptions = [], bitrate = DEFAULT_BITRATE) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        safeUnlink(outputPath);
        reject(error);
      } else {
        resolve(outputPath);
      }
    };

    const command = ffmpeg(input)
      .noVideo()
      .audioCodec('libmp3lame')
      .audioBitrate(bitrate)
      .audioChannels(2)
      .audioFrequency(44100)
      .format('mp3')
      .on('error', (err) => finish(new Error(`Konversi FFmpeg gagal: ${err.message}`)))
      .on('end', () => finish());

    if (inputOptions.length) command.inputOptions(inputOptions);

    if (input && typeof input === 'object' && typeof input.on === 'function') {
      input.on('error', (err) => {
        try {
          command.kill('SIGKILL');
        } catch {
          /* abaikan */
        }
        finish(new Error(`Stream sumber error: ${err.message}`));
      });
    }

    timer = setTimeout(() => {
      try {
        command.kill('SIGKILL');
      } catch {
        /* abaikan */
      }
      finish(new Error('Konversi FFmpeg melebihi batas waktu.'));
    }, CONVERT_TIMEOUT_MS);

    command.save(outputPath);
  });
}

function assertValidMp3(filePath) {
  const { size } = fs.statSync(filePath);
  if (size < 1024) throw new Error('File MP3 hasil konversi terlalu kecil / kosong.');
  const fd = fs.openSync(filePath, 'r');
  const header = Buffer.alloc(3);
  try {
    fs.readSync(fd, header, 0, 3, 0);
  } finally {
    fs.closeSync(fd);
  }
  const isId3 = header.toString('latin1') === 'ID3';
  const isFrameSync = header[0] === 0xff && (header[1] & 0xe0) === 0xe0;
  if (!isId3 && !isFrameSync) throw new Error('File hasil konversi bukan MP3 yang valid.');
}

/**
 * Konversi sumber (stream/URL/path) menjadi temp/<Judul Asli>.mp3
 * @returns {Promise<{title: string, filePath: string, fileName: string}>}
 */
async function finalizeMp3(title, input, inputOptions = []) {
  const realTitle = cleanTitle(title);
  if (!realTitle) throw new Error('Judul asli media tidak ditemukan.');
  ensureTempDir();
  const outputPath = uniqueFilePath(sanitizeFileName(realTitle), '.mp3');
  await convertToMp3(input, outputPath, inputOptions);
  try {
    assertValidMp3(outputPath);
    await shrinkToUploadLimit(outputPath);
  } catch (error) {
    safeUnlink(outputPath);
    throw error;
  }
  return { title: realTitle, filePath: outputPath, fileName: path.basename(outputPath) };
}

/**
 * Bitrate MP3 standar tertinggi yang membuat file berdurasi `seconds` tetap <= MAX_MP3_BYTES.
 * @returns {number|null} kbps, atau null jika bahkan bitrate terendah pun terlalu besar.
 */
function pickBitrate(seconds) {
  const maxKbps = (MAX_MP3_BYTES * 8) / seconds / 1000;
  return MP3_BITRATES.find((kbps) => kbps <= maxKbps) || null;
}

/** File > batas top4top (lagu/mix panjang) di-encode ulang dengan bitrate lebih rendah, menimpa file asli. */
async function shrinkToUploadLimit(filePath) {
  const { size } = fs.statSync(filePath);
  if (size <= MAX_MP3_BYTES) return;

  const seconds = (size * 8) / (DEFAULT_BITRATE * 1000); // hasil konversi selalu CBR DEFAULT_BITRATE
  const bitrate = pickBitrate(seconds);
  if (!bitrate) {
    throw new Error(
      `Durasi audio terlalu panjang (~${Math.round(seconds / 60)} menit). ` +
        `Batas upload top4top ${MAX_MP3_BYTES / 1048576} MB hanya cukup untuk audio sekitar ${Math.floor(
          (MAX_MP3_BYTES * 8) / (MP3_BITRATES[MP3_BITRATES.length - 1] * 1000) / 60
        )} menit.`
    );
  }

  const smallerPath = `${filePath}.small.mp3`;
  await convertToMp3(filePath, smallerPath, [], bitrate);
  assertValidMp3(smallerPath);
  fs.renameSync(smallerPath, filePath);
}

/* ------------------------------------------------------------------ */
/* YouTube                                                             */
/* ------------------------------------------------------------------ */

let ytdlCache = null;
function getYtdl() {
  if (ytdlCache) return ytdlCache;
  const mod = require('@distube/ytdl-core');
  if (mod && typeof mod.Ytdl === 'function') {
    // API v5+
    const instance = new mod.Ytdl();
    ytdlCache = {
      getInfo: (url) => instance.getInfo(url),
      download: (info) =>
        instance.download(info, { quality: 'highestaudio', filter: { hasAudio: true, hasVideo: false } }),
      search: async (query) => {
        const results = await instance.search(query, { limit: 1 });
        return results && results[0] ? { title: results[0].title, url: results[0].url } : null;
      },
    };
  } else {
    // API v4
    const ytdl = mod.default || mod;
    ytdlCache = {
      getInfo: (url) => ytdl.getInfo(url),
      download: (info) =>
        ytdl.downloadFromInfo(info, { filter: 'audioonly', quality: 'highestaudio', highWaterMark: 1 << 25 }),
      search: null,
    };
  }
  return ytdlCache;
}

/**
 * Cari video YouTube.
 * @param {string} query
 * @returns {Promise<{title: string, url: string}>}
 */
async function searchYouTube(query) {
  const errors = [];

  try {
    const video = await YouTube.searchOne(query, 'video', false);
    if (video && (video.url || video.id)) {
      return { title: video.title, url: video.url || `https://www.youtube.com/watch?v=${video.id}` };
    }
  } catch (error) {
    errors.push(`youtube-sr: ${error.message}`);
  }

  try {
    const yt = getYtdl();
    if (yt.search) {
      const hit = await yt.search(query);
      if (hit) return hit;
    }
  } catch (error) {
    errors.push(`ytdl-core: ${error.message}`);
  }

  try {
    const results = await play.search(query, { limit: 1, source: { youtube: 'video' } });
    if (results && results[0]) return { title: results[0].title, url: results[0].url };
  } catch (error) {
    errors.push(`play-dl: ${error.message}`);
  }

  throw new Error(
    `Tidak ditemukan hasil YouTube untuk "${query}".${errors.length ? ` (${errors.join(' | ')})` : ''}`
  );
}

/**
 * Cari beberapa video YouTube sekaligus (untuk dipilih pengguna).
 * Urutan sumber: @distube/ytdl-core -> play-dl -> youtube-sr.
 * @param {string} query
 * @param {number} [limit=10]
 * @returns {Promise<Array<{title: string, url: string, channel: string, duration: number, views: number}>>}
 */
async function searchYouTubeMany(query, limit = 10) {
  const errors = [];
  const finish = (list) =>
    list.filter((v) => v.url && v.title).filter((v, i, arr) => arr.findIndex((x) => x.url === v.url) === i);

  try {
    const mod = require('@distube/ytdl-core');
    if (mod && typeof mod.Ytdl === 'function') {
      const results = await new mod.Ytdl().search(query, { limit });
      const list = finish(
        (results || [])
          .filter((r) => !r.isLive && !r.isUpcoming)
          .map((r) => ({
            title: cleanTitle(r.title),
            url: r.url || (r.id ? `https://www.youtube.com/watch?v=${r.id}` : ''),
            channel: cleanTitle(r.author && r.author.name),
            duration: Number(r.lengthSeconds) || 0,
            views: Number(r.viewCount) || 0,
          }))
      );
      if (list.length) return list;
    }
  } catch (error) {
    errors.push(`ytdl-core: ${error.message}`);
  }

  try {
    const results = await play.search(query, { limit, source: { youtube: 'video' } });
    const list = finish(
      (results || []).map((r) => ({
        title: cleanTitle(r.title),
        url: r.url,
        channel: cleanTitle(r.channel && r.channel.name),
        duration: Number(r.durationInSec) || 0,
        views: Number(r.views) || 0,
      }))
    );
    if (list.length) return list;
  } catch (error) {
    errors.push(`play-dl: ${error.message}`);
  }

  try {
    const results = await YouTube.search(query, { type: 'video', limit, safeSearch: false });
    const list = finish(
      (results || []).map((r) => ({
        title: cleanTitle(r.title),
        url: r.url || (r.id ? `https://www.youtube.com/watch?v=${r.id}` : ''),
        channel: cleanTitle(r.channel && r.channel.name),
        duration: Math.round((Number(r.duration) || 0) / 1000),
        views: Number(r.views) || 0,
      }))
    );
    if (list.length) return list;
  } catch (error) {
    errors.push(`youtube-sr: ${error.message}`);
  }

  throw new Error(
    `Tidak ditemukan hasil YouTube untuk "${query}".${errors.length ? ` (${errors.join(' | ')})` : ''}`
  );
}

/**
 * Download audio YouTube -> mp3.
 * @param {string} url
 * @param {{titleOverride?: string}} [options]
 */
async function downloadYouTube(url, { titleOverride } = {}) {
  const errors = [];

  try {
    const yt = getYtdl();
    const info = await yt.getInfo(url);
    const title = titleOverride || (info.videoDetails && info.videoDetails.title);
    return await finalizeMp3(title, yt.download(info));
  } catch (error) {
    errors.push(`ytdl-core: ${error.message}`);
  }

  try {
    const info = await play.video_info(url);
    const title = titleOverride || info.video_details.title;
    const source = await play.stream_from_info(info, { discordPlayerCompatibility: false });
    return await finalizeMp3(title, source.stream);
  } catch (error) {
    errors.push(`play-dl: ${error.message}`);
  }

  throw new Error(`Gagal download YouTube. ${errors.join(' | ')}`);
}

/* ------------------------------------------------------------------ */
/* TikTok                                                              */
/* ------------------------------------------------------------------ */

async function tiktokOembedTitle(url) {
  try {
    const { data } = await axios.get('https://www.tiktok.com/oembed', {
      params: { url },
      headers: { 'User-Agent': USER_AGENT },
      timeout: 15000,
    });
    return cleanTitle(data && data.title);
  } catch {
    return '';
  }
}

const TIKWM_ENDPOINTS = ['https://www.tikwm.com/api/', 'https://tikwm.com/api/'];
const TIKWM_MIN_INTERVAL_MS = 1100; // API gratis TikWM: maksimal 1 request/detik
const TIKWM_MAX_ATTEMPTS = 5;
let tikwmQueue = Promise.resolve();
let tikwmLastCall = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Jalankan fn secara berurutan dengan jeda minimal antar-request ke TikWM (aman untuk banyak user sekaligus). */
function tikwmThrottle(fn) {
  const run = tikwmQueue.then(async () => {
    const wait = tikwmLastCall + TIKWM_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await fn();
    } finally {
      tikwmLastCall = Date.now();
    }
  });
  tikwmQueue = run.catch(() => {});
  return run;
}

function isRetryableHttpError(error) {
  const status = error && error.response && error.response.status;
  if (status) return status === 408 || status === 425 || status === 429 || status >= 500;
  // Tanpa status = masalah jaringan (timeout, ECONNRESET, DNS, dll).
  return true;
}

/**
 * Ambil data video dari TikWM dengan retry + backoff (menangani 503/429/timeout/limit sementara).
 * @param {string} url
 */
async function fetchTikwmData(url) {
  const body = new URLSearchParams({ url, hd: '1' }).toString();
  const errors = [];

  for (let attempt = 1; attempt <= TIKWM_MAX_ATTEMPTS; attempt += 1) {
    const endpoint = TIKWM_ENDPOINTS[(attempt - 1) % TIKWM_ENDPOINTS.length];
    let retryable = true;
    try {
      const { data } = await tikwmThrottle(() =>
        axios.post(endpoint, body, {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'User-Agent': USER_AGENT,
          },
          timeout: 30000,
        })
      );
      if (data && data.code === 0 && data.data) return data.data;

      const msg = (data && data.msg) || 'respon tidak valid';
      // Pesan "limit" bersifat sementara; selain itu (link salah/video privat/dihapus) tidak perlu diulang.
      retryable = /limit|busy|too many|try again/i.test(msg);
      errors.push(`TikWM: ${msg}`);
    } catch (error) {
      retryable = isRetryableHttpError(error);
      const status = error.response && error.response.status;
      errors.push(`TikWM${status ? ` HTTP ${status}` : ''}: ${error.message}`);
    }

    if (!retryable) break;
    if (attempt < TIKWM_MAX_ATTEMPTS) await sleep(Math.min(1500 * 2 ** (attempt - 1), 10000));
  }

  const last = errors[errors.length - 1] || '';
  if (/HTTP (5\d\d|429)|timeout|ECONN|ETIMEDOUT|socket|limit/i.test(last)) {
    throw new Error(
      `Server downloader TikTok (TikWM) sedang sibuk / tidak tersedia setelah ${errors.length}x percobaan. ` +
        `Coba lagi beberapa menit lagi. (${last})`
    );
  }
  throw new Error(`Gagal mengambil data TikTok: ${last.replace(/^TikWM:\s*/, '') || 'respon tidak valid'}`);
}

async function downloadTikTokViaTikwm(url) {
  const d = await fetchTikwmData(url);
  const music = d.music_info || {};
  let title = cleanTitle(d.title);
  if (!title) title = await tiktokOembedTitle(url);
  if (!title && music.title) title = cleanTitle(`${music.title}${music.author ? ` - ${music.author}` : ''}`);
  if (!title && d.author && d.author.unique_id) title = `TikTok @${d.author.unique_id}`;
  if (!title) throw new Error('Judul asli media TikTok tidak ditemukan.');

  const absolute = (u) => {
    if (!u) return null;
    if (/^https?:\/\//i.test(u)) return u;
    return `https://www.tikwm.com${u.startsWith('/') ? '' : '/'}${u}`;
  };
  const sources = [absolute(d.play), absolute(d.hdplay), absolute(d.music)].filter(Boolean);
  if (!sources.length) throw new Error('Link media TikTok tidak tersedia.');

  // Coba tiap sumber media; tiap sumber diulang sekali bila errornya sementara (5xx/429/jaringan).
  const errors = [];
  for (const src of sources) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const res = await axios.get(src, {
          responseType: 'stream',
          headers: { 'User-Agent': USER_AGENT, Referer: 'https://www.tikwm.com/' },
          timeout: 60000,
          maxRedirects: 10,
        });
        return await finalizeMp3(title, res.data);
      } catch (error) {
        const status = error.response && error.response.status;
        errors.push(`${status ? `HTTP ${status}: ` : ''}${error.message}`);
        if (!error.response || !isRetryableHttpError(error) || attempt === 2) break;
        await sleep(2000);
      }
    }
  }
  throw new Error(`Gagal download audio TikTok: ${errors.join(' | ')}`);
}

const TIKTOK_MAX_MEDIA_BYTES = 200 * 1024 * 1024;

/**
 * Cadangan: buka halaman TikTok dengan Playwright (headless Chromium), baca data
 * __UNIVERSAL_DATA_FOR_REHYDRATION__, lalu unduh media memakai cookie sesi browser yang sama.
 * Urutan media: video (audio asli video) -> musik.
 * @param {string} url
 */
async function downloadTikTokViaBrowser(url) {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    throw new Error('Package playwright belum terpasang.');
  }

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });

  let rawPath = null;
  try {
    const context = await browser.newContext({ userAgent: USER_AGENT, locale: 'en-US' });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page
      .waitForSelector('#__UNIVERSAL_DATA_FOR_REHYDRATION__', { state: 'attached', timeout: 30000 })
      .catch(() => {});
    const raw = await page.evaluate(() => {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      return el ? el.textContent : null;
    });
    if (!raw) throw new Error('data video tidak ditemukan di halaman TikTok (mungkin diblokir captcha).');

    const scope = (JSON.parse(raw) || {}).__DEFAULT_SCOPE__ || {};
    const detail = scope['webapp.video-detail'];
    if (!detail || detail.statusCode !== 0 || !detail.itemInfo || !detail.itemInfo.itemStruct) {
      throw new Error(
        `video tidak tersedia (privat / dihapus / link salah)${detail ? ` [status ${detail.statusCode}]` : ''}.`
      );
    }
    const item = detail.itemInfo.itemStruct;
    const video = item.video || {};
    const music = item.music || {};

    let title = cleanTitle(item.desc);
    if (!title) title = await tiktokOembedTitle(page.url());
    if (!title && music.title) title = cleanTitle(`${music.title}${music.authorName ? ` - ${music.authorName}` : ''}`);
    if (!title && item.author && item.author.uniqueId) title = `TikTok @${item.author.uniqueId}`;
    if (!title) throw new Error('Judul asli media TikTok tidak ditemukan.');

    const sources = [video.playAddr, video.downloadAddr, music.playUrl].filter(Boolean);
    if (!sources.length) throw new Error('link media tidak tersedia di halaman TikTok.');

    ensureTempDir();
    const errors = [];
    for (const src of sources) {
      try {
        const res = await context.request.get(src, {
          headers: { Referer: 'https://www.tiktok.com/' },
          timeout: 120000,
          maxRedirects: 10,
        });
        if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
        const body = await res.body();
        if (body.length < 1024) throw new Error('file media terlalu kecil / kosong');
        if (body.length > TIKTOK_MAX_MEDIA_BYTES) throw new Error('file media terlalu besar');
        rawPath = uniqueFilePath(`${sanitizeFileName(title)}.source`, '.bin');
        await fs.promises.writeFile(rawPath, body);
        return await finalizeMp3(title, rawPath);
      } catch (error) {
        errors.push(error.message);
        safeUnlink(rawPath);
        rawPath = null;
      }
    }
    throw new Error(`gagal mengunduh media: ${errors.join(' | ')}`);
  } finally {
    safeUnlink(rawPath);
    await browser.close().catch(() => {});
  }
}

/**
 * Download audio TikTok -> mp3. Sumber utama TikWM (dengan retry), cadangan Playwright.
 * @param {string} url
 */
async function downloadTikTok(url) {
  const errors = [];
  try {
    return await downloadTikTokViaTikwm(url);
  } catch (error) {
    errors.push(error.message);
  }

  try {
    return await downloadTikTokViaBrowser(url);
  } catch (error) {
    errors.push(`Cadangan browser: ${error.message}`);
  }
  throw new Error(errors.join(' || '));
}

/* ------------------------------------------------------------------ */
/* SoundCloud                                                          */
/* ------------------------------------------------------------------ */

let soundcloudClientId = null;
async function ensureSoundCloudToken({ refresh = false } = {}) {
  if (soundcloudClientId && !refresh) return soundcloudClientId;
  const clientId = await play.getFreeClientID();
  if (!clientId) throw new Error('client_id SoundCloud tidak ditemukan.');
  await play.setToken({ soundcloud: { client_id: clientId } });
  soundcloudClientId = clientId;
  return clientId;
}

const SOUNDCLOUD_API = 'https://api-v2.soundcloud.com';

/** Urutan format: progressive (mp3 langsung) -> HLS AAC -> HLS lainnya. Preview 30 detik (snipped) dilewati. */
function rankSoundCloudTranscodings(transcodings) {
  const rank = (t) => {
    const protocol = (t.format && t.format.protocol) || '';
    const mime = (t.format && t.format.mime_type) || '';
    if (protocol === 'progressive') return 0;
    if (protocol === 'hls' && /mp4a|aac|mp4/i.test(mime)) return 1;
    if (protocol === 'hls' && /mpeg/i.test(mime)) return 2;
    return 3;
  };
  return (transcodings || [])
    .filter((t) => t && t.url && !t.snipped)
    .sort((a, b) => rank(a) - rank(b));
}

async function soundcloudApiGet(url, params) {
  const clientId = await ensureSoundCloudToken();
  try {
    return (await axios.get(url, { params: { ...params, client_id: clientId }, timeout: 20000 })).data;
  } catch (error) {
    const status = error.response && error.response.status;
    if (status !== 401 && status !== 403) throw error;
    // client_id kedaluwarsa -> ambil yang baru lalu ulangi sekali.
    const fresh = await ensureSoundCloudToken({ refresh: true });
    return (await axios.get(url, { params: { ...params, client_id: fresh }, timeout: 20000 })).data;
  }
}

/**
 * Download langsung lewat API v2 SoundCloud (resolve -> transcoding -> stream URL -> ffmpeg).
 * @param {string} url link track SoundCloud
 */
async function downloadSoundCloudDirect(url) {
  const track = await soundcloudApiGet(`${SOUNDCLOUD_API}/resolve`, { url });
  if (!track || track.kind !== 'track') {
    throw new Error('Link SoundCloud harus berupa track (bukan playlist/profil).');
  }
  const title = cleanTitle(track.title) || (await soundcloudOembedTitle(url));
  const transcodings = rankSoundCloudTranscodings(track.media && track.media.transcodings);
  if (!transcodings.length) throw new Error('track tidak menyediakan stream penuh (mungkin khusus Go+ / diblokir).');

  const errors = [];
  for (const transcoding of transcodings) {
    try {
      const params = track.track_authorization ? { track_authorization: track.track_authorization } : {};
      const stream = await soundcloudApiGet(transcoding.url, params);
      if (!stream || !stream.url) throw new Error('URL stream kosong');
      return await finalizeMp3(title, stream.url, ['-user_agent', USER_AGENT]);
    } catch (error) {
      const status = error.response && error.response.status;
      errors.push(`${transcoding.format && transcoding.format.mime_type}${status ? ` HTTP ${status}` : ''}: ${error.message}`);
    }
  }
  throw new Error(`semua format stream gagal (${errors.join(' | ')})`);
}

async function soundcloudOembedTitle(url) {
  try {
    const { data } = await axios.get('https://soundcloud.com/oembed', {
      params: { format: 'json', url },
      timeout: 15000,
    });
    return cleanTitle(data && data.title);
  } catch {
    return '';
  }
}

async function downloadSoundCloud(inputUrl) {
  let url = inputUrl;
  if (/^https?:\/\/(on\.soundcloud\.com|soundcloud\.app\.goo\.gl)\//i.test(url)) url = await resolveRedirect(url);
  url = url.split('?')[0];

  const errors = [];
  try {
    return await downloadSoundCloudDirect(url);
  } catch (error) {
    if (/playlist\/profil/.test(error.message)) throw error;
    errors.push(`API SoundCloud: ${error.message}`);
  }

  try {
    await ensureSoundCloudToken();
    const type = await play.so_validate(url);
    if (type === 'playlist') throw new Error('Link SoundCloud harus berupa track (bukan playlist/profil).');

    const info = await play.soundcloud(url);
    if (info.type && info.type !== 'track') throw new Error('Link SoundCloud harus berupa track (bukan playlist/profil).');
    const title = cleanTitle(info.name) || (await soundcloudOembedTitle(url));
    const source = await play.stream_from_info(info);
    return await finalizeMp3(title, source.stream);
  } catch (error) {
    if (/playlist\/profil/.test(error.message)) throw error;
    errors.push(`play-dl: ${error.message}`);
  }

  // Fallback: judul asli dari oEmbed resmi SoundCloud, audio dicari di YouTube.
  const title = await soundcloudOembedTitle(url);
  if (!title) throw new Error(`Gagal download SoundCloud. ${errors.join(' | ')}`);
  try {
    const hit = await searchYouTube(title.replace(/\s+by\s+/i, ' '));
    return await downloadYouTube(hit.url, { titleOverride: title });
  } catch (error) {
    errors.push(`fallback YouTube: ${error.message}`);
  }
  throw new Error(`Gagal download SoundCloud. ${errors.join(' | ')}`);
}

/* ------------------------------------------------------------------ */
/* Spotify                                                             */
/* ------------------------------------------------------------------ */

async function getSpotifyMetadata(trackUrl) {
  const meta = { track: '', artist: '', duration: 0 };

  // Sumber utama: halaman embed resmi Spotify (__NEXT_DATA__ berisi judul & artis).
  try {
    const id = trackUrl.split('/track/')[1];
    const { data: html } = await axios.get(`https://open.spotify.com/embed/track/${id}`, {
      headers: { 'User-Agent': USER_AGENT },
      timeout: 20000,
    });
    const m = String(html).match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (m) {
      const json = JSON.parse(m[1]);
      const entity = json && json.props && json.props.pageProps && json.props.pageProps.state
        && json.props.pageProps.state.data && json.props.pageProps.state.data.entity;
      if (entity) {
        meta.track = cleanTitle(entity.name || entity.title);
        if (Array.isArray(entity.artists)) {
          meta.artist = cleanTitle(entity.artists.map((a) => a && a.name).filter(Boolean).join(', '));
        }
        if (Number(entity.duration) > 0) meta.duration = Math.round(Number(entity.duration) / 1000);
      }
    }
  } catch {
    /* lanjut ke halaman track */
  }
  if (meta.track && meta.artist) return meta;

  try {
    const { data: html } = await axios.get(trackUrl, {
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' },
      timeout: 20000,
    });
    const pick = (re) => {
      const m = String(html).match(re);
      return m ? cleanTitle(decodeHtml(m[1])) : '';
    };
    const pageTitle = pick(/<title>([^<]+)<\/title>/i);
    const fromTitle = pageTitle.match(/^(.+?) - (?:song|single|lagu)(?: and lyrics)? by (.+?) \| Spotify$/i);
    if (fromTitle) {
      meta.track = fromTitle[1].trim();
      meta.artist = fromTitle[2].trim();
    }
    if (!meta.track) meta.track = pick(/<meta\s+property="og:title"\s+content="([^"]*)"/i);
    if (!meta.artist) meta.artist = pick(/<meta\s+name="music:musician_description"\s+content="([^"]*)"/i);
    if (!meta.artist) {
      const desc = pick(/<meta\s+property="og:description"\s+content="([^"]*)"/i).replace(
        /^Listen to .*? on Spotify\.\s*/i,
        ''
      );
      const parts = desc.split('·').map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) meta.artist = /^(song|lagu|single)$/i.test(parts[0]) ? parts[1] : parts[0];
    }
  } catch {
    /* lanjut ke oEmbed */
  }

  if (!meta.track) {
    try {
      const { data } = await axios.get('https://open.spotify.com/oembed', { params: { url: trackUrl }, timeout: 15000 });
      meta.track = cleanTitle(data && data.title);
    } catch {
      /* abaikan */
    }
  }

  return meta;
}

function buildSpotifyTitle(meta, apiMeta) {
  const track = meta.track || (apiMeta && cleanTitle(apiMeta.title)) || '';
  const artist = meta.artist || (apiMeta && cleanTitle(apiMeta.artists || apiMeta.artist)) || '';
  if (!track) return '';
  return artist ? `${artist} - ${track}` : track;
}

/**
 * Ambil audio dari spotifydown.com memakai Playwright headless Chromium.
 * @returns {Promise<{link?: string, rawPath?: string, metadata?: object}>}
 */
async function fetchViaSpotifyDown(trackUrl, rawPathBase) {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    throw new Error('Package playwright belum terpasang.');
  }

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });

  try {
    const context = await browser.newContext({ userAgent: USER_AGENT, acceptDownloads: true, locale: 'en-US' });
    const page = await context.newPage();

    let apiData = null;
    page.on('response', async (response) => {
      try {
        if (!/spotifydown/i.test(response.url())) return;
        const type = response.headers()['content-type'] || '';
        if (!type.includes('application/json')) return;
        const json = await response.json();
        if (json && (json.link || json.metadata)) apiData = { ...(apiData || {}), ...json };
      } catch {
        /* abaikan */
      }
    });

    let downloadEvent = null;
    page.on('download', (download) => {
      downloadEvent = download;
    });

    await page.goto(SPOTIFYDOWN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    // spotifydown kini sering redirect ke situs lain (mis. open.spotify.com) -> gagal cepat, jangan tunggu 90 detik.
    const landedHost = new URL(page.url()).hostname;
    if (!/spotifydown/i.test(landedHost)) {
      throw new Error(`spotifydown.com tidak tersedia (dialihkan ke ${landedHost}).`);
    }

    const input = page
      .locator('input[type="text"], input[type="url"], input[type="search"], input:not([type])')
      .first();
    await input.waitFor({ state: 'visible', timeout: 30000 });
    await input.fill(trackUrl);

    const submit = page.locator('button[type="submit"], button:has-text("Download"), button:has-text("Submit")').first();
    try {
      await submit.click({ timeout: 15000 });
    } catch {
      await input.press('Enter');
    }

    const deadline = Date.now() + 90000;
    let clickedTrackButton = false;

    while (Date.now() < deadline) {
      if (apiData && apiData.link) return { link: apiData.link, metadata: apiData.metadata };

      if (downloadEvent) {
        const suggested = path.extname(downloadEvent.suggestedFilename() || '') || '.src';
        const rawPath = `${rawPathBase}${suggested}`;
        await downloadEvent.saveAs(rawPath);
        return { rawPath, metadata: apiData && apiData.metadata };
      }

      const href = await page
        .evaluate(() => {
          const anchors = Array.from(document.querySelectorAll('a[href]')).map((a) => a.href);
          return anchors.find((h) => /\.mp3(\?|$)/i.test(h)) || null;
        })
        .catch(() => null);
      if (href) return { link: href, metadata: apiData && apiData.metadata };

      if (!clickedTrackButton) {
        const candidates = page.locator('a, button').filter({ hasText: /download/i });
        const count = await candidates.count().catch(() => 0);
        for (let i = count - 1; i >= 0; i -= 1) {
          const candidate = candidates.nth(i);
          const visible = await candidate.isVisible().catch(() => false);
          if (!visible) continue;
          const isSubmit = await candidate.evaluate((el) => el.getAttribute('type') === 'submit').catch(() => false);
          if (isSubmit) continue;
          await candidate.click({ timeout: 5000 }).catch(() => {});
          clickedTrackButton = true;
          break;
        }
      }

      await page.waitForTimeout(1000);
    }

    throw new Error('spotifydown.com tidak memberikan link download dalam batas waktu.');
  } finally {
    await browser.close().catch(() => {});
  }
}

async function downloadSpotify(inputUrl) {
  let url = inputUrl;
  if (/^https?:\/\/(spotify\.link|spotify\.app\.link)\//i.test(url)) url = await resolveRedirect(url);

  const match = url.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/i);
  if (!match) throw new Error('Link Spotify harus berupa link track (open.spotify.com/track/...).');
  const trackUrl = `https://open.spotify.com/track/${match[1]}`;

  const meta = await getSpotifyMetadata(trackUrl);
  const errors = [];

  ensureTempDir();
  const rawBase = path.join(TEMP_DIR, `${sanitizeFileName(meta.track || `Spotify ${match[1]}`)}.source`);

  try {
    const result = await fetchViaSpotifyDown(trackUrl, rawBase);
    const title = buildSpotifyTitle(meta, result.metadata);
    if (!title) throw new Error('Judul asli lagu Spotify tidak ditemukan.');

    if (result.rawPath) {
      try {
        return await finalizeMp3(title, result.rawPath);
      } finally {
        safeUnlink(result.rawPath);
      }
    }

    const res = await axios.get(result.link, {
      responseType: 'stream',
      headers: { 'User-Agent': USER_AGENT, Referer: SPOTIFYDOWN_URL },
      timeout: 60000,
      maxRedirects: 10,
    });
    return await finalizeMp3(title, res.data);
  } catch (error) {
    errors.push(`spotifydown: ${error.message}`);
  }

  // Fallback: cari lagu yang sama di YouTube berdasarkan metadata Spotify (judul tetap judul asli Spotify).
  const title = buildSpotifyTitle(meta);
  if (!title) throw new Error(`Gagal download Spotify. ${errors.join(' | ')}`);
  try {
    // Pilih video terbaik dengan skor (judul, artis, channel resmi, kecocokan durasi Spotify, penalti cover/remix).
    let videoUrl = null;
    try {
      const { findYouTubeSources } = require('./musicSearch'); // lazy require: hindari dependensi melingkar
      const best = await findYouTubeSources({ title: meta.track, artist: meta.artist, duration: meta.duration }, 1);
      if (best[0]) videoUrl = best[0].url;
    } catch (error) {
      errors.push(`ranking YouTube: ${error.message}`);
    }
    if (!videoUrl) videoUrl = (await searchYouTube(`${meta.artist ? `${meta.artist} ` : ''}${meta.track} audio`)).url;
    return await downloadYouTube(videoUrl, { titleOverride: title });
  } catch (error) {
    errors.push(`fallback YouTube: ${error.message}`);
  }
  throw new Error(`Gagal download Spotify. ${errors.join(' | ')}`);
}

/* ------------------------------------------------------------------ */
/* Dispatcher                                                          */
/* ------------------------------------------------------------------ */

/**
 * Download media berdasarkan tipe platform.
 * @param {'youtube'|'tiktok'|'soundcloud'|'spotify'} type
 * @param {string} url
 * @returns {Promise<{title: string, filePath: string, fileName: string, source: string}>}
 */
async function downloadMedia(type, url) {
  const key = String(type || '').toLowerCase();
  if (!PLATFORMS[key]) throw new Error(`Tipe "${type}" tidak didukung.`);
  const link = String(url || '').trim();
  if (!URL_PATTERNS[key].test(link)) {
    throw new Error(`Link tidak sesuai dengan platform ${PLATFORMS[key]}.`);
  }

  const handlers = {
    youtube: downloadYouTube,
    tiktok: downloadTikTok,
    soundcloud: downloadSoundCloud,
    spotify: downloadSpotify,
  };
  const result = await handlers[key](link);
  return { ...result, source: PLATFORMS[key] };
}

module.exports = {
  TEMP_DIR,
  PLATFORMS,
  searchYouTube,
  searchYouTubeMany,
  downloadYouTube,
  downloadTikTok,
  downloadSoundCloud,
  downloadSpotify,
  downloadMedia,
  cleanupFile,
  sanitizeFileName,
};
