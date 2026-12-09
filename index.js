'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Client, Collection, GatewayIntentBits, Events, ActivityType, MessageFlags } = require('discord.js');
const errorHandler = require('./modules/errorHandler');

errorHandler.installGlobalHandlers();

// Jaga-jaga bila hosting menjalankan `node index.js` langsung (tanpa hook prestart):
// pastikan temp/ & database.json ada dan temp/ bersih. npm prune hanya dijalankan via prestart.
try {
  require('./start').prepare({ prune: false });
} catch (error) {
  errorHandler.reportError(error, { type: 'StartupError', location: 'index.js -> start.prepare()' });
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.commands = new Collection();

const commandsDir = path.join(__dirname, 'commands');
for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'))) {
  try {
    const command = require(path.join(commandsDir, file));
    if (command && command.data && typeof command.execute === 'function') {
      client.commands.set(command.data.name, command);
    } else {
      console.warn(`[index] commands/${file} tidak memiliki "data" atau "execute", dilewati.`);
    }
  } catch (error) {
    errorHandler.reportError(error, { type: 'CommandLoadError', location: `commands/${file}` });
  }
}

errorHandler.init(client);

client.once(Events.ClientReady, (readyClient) => {
  console.log(`[index] Bot online sebagai ${readyClient.user.tag} | ${client.commands.size} command dimuat.`);
  readyClient.user.setActivity('/help', { type: ActivityType.Listening });
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const command = client.commands.get(interaction.commandName);
  if (!command) {
    try {
      await interaction.reply({ content: '❌ Command tidak dikenal.', flags: MessageFlags.Ephemeral });
    } catch {
      /* abaikan */
    }
    return;
  }

  await errorHandler.runCommand(command, interaction);
});

async function shutdown(signal) {
  console.log(`[index] Menerima ${signal}, mematikan bot...`);
  try {
    await client.destroy();
  } finally {
    process.exit(0);
  }
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

const token = (process.env.DISCORD_TOKEN || '').trim();
if (!token) {
  console.error('[index] DISCORD_TOKEN belum diisi di file .env');
  process.exitCode = 1;
} else {
  client.login(token).catch((error) => {
    errorHandler.reportError(error, { type: 'LoginError', location: 'client.login()' });
    process.exitCode = 1;
  });
}
