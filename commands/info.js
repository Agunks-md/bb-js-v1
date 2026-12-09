'use strict';

const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, EmbedBuilder, version: discordJsVersion } = require('discord.js');

function packageVersion(name) {
  try {
    return `v${require(`${name}/package.json`).version}`;
  } catch {
    /* coba baca langsung dari node_modules */
  }
  try {
    const file = path.join(__dirname, '..', 'node_modules', ...name.split('/'), 'package.json');
    return `v${JSON.parse(fs.readFileSync(file, 'utf8')).version}`;
  } catch {
    return 'tidak terpasang';
  }
}

function formatUptime(totalSeconds) {
  const s = Math.floor(totalSeconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  return `${days} hari, ${hours} jam, ${minutes} menit, ${seconds} detik`;
}

module.exports = {
  data: new SlashCommandBuilder().setName('info').setDescription('Informasi tentang bot'),

  /** @param {import('discord.js').ChatInputCommandInteraction} interaction */
  async execute(interaction) {
    const started = Date.now();
    await interaction.deferReply();
    const restLatency = Date.now() - started;
    const wsPing = interaction.client.ws.ping;

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('Informasi Bot')
      .setThumbnail(interaction.client.user.displayAvatarURL())
      .addFields(
        { name: 'Owner', value: 'The Kim 1975', inline: true },
        { name: 'REST Latency', value: `${restLatency} ms`, inline: true },
        { name: 'WebSocket Ping', value: wsPing >= 0 ? `${wsPing} ms` : 'Menghitung...', inline: true },
        { name: 'Uptime', value: formatUptime(process.uptime()) },
        { name: 'Node.js', value: process.version, inline: true },
        { name: 'discord.js', value: `v${discordJsVersion}`, inline: true },
        { name: 'playwright', value: packageVersion('playwright'), inline: true },
        { name: 'axios', value: packageVersion('axios'), inline: true }
      )
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};
