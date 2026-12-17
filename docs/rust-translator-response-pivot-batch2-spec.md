# Spec batch translator pivot Rust #2 — response (18 Des 2026)

## Posisi + pilihan batch (jujur, parsial)
Sesudah pivot batch #1 (c317becd, request OpenAI -> Claude/Gemini/
Antigravity di Rust belakang `YUR_NATIVE_TRANSLATOR=1`, golden
83/83, bench native masih lebih lambat), sisa pivot response
Claude/Gemini/Antigravity -> OpenAI masih JS murni:
`claudeToOpenAIResponse` (`response/claude-to-openai.js`, terdaftar
`claude:openai`) dan `geminiToOpenAIResponse`
(`response/gemini-to-openai.js`, terdaftar `gemini:openai`,
`gemini-cli:openai`, `antigravity:openai`, dan `vertex:openai`).
Antigravity -> OpenAI BUKAN fungsi terpisah: upstream Antigravity
mengembalikan bentuk Gemini terbungkus `{response: {...}}` dan
fungsi Gemini yang sama yang mengupasnya. Karena switch-nya di
dalam fungsi, `vertex:openai` ikut ter-switch bila flag nyala —
tidak bisa dipisah tanpa mengubah registry; dicatat apa adanya,
bukan disembunyikan. `openai-to-antigravity.js` adalah arah
sebaliknya (OpenAI -> Antigravity, untuk klien Antigravity) dan
TIDAK masuk batch ini.

Beda mendasar dari batch #1: fungsi response ini **stateful per
chunk stream**. Mereka memutasi `state` (messageId, model, usage,
toolCalls Map, finishReason, pendingThoughtSignature, …) dan
Gemini punya efek samping `storeGeminiThoughtSignature`. Port
harus mereproduksi hasil chunk DAN mutasi state DAN efek samping,
atau jatuh ke fallback JS utuh tanpa menyentuh apa pun.

**Masuk batch ini**
1. Rust murni di `rust/yur-native/src/translator.rs` (reuse
   `to_open_ai_finish`, `js_string`/`js_number`, parser/serializer
   JSON yang sudah ada; helper baru `to_open_ai_usage` meniru
   `concerns/usage.js` cabang claude+gemini + `buildUsage`, dan
   `build_chunk` meniru `concerns/chunk.js`):
   - `claude_to_openai_response(chunk, state, tool_names,
     tool_calls_size, tool_call_entry, now_ms)`
   - `gemini_to_openai_response(chunk, state, tool_names, now_ms)`
   Keduanya mengembalikan `Option<ResponsePivot>`; `None` =
   bentuk tidak dicerminkan persis -> fallback JS. Sukses =
   `{ result, patch, tool_call_ops, effects }`:
   - `result`: array chunk OpenAI atau null, persis JS (urutan
     kunci ikut).
   - `patch`: daftar assignment state berurutan persis urutan JS
     mengeksekusinya, `[key, hasValue, value]` (`hasValue=false`
     = assign `undefined`, mis. `state.model` dari message_start
     tanpa model). Duplikat dipertahankan (assign berulang).
   - `tool_call_ops` (Claude saja): `["set", key, toolCall]` /
     `["appendArgs", key, partialJson]` untuk Map
     `state.toolCalls`, berurutan. Wrapper menjalankan
     `arguments += partialJson` persis JS; nilai arguments lama
     tidak menyeberang envelope (tumbuh tiap delta, mengirimnya
     utuh per chunk itu kuadratik).
   - `effects` (Gemini saja): `[[callId, signature], …]` panggilan
     `storeGeminiThoughtSignature` yang benar-benar menyimpan
     (callId + signature string non-kosong — persis guard fungsi
     aslinya; panggilan yang di-guard jadi no-op tidak
     diteruskan, hasil teramati identik).
   Envelope JSON-string napi baru:
   `translatorClaudeToOpenaiResponse`,
   `translatorGeminiToOpenaiResponse`.
