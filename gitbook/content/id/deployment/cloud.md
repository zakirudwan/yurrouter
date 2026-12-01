# Cloud (VPS/Docker)

Deploy YurRouter di VPS atau Docker untuk akses jarak jauh dan penggunaan production.

---

## 🖥️ Deployment VPS

### Prasyarat

- Ubuntu 20.04+ atau distribusi Linux sejenis
- Node.js 20+
- Git
- Akses root atau sudo

### Langkah 1: Clone Repository

```bash
git clone https://github.com/zakirudwan/yurrouter.git
cd yurrouter/app
```

### Langkah 2: Instal Dependensi

```bash
npm install
```

### Langkah 3: Build Aplikasi

```bash
npm run build
```

### Langkah 4: Konfigurasi Variabel Lingkungan

Buat file `.env` atau export variabel:

```bash
export JWT_SECRET="your-secure-secret-change-this-to-random-string"
export INITIAL_PASSWORD="your-secure-password"
export DATA_DIR="/var/lib/yurrouter"
export NODE_ENV="production"
```

**Variabel Lingkungan:**

| Variabel | Bawaan | Deskripsi |
|----------|---------|-------------|
| `JWT_SECRET` | Dibuat otomatis | **WAJIB diubah di production!** Digunakan untuk penandatanganan token JWT |
| `INITIAL_PASSWORD` | `123456` | Password login dashboard |
| `DATA_DIR` | `~/.yurrouter` | Path penyimpanan database dan data |
| `NODE_ENV` | `development` | Set ke `production` untuk deployment |
| `ENABLE_REQUEST_LOGS` | `false` | Aktifkan log request/response debug |

### Langkah 5: Buat Direktori Data

```bash
sudo mkdir -p /var/lib/yurrouter
sudo chown $USER:$USER /var/lib/yurrouter
```

### Langkah 6: Jalankan Aplikasi

```bash
npm run start
```

### Langkah 7: Siapkan PM2 untuk Production

PM2 menjaga aplikasi Anda tetap berjalan dan me-restart-nya saat crash:

```bash
# Install PM2 globally
npm install -g pm2

# Start YurRouter with PM2
pm2 start npm --name yurrouter -- start

# Save PM2 configuration
pm2 save

# Setup PM2 to start on system boot
pm2 startup
# Follow the instructions printed by the command above
```

**Perintah Manajemen PM2:**

```bash
# View logs
pm2 logs yurrouter

# Restart application
pm2 restart yurrouter

# Stop application
pm2 stop yurrouter

# View status
pm2 status

# Monitor resources
pm2 monit
```

---

## 🐳 Deployment Docker

### Opsi 1: Menggunakan Dockerfile

Buat `Dockerfile` di direktori `app`:

```dockerfile
FROM node:20-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci --only=production

# Copy application files
COPY . .

# Build application
RUN npm run build

# Expose ports
EXPOSE 3000 20129

# Set environment variables
ENV NODE_ENV=production
ENV DATA_DIR=/app/data

# Create data directory
RUN mkdir -p /app/data

# Start application
CMD ["npm", "run", "start"]
```

**Build dan Jalankan:**

```bash
# Build image
docker build -t yurrouter .

# Run container
docker run -d \
  --name yurrouter \
  -p 3000:3000 \
  -p 20129:20129 \
  -e JWT_SECRET="your-secure-secret-change-this" \
  -e INITIAL_PASSWORD="your-secure-password" \
  -v yurrouter-data:/app/data \
  yurrouter
```

### Opsi 2: Docker Compose

Buat `docker-compose.yml`:

```yaml
version: '3.8'

services:
  yurrouter:
    build: .
    container_name: yurrouter
    ports:
      - "3000:3000"
      - "20129:20129"
    environment:
      - NODE_ENV=production
      - JWT_SECRET=your-secure-secret-change-this
      - INITIAL_PASSWORD=your-secure-password
      - DATA_DIR=/app/data
    volumes:
      - yurrouter-data:/app/data
    restart: unless-stopped

volumes:
  yurrouter-data:
```

**Jalankan dengan Docker Compose:**

```bash
# Start services
docker-compose up -d

# View logs
docker-compose logs -f

# Stop services
docker-compose down

# Rebuild and restart
docker-compose up -d --build
```

---

## 🌐 Reverse Proxy dengan Nginx

### Mengapa Menggunakan Nginx?

- Terminasi SSL/TLS
- Pemetaan nama domain
- Load balancing
- Keamanan yang lebih baik

### Langkah 1: Instal Nginx

```bash
sudo apt update
sudo apt install nginx
```

### Langkah 2: Konfigurasi Nginx

Buat `/etc/nginx/sites-available/yurrouter`:

