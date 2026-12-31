# KY-Poni

Overlay chat YouTube Live karya Milkyponi untuk OBS Studio dengan tampilan antarmuka video game. Aplikasi ini berjalan penuh di komputer kamu pada `localhost:19840`, tanpa login Google, tanpa API key, dan tanpa server perantara.

![Studio KY-Poni](docs/screenshots/studio.png)

![Katalog tema KY-Poni](docs/screenshots/catalog.png)

## Cara kerjanya

Sebagian besar overlay chat menampilkan kotak semi-transparan yang seragam. KY-Poni menggantinya dengan gaya dialog dari game: balon komik Persona 5, kotak dialog Persona 3 Reload, textbox piksel Undertale, HUD Cyberpunk 2077, kotak sidang Ace Attorney, obrolan rapat Among Us, sampai Persona 4 Golden.

Aplikasi ini membaca chat langsung lewat protokol internal YouTube (InnerTube), sehingga kuota Google Data API tidak terpakai sama sekali. Semua proses berjalan lokal di mesin kamu dan tidak mengirim data penonton ke layanan pihak ketiga.

## Pratinjau overlay

![Pratinjau overlay Persona 5 dan Persona 3 Reload](docs/screenshots/showcase_overlay.png)

| Persona 5 Phantom | Persona 3 Reload |
| --- | --- |
| ![Overlay Persona 5](docs/screenshots/persona5_overlay.png) | ![Overlay Persona 3 Reload](docs/screenshots/persona3reload_overlay.png) |

Setiap tema merender pesan biasa, badge Owner/Moderator/Member, dan Super Chat dalam satu aliran.

## Unduh dan jalankan

