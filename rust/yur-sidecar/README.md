# yur-sidecar

Axum streaming proxy `/v1`, `/v1/` dan `/v1/*` di depan Node
YurRouter (rewrite tahap 3). Di belakang flag: hanya jalan bila
`YUR_SIDECAR=1`.

- `YUR_SIDECAR_PORT` default 20130, bind 127.0.0.1, TCP_NODELAY
  di koneksi accept maupun client upstream (reqwest).
- `YUR_NODE_UPSTREAM` default http://127.0.0.1:20129; launcher
  (`scripts/sidecar-launcher.cjs`, dipanggil custom-server.js saat
  `listening`) menimpanya dengan port Node aktual dari
  `server.address().port`, kecuali env ini diset eksplisit.
- `YUR_SIDECAR_STALL_MS` default **0 (mati)** — watchdog stall
  per chunk milik Node; set >0 untuk watchdog sidecar sendiri.
- `YUR_SIDECAR_HEADER_MS` default 210000: timeout hanya sampai
  header upstream diterima (`tokio::time::timeout` di `send()`).
  Badan stream sesudah header **tanpa deadline total**, jadi SSE
  panjang tidak terpotong; 0 = tanpa batas header.
- `YUR_SIDECAR_MAX_BODY_BYTES` default 134217728 (128 MiB): cap
  body request ditegakkan sambil streaming dengan backpressure
  (memori O(chunk), bukan buffer utuh); content-length di atas
  cap langsung 413, chunked yang melewati cap diputus 413.
- `/health` lokal; non-`/v1` (termasuk traversal `..`) = 404
  (dashboard tetap Node).
- Auth, routing, DB, usage tetap Node — sidecar tidak menulis DB.
- Header `x-yur-sidecar: 1` ditambah ke upstream; header
  kepercayaan klien dibuang, `x-forwarded-for` distempel IP peer.

## Packaging & fail-open

Binary dicari launcher dari `YUR_SIDECAR_BIN`, lalu
`rust/yur-sidecar/target/release/yur-sidecar`, lalu `yur-sidecar`
di root paket. `scripts/copy-standalone-assets.mjs` dan
`cli/scripts/build-cli.js` menyalin binary release ke root
standalone / `cli/app` **bila binary itu ada** saat packaging.

Fail-open eksplisit (disengaja, bukan bug): bila binary tidak ada
di paket (mis. build di platform tanpa toolchain Rust), gagal
start, atau port sidecar sudah dipegang proses lain/orphan
(bind gagal, tanpa panic), sidecar hanya log lalu berhenti dan
Node tetap melayani semua jalur sendiri. `YUR_SIDECAR=1` tanpa
binary tidak pernah menggagalkan boot Node. Launcher memberi
sidecar stdin pipe (`YUR_SIDECAR_STDIN_WATCH=1`): Node mati
termasuk SIGKILL -> stdin EOF -> sidecar berhenti, tidak orphan.

Aktivasi produksi menunggu bench RSS/latency/TTFT lawan Node +
tes pale-tide/hermes-orkut.