```nginx
server {
    listen 80;
    server_name your-domain.com;

    # Redirect HTTP to HTTPS
    return 301 https://$server_name$request_uri;
}

server {
    listen 443 ssl http2;
    server_name your-domain.com;

    # SSL certificates (use certbot to generate)
    ssl_certificate /etc/letsencrypt/live/your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/your-domain.com/privkey.pem;

    # SSL configuration
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    ssl_prefer_server_ciphers on;

    # Proxy to YurRouter
    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        
        # SSE support - CRITICAL for streaming
        proxy_buffering off;
        proxy_read_timeout 86400;
    }

    # API endpoint
    location /v1 {
        proxy_pass http://localhost:20129;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        
        # SSE support - CRITICAL for streaming
        proxy_buffering off;
        proxy_read_timeout 86400;
    }
}
```

### Langkah 3: Aktifkan Situs

```bash
# Create symbolic link
sudo ln -s /etc/nginx/sites-available/yurrouter /etc/nginx/sites-enabled/

# Test configuration
sudo nginx -t

# Reload Nginx
sudo systemctl reload nginx
```

### Langkah 4: Siapkan SSL dengan Let's Encrypt

```bash
# Install certbot
sudo apt install certbot python3-certbot-nginx

# Obtain SSL certificate
sudo certbot --nginx -d your-domain.com

# Auto-renewal is configured automatically
# Test renewal
sudo certbot renew --dry-run
```

---

## 🔒 Pertimbangan Keamanan

### 1. Ubah Kredensial Default

**PENTING:** Ubah `JWT_SECRET` dan `INITIAL_PASSWORD` sebelum deployment:

```bash
# Generate secure JWT secret
openssl rand -base64 32

# Use this value for JWT_SECRET
export JWT_SECRET="generated-secret-here"
```

### 2. Konfigurasi Firewall

```bash
# Allow SSH
sudo ufw allow 22/tcp

# Allow HTTP/HTTPS (if using Nginx)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp

# If NOT using reverse proxy, allow YurRouter ports
sudo ufw allow 3000/tcp
sudo ufw allow 20129/tcp

# Enable firewall
sudo ufw enable
```

### 3. Batasi Akses Dashboard

Jika Anda hanya memerlukan akses API, batasi port dashboard:

```bash
# Only allow localhost access to dashboard
sudo ufw deny 3000/tcp
```

Akses dashboard melalui SSH tunnel:

```bash
ssh -L 3000:localhost:3000 user@your-server.com
# Then open http://localhost:3000 in your browser
```

### 4. Pembaruan Berkala

```bash
# Update system packages
sudo apt update && sudo apt upgrade -y

# Update YurRouter
cd /path/to/yurrouter/app
git pull
npm install
npm run build
pm2 restart yurrouter
```

### 5. Strategi Backup

```bash
# Backup data directory
tar -czf yurrouter-backup-$(date +%Y%m%d).tar.gz /var/lib/yurrouter

# Automated daily backup (add to crontab)
0 2 * * * tar -czf /backups/yurrouter-$(date +\%Y\%m\%d).tar.gz /var/lib/yurrouter
```

---

## 📊 Monitoring

### Periksa Status Aplikasi

```bash
# PM2 status
pm2 status

# View logs
pm2 logs yurrouter --lines 100

# Monitor resources
pm2 monit
```

### Log Nginx

```bash
# Access logs
sudo tail -f /var/log/nginx/access.log

# Error logs
sudo tail -f /var/log/nginx/error.log
```

### Sumber Daya Sistem

```bash
# CPU and memory usage
htop

# Disk usage
df -h

# Network connections
netstat -tulpn | grep -E '3000|20129'
```

---

## 🚨 Pemecahan Masalah

### Aplikasi Tidak Bisa Dijalankan

```bash
# Check logs
pm2 logs yurrouter

# Check if ports are in use
sudo lsof -i :3000
sudo lsof -i :20129

# Check environment variables
pm2 env yurrouter
```

### Nginx 502 Bad Gateway

```bash
# Check if YurRouter is running
pm2 status

# Check Nginx error logs
sudo tail -f /var/log/nginx/error.log

# Test Nginx configuration
sudo nginx -t
```

### Streaming SSE Tidak Berfungsi

Pastikan `proxy_buffering off` sudah diatur di konfigurasi Nginx untuk dukungan SSE.

### Error Izin Ditolak (Permission Denied)

```bash
# Fix data directory permissions
sudo chown -R $USER:$USER /var/lib/yurrouter
chmod 755 /var/lib/yurrouter
```

---

## 🔗 Langkah Selanjutnya

- [Hubungkan Provider](/providers/subscription.md)
- [Siapkan Combo](/features/combos.md)
- [Integrasikan dengan Tool](/integration/cursor.md)
