# yur-edge (Go)

Sidecar reverse proxy **opsional** di depan YurRouter. Server utama
tetap Next.js di port 20129; sidecar ini menambah lapisan yang
tidak dimiliki server utama tanpa menyentuh jalur request-nya:

- `GET /healthz` — hidupnya sidecar sendiri (tetap menjawab saat
  event loop Node sibuk / upstream mati).
- `GET /readyz` — upstream `/api/health` menjawab 2xx (cek segar
  tiap request).
- `GET /statusz` — ringkasan JSON dari prober berkala: upstream
  up/down + latensi/status probe terakhir, uptime sidecar,
  hitungan request per kelas, keadaan circuit breaker. Selalu
  200 (laporan, bukan gerbang kesiapan).
- `GET /metrics` — Prometheus text: request per kelas status +
  histogram latensi (tanpa label path/model, kardinalitas aman),
  plus gauge `yur_edge_upstream_up` / latensi probe / breaker.
- Prober berkala menembak `/api/health` tiap 15 dtk (default;
  hanya mengisi statusz/gauge, tidak mengubah jalur proxy).
- Circuit breaker opt-in: setelah N kegagalan beruntun (probe
  gagal / transport proxy gagal) request ditolak cepat
  `503 yur_edge_circuit_open` + `Retry-After` selama cooldown,
  lalu satu request half-open menguji upstream. Respons 5xx
  dari upstream sendiri tidak dihitung kegagalan (prosesnya
  hidup). Default mati.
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
| `YUR_EDGE_PROBE_INTERVAL_SEC` | `15` | jeda probe `/api/health`, `0` = mati |
| `YUR_EDGE_BREAKER_THRESHOLD` | `0` (mati) | kegagalan beruntun sebelum breaker membuka |
| `YUR_EDGE_BREAKER_COOLDOWN_SEC` | `30` | lama breaker terbuka sebelum half-open |

## Test

```bash
go vet ./... && go test ./...
```

Status: belum di-wire ke CLI/launcher (sengaja — jalankan manual
dulu; integrasi launcher menyusul bila terbukti dipakai).
