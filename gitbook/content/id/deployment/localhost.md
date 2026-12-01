# Localhost

Jalankan YurRouter di mesin lokal Anda untuk pengembangan dan penggunaan pribadi.

---

## 📦 Instalasi

Instal YurRouter secara global melalui npm:

```bash
npm install -g yurrouter
```

**Persyaratan:**
- Node.js 20 atau lebih tinggi
- npm 9 atau lebih tinggi

---

## 🚀 Memulai Server

Mulai YurRouter dengan satu perintah:

```bash
yurrouter
```

Dashboard akan otomatis terbuka di browser Anda di `http://localhost:3000`

**Konfigurasi Default:**
- **Dashboard**: `http://localhost:3000`
- **API Endpoint**: `http://localhost:20129/v1`
- **Data Directory**: `~/.yurrouter`

---

## 🔧 Konfigurasi

### Direktori Data Kustom

Atur direktori data kustom menggunakan variabel lingkungan:

```bash
DATA_DIR=/path/to/data yurrouter
```

### Port Kustom

Port API (20129) dan port dashboard (3000) dikonfigurasi di dalam aplikasi. Untuk mengubahnya, Anda perlu memodifikasi kode sumber atau menggunakan variabel lingkungan jika didukung.

---

## 🛑 Menghentikan Server

Tekan `Ctrl+C` di terminal tempat YurRouter berjalan.

```bash
# In the terminal running yurrouter
^C  # Press Ctrl+C
```

Server akan berhenti dengan baik dan menyimpan semua data.

---

## 🔄 Memulai Ulang Server

Cukup jalankan lagi perintah start:

```bash
yurrouter
```

Semua konfigurasi, API key, dan combo Anda tetap tersimpan di direktori data.

---

## 📊 Memperbarui YurRouter

Perbarui ke versi terbaru:

```bash
npm update -g yurrouter
```

Periksa versi Anda saat ini:

```bash
npm list -g yurrouter
```

---

## 🔍 Pemecahan Masalah

### Port Sudah Digunakan

Jika port 20129 atau 3000 sudah digunakan:

```bash
# Find process using the port (macOS/Linux)
lsof -i :20129
lsof -i :3000

# Kill the process
kill -9 <PID>
```

### Error Izin

Jika Anda mengalami error izin saat instalasi:

```bash
# Use sudo (not recommended)
sudo npm install -g yurrouter

# Or fix npm permissions (recommended)
mkdir ~/.npm-global
npm config set prefix '~/.npm-global'
echo 'export PATH=~/.npm-global/bin:$PATH' >> ~/.bashrc
source ~/.bashrc
```

### Masalah Direktori Data

Jika direktori data tidak dapat diakses:

```bash
# Check permissions
ls -la ~/.yurrouter

# Fix permissions
chmod 755 ~/.yurrouter
```

---

## 📁 Struktur Direktori Data

```
~/.yurrouter/
├── db.json           # Main database (providers, combos, settings)
├── logs/             # Application logs
└── cache/            # Temporary cache files
```

**Cadangkan Data Anda:**

```bash
# Backup
cp -r ~/.yurrouter ~/.yurrouter.backup

# Restore
cp -r ~/.yurrouter.backup ~/.yurrouter
```

---

## 🔗 Langkah Selanjutnya

- [Hubungkan Provider](/providers/subscription.md)
- [Buat Combo](/features/combos.md)
- [Integrasikan dengan Tool CLI](/integration/cursor.md)
