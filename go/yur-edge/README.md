# yur-edge (Go)

Sidecar reverse proxy **opsional** di depan YurRouter. Server utama
tetap Next.js di port 20129; sidecar ini menambah lapisan yang
tidak dimiliki server utama tanpa menyentuh jalur request-nya:

- `GET /healthz` — hidupnya sidecar sendiri (tetap menjawab saat
  event loop Node sibuk / upstream mati).
- `GET /readyz` — upstream `/api/health` menjawab 2xx.
- `GET /metrics` — Prometheus text: request per kelas status +
  histogram latensi (tanpa label path/model, kardinalitas aman).
- Sisanya diteruskan ke upstream, streaming SSE aman (flush per
  tulis, tanpa timeout total; batas hanya sampai header pertama).
- Rate limit token-bucket per IP klien (opt-in).
- `X-Request-Id` diteruskan/dibuatkan, log request terstruktur.

IP klien diambil dari `RemoteAddr`, bukan `X-Forwarded-For` (bisa
dipalsukan). Di belakang proxy publik semua klien terlihat satu IP,
jadi rate limit bersifat global — disengaja, lihat kepala
`main.go`.

## Jalankan

```bash
cd go/yur-edge
go build -trimpath -ldflags='-s -w' -o yur-edge .
YUR_EDGE_LISTEN=127.0.0.1:20130 \
YUR_EDGE_UPSTREAM=http://127.0.0.1:20129 \
YUR_EDGE_RATE_PER_MIN=600 \
./yur-edge
```

Lalu arahkan tunnel/proxy publik ke 20130, bukan langsung 20129.

| Env | Default | Arti |
|---|---|---|
| `YUR_EDGE_LISTEN` | `127.0.0.1:20130` | alamat dengar |
| `YUR_EDGE_UPSTREAM` | `http://127.0.0.1:20129` | URL YurRouter |
| `YUR_EDGE_RATE_PER_MIN` | `0` (mati) | token/menit per IP |
| `YUR_EDGE_RATE_BURST` | = per-menit | kapasitas bucket |

## Test

```bash
go vet ./... && go test ./...
```

Status: belum di-wire ke CLI/launcher (sengaja — jalankan manual
dulu; integrasi launcher menyusul bila terbukti dipakai).
