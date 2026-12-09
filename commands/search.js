'use strict';

/**
 * /search [lagu]
 * 1) Kata kunci (judul / lirik / artis / album, boleh digabung) langsung dicari di YouTube
 *    -> tampilkan 5 video paling cocok -> user memilih.
 * 2) Download -> MP3 -> upload top4top -> simpan database -> kirim embed hasil.
 *
 * Keamanan alur:
 * - deferReply() dipanggil paling awal agar Discord tidak menampilkan "The application did not respond".
 * - Setiap klik tombol langsung di-acknowledge (update/deferUpdate) sebelum proses lambat.
 * - Setiap langkah jaringan diberi batas waktu.
 * - Satu user hanya boleh punya satu proses /search aktif.
 * - Error ditangkap di sini, dilaporkan ke owner, dan pesan diedit memakai token interaksi terbaru.
 */

const { SlashCommandBuilder, EmbedBuilder, MessageFlags, escapeMarkdown } = require('discord.js');
const downloader = require('../modules/downloader');
const top4top = require('../modules/top4top');
const database = require('../modules/database');
const musicSearch = require('../modules/musicSearch');
const errorHandler = require('../modules/errorHandler');
const { buildChoiceRows, awaitChoice } = require('../modules/picker');

const BOT_NAME = 'The Joko Tools';
const RESULT_LIMIT = 5;
const YOUTUBE_SEARCH_TIMEOUT_MS = 40 * 1000;

const activeUsers = new Set();

/* ------------------------------------------------------------------ */
/* Embed                                                               */
/* ------------------------------------------------------------------ */

/**
 * Embed hasil: judul asli bercetak tebal tepat di atas link http://, label "Judul:", dan platform.
 * @param {{title: string, link: string, source: string, addedAt?: string}} entry
 * @param {{fromDatabase?: boolean, user?: import('discord.js').User}} [options]
 */
function buildResultEmbed(entry, { fromDatabase = false, user } = {}) {
  const title = escapeMarkdown(String(entry.title)).slice(0, 1000);
  const embed = new EmbedBuilder()
    .setColor(fromDatabase ? 0x5865f2 : 0x57f287)
    .setTitle(fromDatabase ? '✅ Ditemukan di Database' : '✅ Berhasil Diproses')
    .setDescription(`Judul:\n**${title}**\n${entry.link}`)
    .addFields({ name: 'Platform', value: String(entry.source || '-'), inline: true })
    .setTimestamp();
  if (entry.addedAt) embed.addFields({ name: 'Ditambahkan', value: entry.addedAt, inline: true });
  if (user) embed.setFooter({ text: `Diminta oleh ${user.username}`, iconURL: user.displayAvatarURL() });
  return embed;
}

function esc(text, max = 200) {
  return escapeMarkdown(String(text || '-')).slice(0, max);
}

function footer(user) {
  return { text: `${BOT_NAME} • Diminta oleh ${user.username}`, iconURL: user.displayAvatarURL() };
}

function formatViews(views) {
  if (!views) return null;
  return `${new Intl.NumberFormat('id-ID', { notation: 'compact', maximumFractionDigits: 1 }).format(views)} views`;
}

function buildSourcesEmbed(query, videos, user) {
  const lines = videos.map((v, i) => {
    const meta = [
      v.channel ? `Channel: ${esc(v.channel, 80)}` : null,
      v.duration ? `Durasi: ${musicSearch.formatDuration(v.duration)}` : null,
      formatViews(v.views) ? formatViews(v.views) : null,
    ]
      .filter(Boolean)
      .join(' • ');
    const saved = database.findByTitle(v.title, { exact: true }) ? ' [tersimpan]' : '';
    return `**${i + 1}. ${esc(v.title)}**${saved}\n${meta}\n<${v.url}>`;
  });
  const hasSaved = lines.some((l) => l.includes(' [tersimpan]'));

  return new EmbedBuilder()
    .setColor(0xff0000)
    .setTitle('Hasil Pencarian YouTube')
    .setDescription(
      `Kata kunci: **${esc(query)}**\n\n${lines.join('\n\n')}\n\n` +
        `Tekan tombol **1–${videos.length}** untuk download & upload.` +
        (hasSaved ? '\n[tersimpan] = sudah ada di database (link langsung dikirim).' : '')
    )
    .setFooter(footer(user))
    .setTimestamp();
}

/* ------------------------------------------------------------------ */
/* Utilitas                                                            */
/* ------------------------------------------------------------------ */

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Download YouTube -> MP3 -> top4top -> database. File temp selalu dihapus. */
async function processYouTube(url) {
  let media = null;
  try {
    media = await downloader.downloadYouTube(url);
    const link = await top4top.uploadFile(media.filePath, media.fileName);
    return database.addEntry({ title: media.title, link, source: 'YouTube' });
  } finally {
    if (media) await downloader.cleanupFile(media.filePath);
  }
}

