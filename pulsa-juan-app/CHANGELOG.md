# Changelog — Murah Kuota (Android)

Satu bagian per rilis, terbaru di atas. Judul: `## <version> (versionCode <n>) — <YYYY-MM-DD>`;
isi berupa poin `- ` yang ditampilkan di landing page (Riwayat versi), jadi tulis untuk agen.
Sebelum rilis: naikkan `expo.version` dan `expo.android.versionCode` di `app.json`, tambah bagian
baru di sini, commit, lalu `npm run release:android`.

## 1.8.1 (versionCode 16) — 2026-12-17
- Perbaikan: halaman Pilih Pembayaran kadang menampilkan "Rekening bank belum tersedia" padahal bank tersedia. Kini daftar bank dan QRIS dimuat ulang setiap kali halaman dibuka, dan bila gagal dimuat muncul tombol "Coba lagi"
- Permintaan yang macet karena koneksi lambat kini berhenti sendiri dengan pesan, tidak memuat terus-menerus

## 1.8.0 (versionCode 15) — 2026-12-15
- Paket yang sedang gangguan kini bertuliskan "Gangguan" dan tidak bisa dipilih sampai normal kembali
- Halaman bayar QRIS kini hanya menampilkan gambar QRIS, tanpa nama QRIS

## 1.7.0 (versionCode 14) — 2026-12-10
- Link dari banner, struk dan halaman lain kini terbuka di dalam aplikasi; tekan tombol tutup untuk kembali. Link WhatsApp dan Telegram tetap membuka aplikasinya
- Top up saldo baru dibuat setelah Anda memilih cara bayar, jadi batal di halaman Pilih Pembayaran tidak meninggalkan top up yang menunggu

## 1.6.0 (versionCode 13) — 2026-12-08
- Top up DANA, GoPay dan ShopeePay: nama pemilik akun ditampilkan sebelum Konfirmasi ("Apakah ini benar?"), jadi saldo tidak salah kirim. Nomor yang tidak terdaftar langsung ketahuan
- Nama pemilik akun juga tampil di Konfirmasi dan di halaman hasil transaksi
- Riwayat Top Up kini bisa difilter tanggal (Dari / Sampai) dan memuat top up lama saat digulir
- Kolom kode referral tidak lagi berubah-ubah saat diketik; huruf besar dirapikan setelah selesai mengetik

## 1.5.1 (versionCode 12) — 2026-12-07
- Transaksi yang belum selesai setelah beberapa detik kini tampil "Menunggu Proses" dengan ikon jam oranye: saldo belum dikembalikan dan tim kami sedang mengeceknya, silakan hubungi CS untuk menanyakan statusnya
- Status "Menunggu Proses" juga tampil di daftar Transaksi

## 1.5.0 (versionCode 11) — 2026-12-06
- Masuk lebih mudah: isi nomor HP dulu, lalu PIN. Nomor yang belum terdaftar langsung diarahkan ke Daftar
- Form Daftar: kolom wajib bertanda *, tombol Daftar langsung menunjukkan kolom yang belum diisi, dan password bisa diintip
- Keyboard tidak lagi menutupi kolom isian dan pop-up
- Satu akun hanya bisa masuk di satu HP; masuk di HP baru akan mengeluarkan HP lama
- Salah PIN 3 kali harus menunggu 1 menit; salah PIN 10 kali akun dikunci dan saldo dibekukan, hubungi CS lewat WhatsApp untuk membuka
- Filter Riwayat Transaksi kini punya kalender untuk memilih tanggal
- Catatan transfer kini tampil di Riwayat Saldo
- Top up QRIS gratis biaya admin, maksimal Rp 400.000
- Pilihan nominal top up: 50.000, 100.000, 200.000, 400.000 dan 1.000.000
- Tombol Klaim Komisi di Beranda kini langsung mengklaim komisi
- Kode referral otomatis huruf besar
- Paket yang sedang tidak aktif tampil abu-abu dengan tulisan "Sedang tidak aktif"
- Di konfirmasi pembelian: "Harga ke pelanggan (untuk rekap)"

## 1.4.2 (versionCode 10) — 2026-12-02
- Ikon SMS dan Telepon kini menggeser baris kategori ke kategori SMS atau Telepon yang dipilih
- Tombol muat ulang saldo kini juga ada di Profil

## 1.4.1 (versionCode 9) — 2026-12-02
- Logo Murah Kuota baru juga tampil di halaman masuk dan daftar

## 1.4.0 (versionCode 8) — 2026-12-01
- Ikon baru SMS dan Telepon: masukkan nomor, langsung ke paket SMS atau Telepon operatornya
- Ikon Pulsa kini langsung membuka kategori Pulsa operatornya
- Tarik layar Profil ke bawah untuk memuat ulang saldo dan komisi
- Logo dan ikon aplikasi baru Murah Kuota

