'use strict';

const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  MessageFlags,
  escapeMarkdown,
} = require('discord.js');
const database = require('../modules/database');

const PER_PAGE = 5;
const COLLECTOR_TIMEOUT_MS = 2 * 60 * 1000;

function buildPage(history, page, totalPages) {
  const start = page * PER_PAGE;
  const items = history.slice(start, start + PER_PAGE);
  const description = items
    .map((entry, i) => `**${start + i + 1}. ${escapeMarkdown(String(entry.title)).slice(0, 300)}**\n${entry.link}`)
    .join('\n\n');

  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('Riwayat Upload')
    .setDescription(description)
    .setFooter({ text: `Halaman ${page + 1} dari ${totalPages} • Total ${history.length} item` });
}

function buildButtons(page, totalPages, disabledAll = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('list_back')
      .setLabel('Back')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabledAll || page <= 0),
    new ButtonBuilder()
      .setCustomId('list_next')
      .setLabel('Next')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabledAll || page >= totalPages - 1)
  );
}

module.exports = {
  data: new SlashCommandBuilder().setName('list').setDescription('Tampilkan riwayat media yang sudah diupload'),

  /** @param {import('discord.js').ChatInputCommandInteraction} interaction */
  async execute(interaction) {
    const history = database.getHistory();
    if (!history.length) {
      await interaction.reply({ content: '❌ Riwayat masih kosong. Gunakan `/search` atau `/bb` terlebih dahulu.' });
      return;
    }

    const totalPages = Math.ceil(history.length / PER_PAGE);
    let page = 0;

    await interaction.reply({
      embeds: [buildPage(history, page, totalPages)],
      components: [buildButtons(page, totalPages)],
    });
    if (totalPages <= 1) return;

    const message = await interaction.fetchReply();
    const collector = message.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: COLLECTOR_TIMEOUT_MS,
    });

    collector.on('collect', async (button) => {
      try {
        if (button.user.id !== interaction.user.id) {
          await button.reply({
            content: '❌ Tombol ini hanya bisa dipakai oleh pengguna yang menjalankan `/list`.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        if (button.customId === 'list_next' && page < totalPages - 1) page += 1;
        if (button.customId === 'list_back' && page > 0) page -= 1;
        await button.update({
          embeds: [buildPage(history, page, totalPages)],
          components: [buildButtons(page, totalPages)],
        });
      } catch (error) {
        console.error('[list] Gagal memproses tombol:', error.message);
      }
    });

    collector.on('end', async () => {
      try {
        await interaction.editReply({ components: [buildButtons(page, totalPages, true)] });
      } catch {
        /* pesan mungkin sudah dihapus */
      }
    });
  },
};
