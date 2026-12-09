'use strict';

/**
 * Registrasi 5 slash command secara GLOBAL.
 * ID aplikasi diambil otomatis dari client.user.id saat event ready,
 * lalu PUT ke Routes.applicationCommands() (menimpa command lama), kemudian keluar.
 */

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Events, REST, Routes } = require('discord.js');

const OFFICIAL_COMMANDS = ['search', 'bb', 'list', 'help', 'info'];

const token = (process.env.DISCORD_TOKEN || '').trim();
if (!token) {
  console.error('[deploy] DISCORD_TOKEN belum diisi di file .env');
  process.exit(1);
}

const commandsDir = path.join(__dirname, 'commands');
const body = [];
for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'))) {
  const command = require(path.join(commandsDir, file));
  if (command && command.data && OFFICIAL_COMMANDS.includes(command.data.name)) {
    body.push(command.data.toJSON());
  }
}

const missing = OFFICIAL_COMMANDS.filter((name) => !body.some((c) => c.name === name));
if (missing.length) {
  console.error(`[deploy] Command berikut tidak ditemukan: ${missing.join(', ')}`);
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async (readyClient) => {
  let exitCode = 0;
  try {
    const rest = new REST({ version: '10' }).setToken(token);
    console.log(`[deploy] Mendaftarkan ${body.length} command global untuk ${readyClient.user.tag} (${readyClient.user.id})...`);
    const result = await rest.put(Routes.applicationCommands(readyClient.user.id), { body });
    console.log(`[deploy] Berhasil: ${result.map((c) => `/${c.name}`).join(', ')}`);
    console.log('[deploy] Catatan: command global bisa memerlukan beberapa menit untuk muncul di semua server.');
  } catch (error) {
    console.error('[deploy] Gagal mendaftarkan command:', error);
    exitCode = 1;
  } finally {
    await client.destroy().catch(() => {});
    process.exit(exitCode);
  }
});

client.login(token).catch((error) => {
  console.error('[deploy] Login gagal:', error.message);
  process.exit(1);
});
