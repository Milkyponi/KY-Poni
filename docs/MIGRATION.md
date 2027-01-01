# Migrasi KY-Poni 2.0.0

Dasar kompatibilitas adalah v1.9.0 (`1071f51`). Studio memakai HTML dan CSS lama. Vite menyusun skrip TypeScript dari `studio/` dengan nama dan urutan pemuatan yang dipakai tema. Kode JavaScript v1 dan dependensi Electron disimpan untuk pengujian pembanding. Paket desktop menjalankan Rust dan WebView sistem.

## Bagian aplikasi

- `kyponi-core` mengelola konfigurasi, profil, filter, statistik, personalisasi dan suara.
- `kyponi-chat` membaca chat YouTube, mengatur sambungan ulang dan memisahkan sesi.
- `kyponi-server` menyajikan Studio dan overlay di loopback. URL Browser Source tetap `http://localhost:19840/overlay`. Penerima yang lambat menyisakan ruang untuk kontrol BRB. Jika antrean kontrol penuh, overlay menyembunyikan tampilan saat terputus dan meminta status baru setelah tersambung.
- `kyponi-obs` menangani OBS WebSocket, pemetaan scene, tray dan pintasan. Jendela Studio mengaksesnya lewat perintah Tauri.
- `src-tauri` menyiapkan jendela, pemeriksaan WebGL dan satu instans aplikasi.

## Data dan pemulihan

Tutup versi lama sebelum membuka versi baru. Keduanya memakai port dan direktori data yang sama. Saat menemukan config.json lama, aplikasi menyimpan salinan awal di config.json.before-v2. Sebelum impor, berkas cadangan terpisah memakai nama config.json.before-import. Untuk kembali ke versi lama, tutup v2, simpan salinan direktori data terkini dan pulihkan konfigurasi awal sebelum menjalankan v1.9.0. Salinan JSON tidak mencakup berkas audio dan tema.

## Verifikasi

Jalankan `npm ci --ignore-scripts`, lalu `npm test`. Vite harus membuat dist/studio sebelum kompilasi Rust dari checkout baru. Jalankan `cargo test --workspace -- --include-ignored` dengan FFmpeg untuk menyertakan pengujian format audio. Jalankan `npm run test:desktop` di sesi grafis uji terpisah. Tes ini memakai OBS tiruan, profil sementara dan port dinamis.

Sebelum rilis, periksa chat YouTube aktif, Browser Source dan audio pada OBS asli, hotkey, tray, autostart, pemulihan koneksi, Windows WebView2, serta pemasangan pembaruan di salinan aplikasi khusus uji.
