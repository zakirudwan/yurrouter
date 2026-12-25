# Spec batch: blok tool_use untuk delta tool-call streaming tanpa id

Tanggal: 25 Desember 2026
Status: diadopsi (diadaptasi dari 9router-go `a19f6db0`)
Referensi upstream: 9router-go commit
`a19f6db056122155aa4d2871459e628940bb7bb9` —
"fix(translator): open a content_block for id-less streaming tool-call deltas
(Closes #2932) (#2991)", file `internal/translator/response_stream.go`
(`TranslateOpenAIToClaudeStreamSession`). Lisensi MIT; lihat `NOTICE`.

## Masalah

Translator respons OpenAI → Claude (`open-sse/translator/response/openai-to-claude.js`)
hanya mendaftarkan blok `tool_use` ketika delta `tool_calls` membawa `tc.id`.
Sebagian upstream gaya lama (llama.cpp/new-api) mengirim delta tanpa `id`:

```json
{"index":0,"function":{"name":"get_weather","arguments":"{\"city\":\"Jakarta\"}"}}
```

Karena `tc.id` kosong, blok tidak pernah didaftarkan di `state.toolCalls`.
Argumen yang datang sesudahnya hanya di-buffer bila `state.toolCalls.get(idx)`
ada, jadi dibuang. Saat `finish_reason` tiba, loop flush hanya berjalan untuk
entri `state.toolCalls` yang terdaftar — klien menerima teks (atau respons
kosong) tanpa tool call sama sekali. Jalur passthrough format sama sudah punya
`ensureStreamToolCallIds`, tetapi jalur translasi OpenAI → Claude tidak
melewatinya.

## Bentuk di YurRouter

Di `openaiToClaudeResponse` (`open-sse/translator/response/openai-to-claude.js`):

1. Untuk setiap delta `tool_calls`, hitung `incomingName = tc.function?.name || ""`.
2. `effectiveId = tc.id || (!state.toolCalls.has(idx) && incomingName ?
   fallbackToolCallId(idx) : null)`, memakai helper yang sudah ada di
   `open-sse/translator/concerns/toolCall.js` (`call_<idx>_<ms>`; valid untuk
   `^[a-zA-Z0-9_-]+$` yang diwajibkan Anthropic).
3. Blok `content_block_start` (`type: "tool_use"`) didaftarkan memakai
   `effectiveId` dan `incomingName` bila `effectiveId` ada dan `idx` belum
   terdaftar. Prefix legacy `proxy_` tetap di-strip dari nama yang dikirim.
4. Delta arguments-only untuk `idx` yang belum terdaftar dan tanpa nama
   tetap dibuang (perilaku lama).
5. `tc.id` dari upstream tidak diubah dan tetap dipakai apa adanya; delta
   berikutnya untuk `idx` yang sama memakai blok yang sudah terdaftar.
6. Input chunk tidak dimutasi.

## Tes

`tests/unit/openai-to-claude.test.js`, blok
`"id-less streaming tool-call deltas"`:

- delta pertama tanpa id berisi nama + argumen mendaftarkan blok `tool_use`
  dengan id valid (`^[a-zA-Z0-9_-]+$`), argumen keluar sebagai
  `input_json_delta`, `content_block_stop` ada, dan `finish_reason: "stop"`
  dinormalisasi menjadi `tool_use`;
- delta argumen berikutnya tanpa id (nama hanya di delta pertama) masuk ke
  blok yang sama, satu delta argumen utuh;
- delta arguments-only tanpa registrasi maupun nama tetap dibuang
  (`state.toolCalls` kosong, tanpa `content_block_start`);
- dua tool call tanpa id dalam satu chunk mendapat dua id valid yang berbeda
  dan argumen masing-masing terpetakan ke index blok yang benar;
- nama `proxy_Read` tanpa id di-strip menjadi `Read` dan argumen `pages: ""`
  tetap disanitasi; `tc.id` upstream yang ada dipertahankan.

## Catatan

Ini perbaikan perilaku, bukan optimasi. Biaya tambahannya satu pengecekan
string per delta tool-call; bench baseline vs sesudah perubahan dilaporkan di
commit/reply batch.
