'use strict';

/**
 * Pencarian lagu (metadata) + pemilihan sumber terbaik di YouTube.
 * - searchSongs(query)          : cari lagu berdasarkan judul / potongan lirik / nama artis / album.
 *                                 Sumber utama Deezer API (tanpa API key), fallback iTunes Search API.
 * - findYouTubeSources(song, n) : cari kandidat video YouTube untuk lagu terpilih lalu beri skor
 *                                 (kecocokan judul & artis, channel resmi, durasi, views, penalti cover/remix/dll).
 */

const axios = require('axios');
const { searchYouTubeMany } = require('./downloader');

const HTTP_TIMEOUT_MS = 15000;

// Kata yang menandakan versi "bukan asli". Dipenalti kecuali memang ada di kata kunci / judul lagu.
const ALT_VERSION_WORDS = [
  'cover', 'karaoke', 'remix', 'live', 'reaction', 'slowed', 'reverb', 'sped up', 'speed up', 'nightcore',
  '8d', 'instrumental', 'tutorial', 'chord', 'mashup', 'acoustic', 'tribute', 'piano', 'guitar', 'drum',
  'bass boosted', '1 hour', 'full album', 'medley', 'parody', 'versi',
];

function normalize(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function tokens(text) {
  return normalize(text).split(' ').filter(Boolean);
}

/** Proporsi token `needle` yang muncul di `haystack` (0..1). */
function coverage(needle, haystack) {
  const n = tokens(needle);
  if (!n.length) return 0;
  const hay = new Set(tokens(haystack));
  return n.filter((t) => hay.has(t)).length / n.length;
}

function containsPhrase(haystack, phrase) {
  return ` ${normalize(haystack)} `.includes(` ${normalize(phrase)} `);
}

function altWordsIn(text) {
  return ALT_VERSION_WORDS.filter((w) => containsPhrase(text, w));
}

/* ------------------------------------------------------------------ */
/* Pencarian lagu                                                      */
/* ------------------------------------------------------------------ */

function fromDeezerTrack(track, albumOverride) {
  const album = albumOverride || track.album || {};
  return {
    title: String(track.title || track.title_short || '').trim(),
    artist: String((track.artist && track.artist.name) || '').trim(),
    album: String(album.title || '').trim(),
    duration: Number(track.duration) || 0,
    cover: album.cover_medium || album.cover || null,
    link: track.link || null,
    source: 'Deezer',
  };
}

async function deezerSearchTracks(query, limit) {
  const { data } = await axios.get('https://api.deezer.com/search', {
    params: { q: query, limit },
    timeout: HTTP_TIMEOUT_MS,
  });
  if (data && data.error) throw new Error(`Deezer: ${data.error.message || 'error'}`);
  return ((data && data.data) || []).map((t) => fromDeezerTrack(t));
}

/**
 * Bila kata kunci terlihat seperti nama album (mis. "25 adele"), ambil lagu-lagu dari album tersebut.
 */
async function deezerAlbumTracks(query, limit) {
  const { data } = await axios.get('https://api.deezer.com/search/album', {
    params: { q: query, limit: 3 },
    timeout: HTTP_TIMEOUT_MS,
  });
  const albums = (data && data.data) || [];
  const album = albums.find((a) => {
    const titleCovered = coverage(a.title, query) === 1;
    const rest = tokens(query).filter((t) => !tokens(a.title).includes(t)).join(' ');
    const restIsArtist = !rest || coverage(rest, a.artist && a.artist.name) === 1;
    return titleCovered && restIsArtist;
  });
  if (!album) return [];

  const res = await axios.get(`https://api.deezer.com/album/${album.id}/tracks`, {
    params: { limit },
    timeout: HTTP_TIMEOUT_MS,
  });
  return ((res.data && res.data.data) || []).map((t) =>
    fromDeezerTrack({ ...t, artist: t.artist || album.artist }, album)
  );
}

async function itunesSearch(query, limit) {
  const { data } = await axios.get('https://itunes.apple.com/search', {
    params: { term: query, entity: 'song', limit },
    timeout: HTTP_TIMEOUT_MS,
  });
  return ((data && data.results) || []).map((r) => ({
    title: String(r.trackName || '').trim(),
    artist: String(r.artistName || '').trim(),
    album: String(r.collectionName || '').trim(),
    duration: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 0,
    cover: r.artworkUrl100 || null,
    link: r.trackViewUrl || null,
    source: 'iTunes',
  }));
}

function dedupeSongs(list) {
  const seen = new Set();
  return list.filter((song) => {
    if (!song.title) return false;
    const key = `${normalize(song.artist)}|${normalize(song.title)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Versi karaoke/cover/tribute digeser ke bawah (urutan relevansi lainnya tetap). */
function demoteAltVersions(list, query) {
  const wanted = new Set(altWordsIn(query));
  const isAlt = (s) => altWordsIn(`${s.title} ${s.album}`).some((w) => !wanted.has(w));
  return [...list.filter((s) => !isAlt(s)), ...list.filter(isAlt)];
}

/**
 * Cari lagu berdasarkan judul / lirik / nama artis / album.
 * @param {string} query
 * @param {number} [limit=5]
 * @returns {Promise<Array<{title: string, artist: string, album: string, duration: number, cover: string|null, link: string|null, source: string}>>}
 */
async function searchSongs(query, limit = 5) {
  const q = String(query || '').trim();
  if (!q) return [];

  const errors = [];
  const [tracksRes, albumRes] = await Promise.allSettled([deezerSearchTracks(q, 25), deezerAlbumTracks(q, limit)]);
  const tracks = tracksRes.status === 'fulfilled' ? tracksRes.value : [];
  const albumTracks = albumRes.status === 'fulfilled' ? albumRes.value : [];
  if (tracksRes.status === 'rejected') errors.push(`Deezer: ${tracksRes.reason.message}`);

  // Jika judul hasil teratas memang tertulis di kata kunci, utamakan hasil lagu; selain itu utamakan album.
  const titleMatched = tracks.slice(0, 3).some((t) => coverage(t.title, q) === 1);
  let merged = titleMatched || !albumTracks.length ? [...tracks, ...albumTracks] : [...albumTracks, ...tracks];
  merged = demoteAltVersions(dedupeSongs(merged), q);

  if (merged.length < limit) {
    try {
      merged = dedupeSongs([...merged, ...demoteAltVersions(await itunesSearch(q, 15), q)]);
    } catch (error) {
      errors.push(`iTunes: ${error.message}`);
    }
  }

  if (!merged.length && errors.length) {
    throw new Error(`Pencarian lagu gagal. ${errors.join(' | ')}`);
  }
  return merged.slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* Sumber YouTube                                                      */
/* ------------------------------------------------------------------ */

function scoreVideo(video, song) {
  const title = video.title || '';
  const channel = video.channel || '';
  let score = 0;

  if (song.title) {
    score += 40 * coverage(song.title, title);
    if (song.artist) {
      score += 20 * Math.max(coverage(song.artist, title), coverage(song.artist, channel));
      if (coverage(song.artist, channel) === 1) score += 10;
    }
  } else {
    score += 40 * coverage(song.query, `${title} ${channel}`);
  }

  if (/ - topic$/i.test(channel)) score += 12;
  if (/official/i.test(title)) score += 6;
  if (/\b(audio|lyrics?|lirik)\b/i.test(title)) score += 4;

  if (song.duration && video.duration) {
    const diff = Math.abs(song.duration - video.duration);
    if (diff <= 5) score += 20;
    else if (diff <= 15) score += 12;
    else if (diff <= 30) score += 5;
    else if (diff > 90) score -= 20;
  }
  if (video.duration > 15 * 60) score -= 40;

  const reference = `${song.title || ''} ${song.album || ''} ${song.query || ''}`;
  const allowed = new Set(altWordsIn(reference));
  const unwanted = altWordsIn(title).filter((w) => !allowed.has(w));
  score -= Math.min(unwanted.length, 2) * 25;

  if (video.views > 0) score += Math.min(Math.log10(video.views) * 2, 20);
  return score;
}

/**
 * Cari & urutkan kandidat sumber YouTube untuk lagu terpilih.
 * @param {{title?: string, artist?: string, album?: string, duration?: number, query?: string}} song
 *        Lagu hasil /search, atau `{ query }` untuk kata kunci bebas.
 * @param {number} [limit=5]
 */
async function findYouTubeSources(song, limit = 5) {
  const query = song.title ? `${song.artist ? `${song.artist} ` : ''}${song.title}` : String(song.query || '');
  if (!query.trim()) throw new Error('Kata kunci pencarian YouTube kosong.');

  const videos = await searchYouTubeMany(query, 15);
  return videos
    .map((video, index) => ({ video, index, score: scoreVideo(video, song) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map(({ video }) => video);
}

function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (!s) return '-';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

module.exports = { searchSongs, findYouTubeSources, formatDuration, normalize };