/* ------------------------------------------------------------------ */
/* Alur utama                                                          */
/* ------------------------------------------------------------------ */

/**
 * @param {import('discord.js').ChatInputCommandInteraction} interaction
 * @param {string} query
 * @param {{edit: (payload: object) => Promise<any>}} ctx  pengedit pesan dengan token interaksi terbaru
 */
async function runFlow(interaction, query, ctx) {
  const user = interaction.user;
  const expired = '❌ Waktu memilih habis. Jalankan `/search` lagi.';

  // Langkah 1: kata kunci langsung dicari di YouTube, diurutkan berdasarkan kecocokan judul/channel.
  await ctx.edit({ content: `Mencari **${esc(query)}** di YouTube...` });
  const videos = await withTimeout(
    musicSearch.findYouTubeSources({ query }, RESULT_LIMIT),
    YOUTUBE_SEARCH_TIMEOUT_MS,
    'Pencarian YouTube melebihi batas waktu, coba lagi.'
  );
  if (!videos.length) {
    await ctx.edit({ content: `❌ Tidak ada hasil YouTube untuk **${esc(query)}**.` });
    return;
  }

  const sourcePrefix = `search-src:${interaction.id}`;
  const sourceMessage = await ctx.edit({
    content: '',
    embeds: [buildSourcesEmbed(query, videos, user)],
    components: buildChoiceRows(sourcePrefix, videos.length),
  });

  const sourceChoice = await awaitChoice(interaction, sourceMessage, sourcePrefix, '/search');
  if (!sourceChoice) {
    await ctx.edit({ content: expired, components: [] }).catch(() => {});
    return;
  }
  if (sourceChoice.index === null) {
    await sourceChoice.button.update({ content: 'Pencarian dibatalkan.', embeds: [], components: [] });
    return;
  }

  // Langkah 2: proses
  const video = videos[sourceChoice.index];
  const cached = database.findByTitle(video.title, { exact: true });
  if (cached) {
    await sourceChoice.button.update({
      content: '',
      embeds: [buildResultEmbed(cached, { fromDatabase: true, user })],
      components: [],
    });
    return;
  }

  await sourceChoice.button.update({
    content: `Sedang memproses **${esc(video.title)}**...`,
    embeds: [],
    components: [],
  });
  ctx.edit = (payload) => sourceChoice.button.editReply(payload);

  const entry = await processYouTube(video.url);
  await ctx.edit({ content: '', embeds: [buildResultEmbed(entry, { user })], components: [] });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('search')
    .setDescription('Cari di YouTube pakai judul / lirik / artis / album (boleh digabung), pilih, lalu upload MP3')
    .addStringOption((option) =>
      option
        .setName('lagu')
        .setDescription('Judul lagu, potongan lirik, nama artis, atau nama album')
        .setRequired(true)
        .setMaxLength(200)
    ),

  buildResultEmbed,

  /** @param {import('discord.js').ChatInputCommandInteraction} interaction */
  async execute(interaction) {
    const user = interaction.user;

    if (activeUsers.has(user.id)) {
      await interaction.reply({
        content: '❌ Kamu masih punya proses `/search` yang berjalan. Selesaikan atau tekan **Batal** dulu.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    activeUsers.add(user.id);
    const ctx = { edit: (payload) => interaction.editReply(payload) };
    try {
      await interaction.deferReply();
      // Fallback ke opsi string pertama: registrasi lama di Discord memakai nama opsi `lagu`.
      const query = String(
        interaction.options.getString('lagu') ??
          interaction.options.data.find((o) => typeof o.value === 'string')?.value ??
          ''
      ).trim();
      if (!query) {
        await ctx.edit({ content: '❌ Kata kunci tidak boleh kosong.' });
        return;
      }
      await runFlow(interaction, query, ctx);
    } catch (error) {
      errorHandler.reportError(error, {
        type: (error && error.name) || 'SearchError',
        location: `/search — oleh ${user.tag} (${user.id})`,
      });
      const content = `❌ Terjadi kesalahan: ${String((error && error.message) || error).slice(0, 1800)}`;
      await ctx.edit({ content, embeds: [], components: [] }).catch(async () => {
        // Token terbaru gagal (mis. kedaluwarsa) -> coba token awal.
        await interaction.editReply({ content, embeds: [], components: [] }).catch(() => {});
      });
    } finally {
      activeUsers.delete(user.id);
    }
  },
};
