'use strict';

/**
 * Global error handler.
 * - Menangkap unhandledRejection & uncaughtException (TANPA process.exit).
 * - Membungkus eksekusi command dengan try-catch.
 * - Mengirim laporan error via DM ke OWNER_ID.
 */

const { EmbedBuilder, Events, MessageFlags } = require('discord.js');

let clientRef = null;
let globalInstalled = false;
const pendingReports = [];
const MAX_PENDING = 20;

/**
 * Waktu sekarang dalam zona WIB (Asia/Jakarta).
 * @param {Date} [date]
 * @returns {string}
 */
function nowWIB(date = new Date()) {
  const formatted = date.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return `${formatted} WIB`;
}

function toError(value) {
  if (value instanceof Error) return value;
  if (typeof value === 'string') return new Error(value);
  try {
    return new Error(JSON.stringify(value));
  } catch {
    return new Error(String(value));
  }
}

function locationFromStack(stack) {
  const line = String(stack || '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('at ') && !l.includes('node:internal'));
  return line ? line.replace(/^at\s+/, '') : 'Tidak diketahui';
}

function truncate(text, max) {
  const str = String(text ?? '');
  return str.length > max ? `${str.slice(0, max - 3)}...` : str;
}

function buildReport(error, context = {}) {
  const err = toError(error);
  const stackShort = String(err.stack || err.message || '')
    .split('\n')
    .slice(0, 8)
    .join('\n');
  return {
    type: context.type || err.name || 'Error',
    location: context.location || locationFromStack(err.stack),
    time: nowWIB(),
    message: err.message || String(err),
    stack: stackShort,
  };
}

function buildEmbed(report) {
  return new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle('❌ Laporan Error Bot')
    .addFields(
      { name: 'Tipe Error', value: truncate(report.type, 1024) || '-', inline: true },
      { name: 'Waktu (WIB)', value: truncate(report.time, 1024), inline: true },
      { name: 'Lokasi', value: truncate(report.location, 1024) || '-' },
      { name: 'Pesan Error', value: truncate(report.message, 1024) || '-' },
      { name: 'Stack Trace (singkat)', value: `\`\`\`\n${truncate(report.stack, 990) || '-'}\n\`\`\`` }
    );
}

async function deliver(report) {
  const ownerId = (process.env.OWNER_ID || '').trim();
  if (!ownerId || !clientRef) return;
  try {
    const owner = await clientRef.users.fetch(ownerId);
    await owner.send({ embeds: [buildEmbed(report)] });
  } catch (dmError) {
    // Jangan lempar ulang agar tidak terjadi loop error.
    console.error('[errorHandler] Gagal mengirim DM ke OWNER_ID:', dmError.message);
  }
}

/**
 * Laporkan error ke console + DM owner.
 * @param {unknown} error
 * @param {{type?: string, location?: string}} [context]
 */
function reportError(error, context = {}) {
  const report = buildReport(error, context);
  console.error(`[${report.time}] [${report.type}] ${report.location}\n${report.stack}`);

  if (!clientRef || !clientRef.isReady()) {
    pendingReports.push(report);
    if (pendingReports.length > MAX_PENDING) pendingReports.shift();
    return Promise.resolve();
  }
  return deliver(report);
}

async function flushPending() {
  while (pendingReports.length) {
    await deliver(pendingReports.shift());
  }
}

/**
 * Pasang handler global proses (dipanggil sekali).
 */
function installGlobalHandlers() {
  if (globalInstalled) return;
  globalInstalled = true;

  process.on('unhandledRejection', (reason) => {
    reportError(reason, { type: 'unhandledRejection', location: 'process (Promise tanpa catch)' });
  });

  process.on('uncaughtException', (error, origin) => {
    reportError(error, { type: 'uncaughtException', location: `process (${origin || 'uncaughtException'})` });
  });
}

/**
 * Hubungkan handler dengan client Discord.
 * @param {import('discord.js').Client} client
 */
function init(client) {
  clientRef = client;
  installGlobalHandlers();

  client.once(Events.ClientReady, () => {
    flushPending().catch(() => {});
  });
  client.on(Events.Error, (error) => reportError(error, { type: 'DiscordClientError', location: 'Discord Client' }));
  client.on(Events.ShardError, (error, shardId) =>
    reportError(error, { type: 'ShardError', location: `WebSocket Shard #${shardId}` })
  );
}

/**
 * Jalankan command dengan try-catch. Error dikirim ke owner & diberitahukan ke user.
 * @param {{execute: Function}} command
 * @param {import('discord.js').ChatInputCommandInteraction} interaction
 */
async function runCommand(command, interaction) {
  try {
    await command.execute(interaction);
  } catch (error) {
    const where = interaction.guild ? `${interaction.guild.name} (${interaction.guildId})` : 'DM';
    reportError(error, {
      type: (error && error.name) || 'CommandError',
      location: `/${interaction.commandName} — oleh ${interaction.user.tag} (${interaction.user.id}) di ${where}`,
    });

    const content = `❌ Terjadi kesalahan: ${truncate((error && error.message) || error, 1800)}`;
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content, embeds: [], components: [] });
      } else {
        await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
    } catch (replyError) {
      console.error('[errorHandler] Gagal membalas interaksi:', replyError.message);
    }
  }
}

module.exports = {
  init,
  installGlobalHandlers,
  reportError,
  runCommand,
  nowWIB,
};
