'use strict';

/**
 * Helper tombol pilihan bernomor (1..N) + tombol Batal, hanya bisa dipakai oleh pemanggil command.
 */

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags } = require('discord.js');

const PICK_TIMEOUT_MS = 2 * 60 * 1000;
const CANCEL = 'cancel';

/**
 * @param {string} prefix
 * @param {number} count
 * @param {boolean} [disabled=false]
 */
function buildChoiceRows(prefix, count, disabled = false) {
  const numbers = new ActionRowBuilder().addComponents(
    Array.from({ length: count }, (_, i) =>
      new ButtonBuilder()
        .setCustomId(`${prefix}:${i}`)
        .setLabel(String(i + 1))
        .setStyle(ButtonStyle.Primary)
        .setDisabled(disabled)
    )
  );
  const cancel = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${prefix}:${CANCEL}`)
      .setLabel('Batal')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled)
  );
  return [numbers, cancel];
}

/**
 * Tunggu pengguna menekan salah satu tombol pilihan.
 * @param {import('discord.js').ChatInputCommandInteraction} interaction
 * @param {import('discord.js').Message} message
 * @param {string} prefix
 * @param {string} commandLabel contoh: "/search"
 * @returns {Promise<{button: import('discord.js').ButtonInteraction, index: number|null} | null>}
 *          index null = Batal; null = waktu habis.
 */
async function awaitChoice(interaction, message, prefix, commandLabel) {
  try {
    const button = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: PICK_TIMEOUT_MS,
      filter: async (i) => {
        if (!i.customId.startsWith(`${prefix}:`)) return false;
        if (i.user.id === interaction.user.id) return true;
        await i
          .reply({
            content: `❌ Pilihan ini hanya untuk pengguna yang menjalankan \`${commandLabel}\`.`,
            flags: MessageFlags.Ephemeral,
          })
          .catch(() => {});
        return false;
      },
    });
    const value = button.customId.slice(prefix.length + 1);
    return { button, index: value === CANCEL ? null : Number(value) };
  } catch {
    return null; // waktu habis / pesan dihapus
  }
}

module.exports = { buildChoiceRows, awaitChoice, PICK_TIMEOUT_MS };