## 1.3.0 (versionCode 7) — 2026-11-25
- Konfirmasi pembelian kembali menampilkan harga modal, dan harga jual ke pelanggan bisa langsung diisi di sana (tersimpan untuk produk itu)
- Tombol muat ulang saldo di Beranda
- QRIS bisa diperbesar dan disimpan ke galeri
- Isi saldo kini bisa lewat transfer Bank Mandiri
- Menu bawah tidak lagi tertutup tombol navigasi Android
- Top up e-wallet tidak perlu verifikasi identitas lagi
- Komisi mitra kini diatur per produk oleh admin, bukan lagi diisi sendiri
- Aplikasi akan meminta update bila versinya sudah terlalu lama

## 1.2.0 (versionCode 6) — 2026-11-19
- Beli paket lebih cepat: nomor HP di atas (bisa pilih dari kontak), jenis paket di tengah, daftar paket langsung di bawah
- Ikon Pulsa: masukkan nomor, langsung diarahkan ke paket operatornya
- Halaman konfirmasi dan status transaksi menampilkan harga jual Anda; modal hanya terlihat bila Anda tekan "Lihat detail"
- Transfer saldo ke agen lain dari menu Profil
- Bila koneksi terputus saat membeli, pesanan tetap diproses: cek Riwayat atau hubungi CS Komplain dengan nomor transaksinya
- Konfirmasi transfer isi saldo lewat WhatsApp kini langsung ke CS Finance
- Pilih tanggal Rekap dari kalender
- Komisi mitra kini diambil dari margin kami: harga mitra Anda tidak naik

## 1.1.0 (versionCode 5) — 2026-11-11
- Pulsa Juan kini bernama Murah Kuota. Ini aplikasi baru: pasang Murah Kuota, masuk dengan nomor HP dan PIN Anda, lalu hapus aplikasi Pulsa Juan yang lama
- Isi saldo bisa dibayar dengan QRIS (biaya admin 1% untuk isi saldo di atas Rp 500.000)
- Kirim bon PDF ke pembeli: simpan file, kirim lewat WhatsApp, atau bagikan ke aplikasi lain, juga dari Riwayat transaksi
- Harga jual yang Anda ubah tersimpan per produk dan dipakai lagi di transaksi berikutnya
- Layanan Plus (top up e-wallet seperti GoPay dan OVO) perlu verifikasi identitas sekali: foto KTP, cek wajah, dan selfie
- Daftar akun kini dengan daerah domisili (bagikan lokasi atau pilih wilayah), tanpa NIK
- Kode pengajak bisa dimasukkan setelah daftar (menu Mitra)
- Masukkan PIN sebelum transaksi diproses

## 1.0.3 (versionCode 4) — 2026-10-28
- Harga jual & keuntungan: atur untung per transaksi, untuk semua layanan atau per layanan (Profil → Harga jual & keuntungan)
- Setiap transaksi menampilkan harga jual dan untung Anda, dan harga jualnya bisa diubah
- Rekap kini menampilkan pendapatan: omzet, modal, untung jualan dan komisi mitra
- Lupa PIN: kode verifikasi dikirim lewat WhatsApp (atau SMS)

## 1.0.2 (versionCode 3) — 2026-10-27
- Daftar dan masuk dengan akun Google
- Daftar tanpa kode OTP: cukup isi nomor HP dan data diri, akun langsung aktif
- Tetap masuk selama 1 tahun tanpa perlu login ulang

## 1.0.1 (versionCode 2) — 2026-10-25
- Bayar tagihan PLN Pascabayar dan Telkom / IndiHome: cek tagihan langsung dari aplikasi, lalu bayar dengan saldo
- Cek tagihan menunggu otomatis bila data tagihan masih diproses, dan memberi tahu bila tagihan sudah lunas
- Bukti pembayaran tagihan menampilkan No. Referensi

## 1.0.0 (versionCode 1) — 2026-10-24
- Rilis pertama aplikasi agen Pulsa Juan
- Daftar dengan nomor HP + kode OTP, masuk dengan PIN 6 angka (lupa PIN bisa reset via OTP)
- Isi saldo lewat transfer BRI/BCA dengan kode unik — kode unik ikut masuk ke saldo
- Isi pulsa, paket data, token PLN, e-wallet dan voucher game dengan status transaksi real-time
- Riwayat Saldo: semua saldo masuk & keluar beserta saldo akhirnya
- Program mitra: kode referral dan komisi 2 tingkat
