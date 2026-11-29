/*
 * Konfigurasi halaman Check Progress.
 * Tidak boleh berisi rahasia: file ini terbaca publik oleh siapa pun.
 */
window.RAESSA_PROGRESS = {
  // URL Web App Google Apps Script (berakhiran /exec). Isi setelah deploy.
  // Selama kosong, form login menampilkan pesan "layanan belum terhubung".
  apiUrl: "https://script.google.com/macros/s/AKfycbwtlMOJhxzdzrb51bCDK3gJRY6LkctB3n8dn1B2JjflAzG-SBJVNIVhy6C1JwtxdkDhjg/exec",
  // Jeda pengecekan pembaruan (ms). Nilai awal 30 detik; boleh diubah.
  pollIntervalMs: 30000,
  // Batas waktu satu permintaan ke server (ms).
  requestTimeoutMs: 20000
};