2. State/entropi/efek tetap milik JS, dipasok/diterapkan wrapper
   `tryNativeResponseClaude/Gemini` di
   `src/lib/yur/translatorNative.js`:
   - Proyeksi state minimal: hanya field yang dibaca fungsi itu
     (Claude: messageId, model, toolCallIndex,
     serverToolBlockIndex, finishReason, finishReasonSent, usage;
     Gemini: messageId, model, functionIndex, geminiToolCallCount,
     pendingThoughtSignature, usage). Field yang hanya ditulis
     (textBlockStarted, thinkingBlockStarted, finishReason Gemini)
     tidak diproyeksikan, hanya muncul di patch. Field lain di
     state (provider, sessionId, streamToolCallIds, …) tidak
     disentuh jalur native.
   - `state.toolCalls` tidak diserialisasi utuh per chunk (bisa
     besar; argumen tool tumbuh): wrapper memasok `size` + entri
     minimal untuk `chunk.index` saja (`{index,id,hasArguments}` tanpa nilai arguments
     atau penanda `bad` bila bentuknya asing). Rust yang
     memutuskan entri itu benar-benar dibutuhkan; bentuk asing
     yang tidak disentuh chunk ini tidak memaksa fallback.
   - `state.toolNameMap` tidak diserialisasi utuh: wrapper
     me-resolve lookup hanya untuk nama tool yang muncul di chunk
     ini (`toolNames: {nama: hasilMap|null}`); Rust meminta nama
     di luar peta itu -> `None` -> fallback (ekstraksi wrapper
     tidak pernah jadi sumber kebenaran).
   - Entropi: satu `nowMs = Date.now()` dari wrapper memasok
     `created`, fallback `msg_<now>`, dan fallback callId Gemini.
     JS asli memanggil `Date.now()` per chunk hasil; dalam satu
     chunk upstream nilainya praktis sama, dan batas detik yang
     terlewat di tengah chunk bisa menggeser `created` 1 detik
     dari yang JS hasilkan — dicatat sebagai perbedaan yang
     disengaja dan terlihat.
   - Penerapan: wrapper memvalidasi envelope utuh DULU, baru
     menerapkan patch (berurutan) + tool_call_ops ke Map asli +
     effects lewat callback `storeGeminiThoughtSignature` yang
     diteruskan pemanggil (dengan `state.sessionId` dan
     `state.model` sesudah patch — model tidak berubah di tengah
     chunk sesudah init, jadi sama dengan saat JS memanggilnya).
     Rust gagal/bentuk di luar kontrak = tidak ada yang diterapkan,
     fungsi JS asli jalan atas state yang belum tersentuh,
     termasuk throw dan efek parsialnya sendiri. Tidak ada efek
     ganda: signature hanya disimpan jalur yang benar-benar jalan.
3. Switch hot path di fungsi response JS itu sendiri, di belakang
   flag yang SUDAH ADA `YUR_NATIVE_TRANSLATOR=1` persis (default
   mati = JS persis, produksi tidak berubah). Wrapper
   mengembalikan `null` = fallback, atau `{ result }` (result bisa
   null = chunk memang tidak menghasilkan apa-apa, patch tetap
   diterapkan). Fungsi JS asli tetap utuh sebagai fallback.
4. Kontrak input ketat (semua -> fallback JS, bukan tebakan):
   chunk objek polos aman-JSON ketat (pola batch #1:
   lone-surrogate/-0/getter/non-enumerable/symbol/frozen/sparse/
   aliasing), state objek polos extensible dengan field yang
   ditulis berupa data-property writable atau belum ada (accessor/
   non-writable -> fallback, JS mereproduksi throw-nya sendiri),
   field terproyeksi aman-JSON ketat, `toolCalls`/`toolNameMap`
   Map persis (bukan subclass; toolNameMap boleh null/undefined).
   Di dalam kontrak, Rust meniru semantik JS untuk nilai JSON yang
   ada, termasuk koersi (`String()`, `+` string/angka, truthiness,
   `||`) di tempat JS mengkoersi. Bentuk yang JS tangani tapi
   tidak terwakili JSON di hasil (mis. `model: undefined` di chunk
   hasil, nama/id tool `undefined`, index toolCall NaN) -> `None`
   -> fallback, bukan kunci yang dihilangkan diam-diam.
5. Golden differential lawan JS hidup: fixture
   `rust/yur-native/fixtures/translator-response-pivot-golden.json`
   di-generate `generate-response-pivot.mjs` yang menjalankan
   fungsi response JS asli (flag mati, `Date.now` dipin) atas
   korpus per target (claude/gemini), merekam result + state
   sesudah (field relevan, urutan kunci) + isi toolCalls Map
   sesudah + effects (diverifikasi lewat
   `getGeminiThoughtSignatureSync` dengan session unik per kasus).
   Tes Rust menerapkan patch/ops Rust ke proyeksi input dan
   membandingkan semuanya sebagai string JSON persis. Jumlah kasus
   dikunci persis per target. Regenerasi deterministik.

**Tidak masuk batch ini (eksplisit, batch berikut)**
- Response pivot lain: openai -> claude/antigravity/responses,
  kiro/cursor/ollama/commandcode -> openai, kiro -> claude.
- Request pivot lain (kiro/cursor/ollama/commandcode/vertex/
  responses, claude/gemini/antigravity -> openai) dan
  `translateResponse`/`translateRequest` di index.js (restoreToolNames,
  decloak, ensureStreamToolCallIds tetap JS; batch ini hanya
  mengganti langkah pivot di dalamnya).
- Aktivasi produksi: flag default mati; menyalakan
  `YUR_NATIVE_TRANSLATOR=1` di pale-tide/hermes-orkut/HP adalah
  keputusan + tes tersendiri. Pale-tide tidak disentuh.
- Budget-per-key tidak dihidupkan; branding tetap; Keybit/
  xiangchipi/Kei mati tidak disentuh; tidak menyalin 9router-rs;
  commit lokal saja (push/CI di luar).

