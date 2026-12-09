'use strict';

const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder().setName('help').setDescription('Panduan penggunaan bot'),

  /** @param {import('discord.js').ChatInputCommandInteraction} interaction */
  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(0xfee75c)
      .setTitle('Panduan Penggunaan Bot')
      .setDescription(
        'Bot ini mengunduh audio dari berbagai platform, mengubahnya menjadi **MP3**, lalu mengupload ke **top4top.io**. ' +
          'Setiap hasil disimpan ke riwayat sehingga permintaan yang sama bisa dijawab langsung.'
      )
      .addFields(
        {
          name: '/search [lagu]',
          value:
            'Cari langsung di YouTube pakai **judul**, **potongan lirik**, **nama artis**, atau **album** (boleh digabung).\n' +
            'Pilih 1 dari 5 video paling cocok → bot download, ubah ke MP3, upload ke top4top, dan menyimpannya. ' +
            'Sumber bertanda [tersimpan] sudah ada di database dan linknya langsung dikirim.',
        },
        {
          name: '/bb [type] [link]',
          value:
            'Download audio dari link. Pilihan `type`: **youtube**, **tiktok**, **soundcloud**, **spotify**. ' +
            'Hasil berupa link MP3 top4top beserta judul asli media.',
        },
        {
          name: '/list',
          value: 'Tampilkan riwayat upload (5 item per halaman) dengan tombol **Back** dan **Next**.',
        },
        { name: '/help', value: 'Tampilkan panduan ini.' },
        {
          name: '/info',
          value: 'Informasi bot: owner, latency, uptime, serta versi Node.js dan library.',
        }
      )
      .setFooter({ text: 'Tips: tekan lama / klik kanan link untuk menyalinnya.' })
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  },
};
