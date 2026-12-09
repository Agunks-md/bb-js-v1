'use strict';

const { SlashCommandBuilder } = require('discord.js');
const downloader = require('../modules/downloader');
const top4top = require('../modules/top4top');
const database = require('../modules/database');
const { buildResultEmbed } = require('./search');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('bb')
    .setDescription('Download audio dari link (YouTube/TikTok/SoundCloud/Spotify) lalu upload ke top4top')
    .addStringOption((option) =>
      option
        .setName('type')
        .setDescription('Platform sumber media')
        .setRequired(true)
        .addChoices(
          { name: 'youtube', value: 'youtube' },
          { name: 'tiktok', value: 'tiktok' },
          { name: 'soundcloud', value: 'soundcloud' },
          { name: 'spotify', value: 'spotify' }
        )
    )
    .addStringOption((option) =>
      option.setName('link').setDescription('Link media yang akan diproses').setRequired(true)
    ),

  /** @param {import('discord.js').ChatInputCommandInteraction} interaction */
  async execute(interaction) {
    const type = interaction.options.getString('type', true);
    const link = interaction.options.getString('link', true).trim();

    await interaction.reply({ content: 'Sedang memproses...' });

    let media = null;
    let entry;
    try {
      media = await downloader.downloadMedia(type, link);
      const uploaded = await top4top.uploadFile(media.filePath, media.fileName);
      entry = database.addEntry({ title: media.title, link: uploaded, source: media.source });
    } finally {
      if (media) await downloader.cleanupFile(media.filePath);
    }

    await interaction.editReply({ content: '', embeds: [buildResultEmbed(entry, { user: interaction.user })] });
  },
};