## Klasifikasi kontrak (api-contract-testing)
Provider: fungsi pivot response terdaftar (`claude:openai`,
`gemini:openai`, `gemini-cli:openai`, `antigravity:openai`,
`vertex:openai` — yang terakhir ikut karena fungsi sama).
Konsumen dikenal: `translateResponse` (index.js) -> stream.js
(SSE ke klien, usage logging dari `state.usage`), executor zed
yang memanggil kedua fungsi langsung, dan hop kedua pivot
(openai -> claude/antigravity/responses yang berbagi `state` yang
sama). Klasifikasi: **bukan perubahan wire**. Migrasi pivot
bertahap di belakang flag opt-in default-mati. Hasil chunk
(urutan kunci, nilai, usage), mutasi state (nilai + urutan kunci
field yang disentuh), isi toolCalls Map, dan penyimpanan thought
signature harus persis JS untuk input dalam kontrak; kombinasi
lama (flag mati/addon hilang/input di luar kontrak/Rust menolak)
= JS utuh termasuk throw-nya. Rollback = matikan
`YUR_NATIVE_TRANSLATOR`.
Perbedaan yang disengaja dan terlihat pemanggil:
- Identitas objek: chunk hasil, `state.usage`, dan entri toolCalls
  jalur native adalah objek baru hasil parse JSON. Di JS, entri
  toolCalls adalah objek yang sama dengan tool_call di chunk yang
  sudah diemit (mutasi `arguments` berikutnya ikut mengubah chunk
  lama yang masih dipegang pemanggil), dan `finalChunk.usage`
  adalah referensi yang sama dengan `state.usage`. Jalur native
  tidak mereproduksi aliasing itu; nilai selalu sama. Tidak ada
  konsumen dikenal yang bergantung pada identitas itu (stream.js
  menserialisasi chunk segera).
- `created`/id berbasis waktu memakai satu `nowMs` per chunk
  upstream (di atas).
- Chunk yang hasilnya mengandung `undefined` (model/id/nama tool
  hilang) selalu dilayani JS, termasuk chunk-chunk berikutnya
  selama state membawa nilai itu (mis. `state.model` undefined).

Matriks kontrak yang diuji:
- Golden per target lawan JS hidup: semua event Claude
  (message_start/delta/stop, content_block start/delta/stop,
  server_tool_use, thinking, refusal, usage cache dari
  message_start vs delta, tool call + input_json_delta, nama tool
  dari toolNameMap, event tak dikenal, chunk tanpa type) dan
  bentuk Gemini (wrapper Antigravity vs telanjang, init vs
  lanjutan, text/thought/thoughtSignature berdiri-sendiri +
  nempel text/functionCall, pending signature, functionCall
  dengan/tanpa id/args, inlineData gambar, usageMetadata +
  turunan candidates, finishReason semua cabang + tool_calls
  override, candidates kosong/hilang, part kosong) plus kasus
  fallback (bentuk yang JS lempar/koersi di luar JSON).
- Vitest hot-path: sekuens stream utuh flag mati vs nyala per
  target (hasil + state akhir + toolCalls + signature tersimpan),
  saksi native benar-benar jalan (identitas entri toolCalls vs
  chunk hasil berbeda di jalur native, sama di JS), fallback
  terbukti (flag mati, addon hilang, chunk lone-surrogate/frozen/
  getter, state frozen, toolCalls bukan Map).
- Bench pivot response JS vs native (opt-in; angka apa adanya,
  bukan klaim menang) chunk teks kecil dan chunk besar.

Celah yang diketahui dan diterima di batch ini:
- Ekstraksi nama tool oleh wrapper hanya optimasi proyeksi; nama
  yang terlewat membuat Rust menolak dan JS melayani — benar tapi
  lebih lambat untuk bentuk chunk yang tidak diekstrak.
- `storeGeminiThoughtSignature` diterapkan sesudah patch; bila ia
  melempar (guard-nya membuat ini praktis mustahil), state sudah
  ter-update penuh sedangkan JS akan berhenti di tengah chunk.
- Proyeksi `usage` utuh: state.usage asing yang tidak aman-JSON
  (mis. berisi Map dari translator lain) memaksa fallback selama
  usage itu bertahan di state.

## Gate
- Tes Rust yur-native (unit lama + golden response pivot baru)
  hijau; fmt/clippy untuk file yang disentuh sebatas tidak
  menambah pelanggaran baru (yur-native belum rustfmt-clean lama,
  tidak diformat massal — sama seperti batch sebelumnya).
- Vitest response pivot baru + native-translator(-pivot) lama +
  tes translator response terkait hijau.
- Review adversarial sendiri (kuota 15+15 tidak terpenuhi, satu
  agent): kasus tepi di atas adalah hasil review itu; temuan yang
  tidak bisa difix dicatat sebagai celah, bukan disembunyikan.