Ambil rilis terbaru dari halaman [GitHub Releases](https://github.com/Milkyponi/KY-Poni/releases/latest).

| Platform | Berkas | Cara menjalankan |
| --- | --- | --- |
| Windows | `KY-Poni-<versi>.exe` | Klik dua kali berkas portable (tanpa instalasi). Bila Windows SmartScreen muncul karena biner belum bertanda tangan berbayar, pilih More info lalu Run anyway. |
| Linux | `KY-Poni-<versi>.AppImage` | Jalankan `chmod +x KY-Poni-<versi>.AppImage` lalu buka seperti aplikasi biasa, atau pasang lewat Gear Lever. |

Pembaruan versi baru bisa diunduh dan dipasang langsung dari tab Pengaturan di dalam aplikasi.

## Pasang di OBS Studio

1. Buka KY-Poni, lalu masukkan target kanal YouTube kamu di kolom koneksi dan tekan **Hubungkan** (atau Enter). Format yang diterima:
   - Handle atau nama kanal: `@MilkyPoni` atau `MilkyPoni`
   - URL lengkap kanal: `https://www.youtube.com/@MilkyPoni` atau `https://www.youtube.com/channel/UC...`
   - URL siaran langsung atau video: `https://www.youtube.com/watch?v=...` atau `https://youtu.be/...`

> [!TIP]
> Jika handle `@NamaChannel` gagal ditemukan karena kendala indeks YouTube (sering terjadi pada handle yang baru dibuat atau baru diganti), tempel URL lengkap kanal langsung dari address bar browser, misalnya `https://www.youtube.com/@NamaChannel` atau `https://www.youtube.com/channel/UCxxxxxxxx`.

2. Pilih tema di tab Katalog, lalu atur arah aliran (Vertikal atau Horizontal), sudut layar, transisi masuk, skala, ukuran teks, font, warna, dan durasi Auto-Hide di tab Studio. Tema baru memakai preset resmi. Saat memilih kembali tema yang pernah kamu ubah, Studio memulihkan tampilan terakhirnya.
3. Klik tombol Salin URL OBS di pojok kanan atas. Alamatnya selalu `http://localhost:19840/overlay`.
4. Di OBS Studio, tambahkan source Browser baru, tempel URL tersebut, lalu atur dimensi ke `1000 x 1000 px`. Posisi dan skala akhirnya diatur langsung di kanvas OBS.

URL overlay bersifat statis. Setelah terpasang sekali di OBS, kamu tidak perlu mengganti URL saat berganti tema atau mengubah tampilan. Perubahan kosmetik (skala, ukuran teks, font, warna, transisi, Auto-Hide) diterapkan langsung tanpa memuat ulang source, sedangkan perubahan tema, arah aliran, atau sudut layar menyegarkan overlay secara otomatis. URL lama yang masih memakai query string (seperti `/overlay?theme=persona5`) tetap bekerja dan mengikuti konfigurasi aktif dari aplikasi.

## Integrasi OBS di aplikasi desktop

URL overlay yang sudah terpasang tetap berlaku. Untuk menghubungkan Studio ke OBS, aktifkan server WebSocket v5 di OBS, lalu buka **Pengaturan → Koneksi OBS Studio** di KY-Poni. Masukkan host, port (bawaan 4455) dan sandi. Uji koneksi lalu hubungkan. Penyimpanan sandi bersifat opsional dan memerlukan enkripsi sistem. Pengaturan desktop dan sandi tidak masuk ke ekspor profil.

**Tambahkan ke OBS** memasang Browser Source 1000 × 1000 pada scene dan posisi pilihanmu. Studio memakai kembali sumber dengan URL yang sama. Perbaikan URL atau ukuran perlu konfirmasi dan bisa memengaruhi semua scene yang menggunakan sumber itu. Pemasangan otomatis hanya untuk OBS di PC yang sama. Status sumber memeriksa item langsung dalam scene Program. Periksa grup dan scene bersarang secara manual. Untuk pemantauan lewat IP LAN, gunakan jaringan tepercaya karena sambungan WebSocket ini tidak memakai TLS.

Di **Profil per scene**, pasangkan scene Program dengan profil siaran dan pilih profil untuk scene lain. Misalnya, sembunyikan chat dan bisukan audio selama BRB. Saat kembali, Studio memulihkan keadaan sebelumnya. Simpan perubahan profil lebih dulu agar perpindahan otomatis bisa berjalan. Gunakan **Jeda otomatisasi** untuk sementara mengambil alih kendali.

**Otomatisasi siaran** dapat menyambungkan kanal YouTube yang sudah dikonfirmasi saat OBS mulai siaran, lalu membersihkan overlay atau memutus chat saat siaran berakhir. Aktifkan opsi yang dibutuhkan. Studio menunggu perubahan status siaran setelah terhubung dan mengabaikan gangguan koneksi. KY-Poni tidak memulai atau menghentikan siaran OBS.

## Pintasan dan tray

Atur delapan pintasan untuk menyembunyikan overlay, menjeda chat, membisukan audio, membersihkan chat, membuka atau menyembunyikan Studio dan memilih tiga profil pertama. Jika sistem menolak pintasan global, gunakan pintasan lokal saat Studio aktif.

Di **Jendela dan tray**, pilih perilaku saat menutup atau meminimalkan Studio, mulai saat login, posisi jendela dan konfirmasi keluar saat siaran. Preview berhenti saat jendela disembunyikan. Overlay OBS tetap berjalan. Dukungan tray dan pintasan global bergantung pada lingkungan desktop.

## Profil siaran

Studio memakai tampilan sebelumnya sebagai profil **Utama**. Atur tampilan lalu pilih **Baru** untuk membuat profil. Gunakan pemilih profil untuk berganti tanpa mengubah kanal atau URL OBS. Studio tetap menyimpan perubahan tampilan secara otomatis. Klik **Simpan** di samping nama profil untuk memperbarui profil tersebut.

**Kelola** menyediakan duplikasi, ganti nama, hapus, reset tata letak, reset teks dan muat ulang profil. **Urungkan** memulihkan satu perubahan tampilan terakhir dalam sesi. Bila tema profil belum terpasang, pasang melalui Katalog.

Di **Pengaturan → Cadangan KY-Poni**, ekspor semua profil beserta tampilan dan filter, atau ekspor satu profil tersimpan. JSON tidak memuat kanal yang terhubung atau berkas tema. Cadangan lengkap mencakup daftar pengguna yang disaring. Periksa isinya sebelum berbagi. Impor profil menambahkan profil baru. Impor lengkap mengganti pengaturan. **Batalkan impor terakhir** memulihkan kondisi sebelum impor.

## Suara di Studio dan OBS

Setelah pembaruan dari v1.7.0, efek suara tetap nonaktif. Buka **Studio → Audio**, pilih jenis pesan dan klik **Dengar di Studio**. Pilihan **Ikuti tema** menyesuaikan efek dengan tema aktif. Kamu juga bisa menetapkan satu efek tertentu untuk chat biasa, moderator, pemilik kanal, member, Super Chat atau membership baru.

- Gunakan **Ringan**, **Normal** atau **Ramai** untuk mengaktifkan suara dengan volume dan jeda berbeda. **Senyap** menonaktifkan suara otomatis. Volume utama dan volume pesan bekerja bersama.
- **Uji Audio OBS** memerlukan konfirmasi dan dapat terdengar saat siaran, termasuk ketika suara otomatis nonaktif. Coba sebelum siaran. Jika memakai beberapa Browser Source, hanya overlay kompatibel pertama yang terhubung yang menerima audio. Periksa meter audio dan pengaturan sumber di OBS.
- **Bisukan** berlaku sementara untuk seluruh overlay sampai dipulihkan atau aplikasi dimulai ulang. Jeda dan sembunyikan juga menghentikan suara. Pesan tersaring tidak berbunyi. Saat chat ramai, KY-Poni melewati suara berlebih dan memberi prioritas pada Super Chat dan membership.
- Di **Suara kustom**, pilih WAV, MP3 atau OGG hingga 5 MB dan 10 detik, lalu klik **Dengar** dan **Pakai**. Hanya gunakan audio yang boleh kamu siarkan. Menghapus berkas memengaruhi semua profil yang memakainya.
- Klik **Simpan** di baris profil untuk menyimpan pengaturan audio dan tampilan ke profil. Saat mengekspor JSON, centang **Sertakan berkas suara kustom** untuk membawa suara yang dirujuk profil, maksimal 30 MB sebelum pengodean. Tanpa centang ini, impor ulang berkas yang sama di PC tujuan. Membatalkan impor memulihkan pengaturan dan membiarkan berkas yang ditambahkan di pustaka.

## Tampilan lanjutan

Di **Tema & Posisi → Tampilan lanjutan**, atur opasitas latar gelembung, jarak, kecepatan masuk, batas pesan, avatar, lencana dan bayangan teks. Nilai 0 pada batas pesan mengikuti pengaturan otomatis. Avatar dan lencana bergantung pada elemen yang disediakan tema. Pilih warna nama per peran atau tekan **Tema** untuk memulihkan warna bawaan.

## Kendali OBS dan filter

- **Jeda** melewati pesan baru sampai **Lanjutkan** ditekan. Pesan selama jeda tidak diputar ulang.
- **Sembunyikan** membuat overlay transparan. Pesan dan waktu tampil tetap berjalan. **Tampilkan** mengembalikan tampilan.
- **Bersihkan OBS** mengosongkan pesan dan antrean di overlay eksternal. **Bersihkan Preview** hanya berlaku di Studio.
- Di **Pengaturan → Filter chat**, isi satu kata, frasa atau pengirim per baris. Nilai 0 mematikan batas emoji atau duplikat. Pengecualian peran berlaku untuk seluruh filter. Pilih peran untuk menguji contoh pesan lalu klik **Simpan filter**. Filter lokal tidak menghapus chat di YouTube.
- Klik status koneksi untuk memeriksa statistik sesi. Jumlah yang dikirim ke overlay mencakup pesan saat overlay tersembunyi. KY-Poni tidak bisa memastikan apakah sumber sedang terlihat di OBS. Statistik hanya ada di memori.

## Tampilan tiap tema

KY-Poni mengingat font, ukuran teks, warna teks, dan warna nama jika tersedia. Pilihan ini berlaku untuk tema bawaan dan tema unduhan. Posisi, skala, arah aliran, transisi, dan timer tetap sama saat berganti tema.

- Buka **Studio → Teks & Waktu** untuk melihat apakah tema memakai tampilan **Kustom** atau **Preset resmi**. **Reset ke Preset Tema** hanya mengatur ulang tema aktif.
- Matikan **Ingat tampilan tiap tema** di Pengaturan untuk selalu memakai preset resmi saat berpindah tema. Pilihan lama tetap tersedia saat fitur diaktifkan kembali.
- Reset seluruh preferensi menghapus semua tampilan kustom dan mengaktifkan kembali penyimpanan per tema. Kanal dan tema unduhan tetap ada.

## Sebelum siaran

Klik status koneksi di sebelah **Salin URL OBS**. Panel **Cek sebelum siaran** menampilkan status server lokal, YouTube, waktu pesan terakhir, jumlah overlay eksternal, dan status penyimpanan. Preview Studio tidak ikut dihitung. Tab browser yang membuka overlay ikut dihitung meskipun sumber OBS tersembunyi.

Setelah chat YouTube tersambung kembali, Studio menampilkan pemberitahuan singkat. Untuk melaporkan masalah, buka **Pengaturan → Server Lokal & WebSocket → Salin diagnostik**. Laporan berisi versi aplikasi dan ringkasan status tanpa nama kanal, ID siaran, URL, atau isi chat.

- Coba kelima jenis pesan atau ketik pesan sendiri di Studio. Pesan contoh hanya tampil di Preview dan tidak menambah jumlah chat penonton. **Bersihkan Preview** mengosongkan tampilan Studio tanpa menghapus pesan di OBS.
- Untuk memeriksa sumber di OBS, klik **Uji OBS** lalu konfirmasi. Penanda **TES KY-Poni** muncul selama empat detik di overlay dan bisa terlihat oleh penonton saat siaran.
- Periksa status **Tersimpan** sebelum menutup aplikasi. Jika muncul **Gagal simpan**, tekan **Coba lagi**. Ini juga berlaku saat mereset preferensi.
- KY-Poni mengingat kanal setelah koneksi berhasil. Draf yang dibatalkan tidak mengganti kanal. Jika profil lama masih berisi contoh `@MilkyPoni` tanpa identitas kanal yang cocok, hubungkan kembali kanal yang kamu pilih sekali saja.

## Linux dan Wayland

Buka KY-Poni seperti biasa. Jika proses GPU gagal dua kali saat jendela pertama disiapkan, KY-Poni memeriksa apakah XWayland tersedia. Jika tersedia, aplikasi membuka ulang Studio satu kali melalui XWayland sebelum memulai server overlay dan koneksi YouTube. Saat siaran sudah berjalan, fitur ini tidak akan memulai ulang aplikasi.

KY-Poni mengingat pilihan XWayland selama tujuh hari untuk versi Electron yang sama. Setelah itu, aplikasi mencoba Wayland native kembali. Jika XWayland tidak tersedia, Electron tetap menangani pemulihan grafis di Wayland.

Untuk memilih mode sendiri, jalankan AppImage dengan `--ozone-platform=wayland` atau `--ozone-platform=x11`. Pilihan manual menonaktifkan perpindahan otomatis untuk sesi itu. URL OBS tetap sama.

## Tema dan penyimpanan lokal

Tiga tema terpasang langsung bersama aplikasi: Persona 5 Phantom, Persona 3 Reload, dan Clean Modern Minimal.

Tema tambahan tersedia di repositori katalog [Milkyponi/ky-poni-themes](https://github.com/Milkyponi/ky-poni-themes) dan dapat diunduh langsung dari tab Katalog di dalam aplikasi:

- Undertale Retro Box
- Cyberpunk 2077 Night City HUD
- Ace Attorney Courtroom
- Among Us Meeting Chat
- Persona 4 Golden

Konfigurasi pengguna dan tema yang sudah diunduh disimpan di direktori data OS, jadi tidak hilang saat kamu mengganti berkas aplikasi ke versi yang lebih baru:

- Linux: `~/.config/ky-poni/`
- Windows: `%APPDATA%\KY-Poni\`

## Menjalankan dari kode sumber

```bash
git clone https://github.com/Milkyponi/KY-Poni.git
cd KY-Poni
npm install
npm start          # jalankan jendela desktop Electron
npm test           # jalankan seluruh suite pengujian
npm run build:linux
npm run build:win
```

Saat menjalankan pengujian otomatis, arahkan `KY_PONI_CONFIG_HOME` ke direktori sementara agar konfigurasi aplikasi asli di komputermu tidak tersentuh:

```bash
KY_PONI_CONFIG_HOME=$(mktemp -d) npm test
```

## Dukung pengembangan

Jika KY-Poni membantu siaran kamu, dukungan untuk pengembangan tema dan pemeliharaan aplikasi bisa disalurkan lewat [Trakteer](https://trakteer.id/milkyponi).

[![Trakteer](https://img.shields.io/badge/Trakteer-milkyponi-e85d8a?logo=buymeacoffee&logoColor=white)](https://trakteer.id/milkyponi)

## Lisensi

Dirilis di bawah lisensi [MIT](LICENSE).
