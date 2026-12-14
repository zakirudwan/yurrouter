# Instalasi

Panduan instalasi YurRouter yang mendetail beserta tips pemecahan masalah.

---

## Persyaratan

### Persyaratan Sistem

- **Node.js**: Versi 20.0.0 atau lebih tinggi
- **npm**: Versi 10.0.0 atau lebih tinggi (termasuk bersama Node.js)
- **OS**: macOS, Linux, Windows (disarankan WSL)
- **Ruang Disk**: ~200MB untuk instalasi

### Periksa Versi Anda

```bash
node --version
# Should show v20.x.x or higher

npm --version
# Should show 10.x.x or higher
```

**Belum punya Node.js?** Instal dari [nodejs.org](https://nodejs.org/)

---

## Metode Instalasi

### Metode 1: Instalasi Global (Disarankan)

Instal YurRouter secara global agar bisa digunakan dari mana saja:

```bash
npm install -g yurrouter
```

**Jalankan YurRouter:**

```bash
yurrouter
```

**Keuntungan:**
- ✅ Jalankan dari direktori mana saja
- ✅ Perintah sederhana: `yurrouter`
- ✅ Pembaruan otomatis dengan `npm update -g yurrouter`

### Metode 2: Instalasi Lokal

Instal di proyek tertentu:

```bash
mkdir my-yurrouter
cd my-yurrouter
npm install yurrouter
```

**Jalankan YurRouter:**

```bash
npx yurrouter
```

**Keuntungan:**
- ✅ Terisolasi per proyek
- ✅ Kontrol versi per proyek
- ✅ Tidak mengotori namespace global

### Metode 3: Dari Source (Pengembangan)

Clone dan build dari GitHub:

```bash
git clone https://github.com/zakirudwan/yurrouter.git
cd yurrouter/app
npm install
npm run build
npm start
```

**Keuntungan:**
- ✅ Fitur pengembangan terbaru
- ✅ Berkontribusi pada pengembangan
- ✅ Modifikasi kustom

---

## Jalankan Pertama Kali

### Jalankan Server

```bash
yurrouter
```

**Yang terjadi:**
1. Server berjalan di `http://localhost:20129`
2. Dashboard terbuka otomatis di browser
3. Direktori data dibuat di `~/.yurrouter`
4. API key dibuat otomatis

### Login Dashboard

**Kredensial default:**
- Kata sandi: `123456`

**⚠️ Segera ubah kata sandi:**
1. Masuk ke dashboard
2. Settings → Change Password
3. Gunakan kata sandi yang kuat

### Dapatkan API Key Anda

```
Dashboard → Settings → API Keys
→ Copy your API key
→ Use in CLI tools
```

**Contoh format API key:**
```
9r_1234567890abcdef1234567890abcdef
```

---

## Verifikasi Instalasi

### Periksa Status Server

```bash
curl http://localhost:20129/health
```

**Respons yang diharapkan:**
```json
{
  "status": "ok",
  "version": "1.12.0"
}
```

### Daftar Model yang Tersedia

```bash
curl http://localhost:20129/v1/models \
  -H "Authorization: Bearer your-api-key"
```

**Respons yang diharapkan:**
```json
{
  "object": "list",
  "data": [
    {
      "id": "cc/claude-opus-4-5-20251101",
      "object": "model",
      "created": 1234567890,
      "owned_by": "claude-code"
    }
  ]
}
```

### Uji Chat Completion

```bash
curl http://localhost:20129/v1/chat/completions \
  -H "Authorization: Bearer your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "cc/claude-opus-4-5-20251101",
    "messages": [
      {"role": "user", "content": "Hello!"}
    ]
  }'
```

---

## Konfigurasi

### Variabel Lingkungan

Buat file `.env` atau atur variabel lingkungan:

```bash
# Security (REQUIRED in production)
export JWT_SECRET="your-secure-secret-change-this"
export INITIAL_PASSWORD="your-password"

# Storage
export DATA_DIR="~/.yurrouter"

# Server
export PORT="20129"
export NODE_ENV="production"

# Logging
export ENABLE_REQUEST_LOGS="false"
```

### Direktori Data

**Lokasi default:** `~/.yurrouter`

**Isi:**
```
~/.yurrouter/
  ├── db.json           # Database (providers, combos, usage)
  ├── api-keys.json     # API keys
  └── logs/             # Request logs (if enabled)
```

**Ubah lokasi:**

```bash
export DATA_DIR="/custom/path"
yurrouter
```

### Konfigurasi Port

**Port default:** `20129`

**Ubah port:**

```bash
export PORT="3000"
yurrouter
```

**Atau gunakan baris perintah:**

```bash
yurrouter --port 3000
```

---

## Pemecahan Masalah

### Port Sudah Digunakan

**Error:**
```
Error: listen EADDRINUSE: address already in use :::20129
```

**Solusi 1: Matikan proses yang ada**

```bash
# Find process using port 20129
lsof -i :20129

# Kill process
kill -9 <PID>
```

**Solusi 2: Gunakan port lain**

```bash
yurrouter --port 3000
```

### Izin Ditolak

**Error:**
```
Error: EACCES: permission denied, mkdir '/usr/local/lib/node_modules/yurrouter'
```

**Solusi: Gunakan sudo (tidak disarankan) atau perbaiki izin npm**

```bash
# Fix npm permissions (recommended)
mkdir ~/.npm-global
npm config set prefix '~/.npm-global'
echo 'export PATH=~/.npm-global/bin:$PATH' >> ~/.bashrc
source ~/.bashrc

# Then install again
npm install -g yurrouter
```

### Versi Node.js Terlalu Lama

**Error:**
```
Error: The engine "node" is incompatible with this module
```

**Solusi: Perbarui Node.js**

```bash
# Using nvm (recommended)
nvm install 20
nvm use 20

# Or download from nodejs.org
```

### Dashboard Tidak Terbuka

**Masalah:** Dashboard tidak terbuka otomatis

**Solusi 1: Buka manual**

```
http://localhost:20129
```

**Solusi 2: Periksa firewall**

```bash
# macOS: Allow Node.js in System Preferences → Security
# Linux: Check iptables
# Windows: Check Windows Firewall
```

### Tidak Bisa Terhubung ke Provider

**Masalah:** Login OAuth gagal atau API key tidak valid

**Solusi 1: Periksa koneksi internet**

```bash
ping google.com
```

**Solusi 2: Periksa status provider**

- Claude Code: [status.anthropic.com](https://status.anthropic.com)
- OpenAI: [status.openai.com](https://status.openai.com)
- Gemini: [status.cloud.google.com](https://status.cloud.google.com)

**Solusi 3: Buat ulang API key**

```
Dashboard → Provider → Disconnect → Reconnect
```

### Penggunaan Memori Tinggi

**Masalah:** YurRouter memakai terlalu banyak RAM

**Solusi: Restart server**

```bash
# Stop
pkill -f yurrouter

# Start
yurrouter
```

**Atau gunakan PM2 untuk restart otomatis:**

```bash
npm install -g pm2
pm2 start yurrouter --name yurrouter
pm2 save
```

---

## Pilihan Deployment

### Pengembangan Lokal

```bash
npm install -g yurrouter
yurrouter
```

**Kasus penggunaan:** Coding pribadi, pengujian

### Server VPS/Cloud

```bash
# Install
npm install -g yurrouter

# Configure
export JWT_SECRET="your-secure-secret"
export INITIAL_PASSWORD="your-password"
export NODE_ENV="production"

# Start with PM2
npm install -g pm2
pm2 start yurrouter --name yurrouter
pm2 save
pm2 startup
```

**Kasus penggunaan:** Akses tim, coding jarak jauh

### Docker

```bash
docker pull zakirudwan/yurrouter:latest

docker run -d \
  -p 20129:20129 \
  -e JWT_SECRET="your-secure-secret" \
  -e INITIAL_PASSWORD="your-password" \
  -v yurrouter-data:/root/.yurrouter \
  --name yurrouter \
  zakirudwan/yurrouter:latest
```

**Kasus penggunaan:** Deployment dalam container, Kubernetes

### Reverse Proxy (Nginx)

```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://localhost:20129;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        
        # SSE support for streaming
        proxy_buffering off;
        proxy_read_timeout 86400;
    }
}
```

**Kasus penggunaan:** HTTPS, domain kustom, load balancing

---

## Uninstalasi

### Hapus Instalasi Global

```bash
npm uninstall -g yurrouter
```

### Hapus Direktori Data

```bash
rm -rf ~/.yurrouter
```

### Hapus Konfigurasi

```bash
# Remove environment variables from shell config
nano ~/.bashrc  # or ~/.zshrc
# Delete yurrouter-related exports
```

---

## Langkah Selanjutnya

- [Panduan Memulai](../getting-started.md) - Hubungkan provider dan mulai coding
- [Fitur](../features/) - Jelajahi pelacakan kuota, combo, deployment
- [Pemecahan Masalah](../troubleshooting.md) - Perbaiki masalah umum

---

## Butuh Bantuan?

- **Situs Web**: [zakirudwan.github.io/yurrouter](https://zakirudwan.github.io/yurrouter)
- **GitHub**: [github.com/zakirudwan/yurrouter](https://github.com/zakirudwan/yurrouter)
- **Issues**: [github.com/zakirudwan/yurrouter/issues](https://github.com/zakirudwan/yurrouter/issues)
