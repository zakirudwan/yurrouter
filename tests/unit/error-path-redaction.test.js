// Hardening error wire (adaptasi OmniRoute 6bfc15beae / bfdfdba58a):
// pencocokan teks error linear-time, redaksi path panjang, dan batas nama
// model 512 karakter. Lihat NOTICE untuk atribusi MIT.
import { describe, it, expect } from "vitest";
import {
  redactErrorPaths,
  stripErrorStackTail,
  stripRecognizedErrorStackTail,
} from "../../open-sse/utils/errorPathRedaction.js";
import { sanitizeErrorMessage } from "../../open-sse/utils/error.js";

const REDACTED = [
  ["open \\reports\\2026\\sales failed", "open <path> failed"],
  ["open '\\reports\\sales' failed", "open '<path>' failed"],
  ["open \\sales.csv failed", "open <path> failed"],
  ["open \\Temp failed", "open <path> failed"],
  ["open \\reports failed", "open \\reports failed"],
  ["open \\reports\\ failed", "open \\reports\\ failed"],
  ["open \\reports failed, see \\notes too", "open \\reports failed, see \\notes too"],
  ["a/b/c stays, path=/srv/app/a.ts:1:2, retry", "a/b/c stays, path=<path>, retry"],
  ["read /home/a/notes failed when idle", "read <path> failed when idle"],
  ["read /home/a/my notes failed when opening docs/july", "read <path>"],
  ["read /home/a/notes failed but docs/july failed when idle", "read <path> failed when idle"],
  [
    "read /home/a/notes failed, then GET /v1/models failed",
    "read <path> failed, then GET /v1/models failed",
  ],
  // Span path berhenti di akhir baris; baris diagnostik berikutnya tidak ikut ditelan.
  ["read /home/a/notes\nnext line", "read <path>\nnext line"],
  ["read /home/a/my notes\nnext line\nafter", "read <path>\nnext line\nafter"],
  // Marker kredensial dari sanitizer lokal (huruf kecil) menghentikan span path.
  [
    "TLS failed at /srv/app access_token=[redacted]",
    "TLS failed at <path> access_token=[redacted]",
  ],
  // Route shield hanya untuk path API relatif; path absolut tetap diredaksi
  // meskipun didahului HTTP method / kata Route.
  ["GET /etc/passwd", "GET <path>"],
  ["Route /home/a/secret", "Route <path>"],
  ['GET "/etc/passwd"', 'GET "<path>"'],
  ["GET '/home/a/secret'", "GET '<path>'"],
  ["Error: Cannot GET /home/user/app/secret.txt", "Error: Cannot GET <path>"],
  ["POST /home/a/app/server.js", "POST <path>"],
  ["GET /srv/app/config.json failed", "GET <path> failed"],
  ["GET /custom/secret.txt", "GET <path>"],
  ["GET /api/secret.txt", "GET <path>"],
  ["GET /custom/app.js?x=1", "GET <path>?x=1"],
  ["GET /custom/secret.py#frag", "GET <path>"],
  ["Route /custom/app.js?x=1", "Route <path>?x=1"],
  ["GET /v1/models", "GET /v1/models"],
  ["Route /v1/chat/completions", "Route /v1/chat/completions"],
];

const STACKS = [
  ["stopped\n\n  \r\n at run (/srv/app/a.ts:1:2)", "stopped"],
  ["stopped\nretry\nrun@/srv/app/a.ts:1:2", "stopped\nretry"],
  ["stopped\nrun@home next\nrun@/x/a.ts:1:2.", "stopped\nrun@home next"],
  ["one\n\n\ntwo\n\nthree", "one\n\n\ntwo\n\nthree"],
  ["at foo (/srv/app/a.ts:1:2)", ""],
  ["Error: boom\nat foo (/home/operator/app/server.js:1:2)", "Error: boom"],
  ["boom\n    at foo/bar.py:1:2", "boom"],
  ["Error: x\n at node:internal/timers:123", "Error: x"],
  ["Error: x\n at foo/bar.py:12", "Error: x"],
];

describe("errorPathRedaction (adaptasi OmniRoute)", () => {
  for (const [text, expected] of REDACTED) {
    it(`redactErrorPaths: ${text}`, () => {
      expect(redactErrorPaths(text)).toBe(expected);
    });
  }

  for (const [text, expected] of STACKS) {
    it(`stack frames are cut from ${JSON.stringify(text)}`, () => {
      expect(stripRecognizedErrorStackTail(text)).toBe(expected);
      const serialized = JSON.stringify(text).slice(1, -1);
      expect(stripErrorStackTail(serialized)).toBe(JSON.stringify(expected).slice(1, -1));
    });
  }

  it("teks error panjang dengan banyak separator selesai linear-time", () => {
    const LENGTH = 150_000;
    const long = (part) => part.repeat(Math.ceil(LENGTH / part.length)).slice(0, LENGTH);
    const start = performance.now();
    const results = [
      redactErrorPaths(long("a/")),
      redactErrorPaths(long("a\\")),
      redactErrorPaths(long("'\\")),
      redactErrorPaths(long("GET /a,/b but ")),
      redactErrorPaths(`/home/a ${long("but ")} b/c`),
      redactErrorPaths(long(":")),
      redactErrorPaths(long("(")),
      redactErrorPaths(long(" ")),
      stripErrorStackTail(long("\\n")),
      stripErrorStackTail(long("\\na@")),
      stripRecognizedErrorStackTail(long("\n")),
    ].map((text) => text.length);
    expect(results).toEqual([
      150_000, 150_000, 337_491, 192_856, 6,
      150_000, 150_000, 150_000,
      150_000, 147_948, 150_000,
    ]);
    expect(performance.now() - start).toBeLessThan(10_000);
  });

});

describe("sanitizeErrorMessage memakai redaksi path linear-time", { timeout: 60000 }, () => {
  it("path panjang dan kredensial pada pesan yang sama tetap ter-redact", () => {
    const longPath = `/home/operator/${"a/".repeat(40_000)}secret.js`;
    const out = sanitizeErrorMessage(`gagal di ${longPath} token=abc123secret user a@b.com`);
    expect(out).not.toContain("/home/operator");
    expect(out).not.toContain("abc123secret");
    expect(out).not.toContain("a@b.com");
  });

  it("pesan error dengan baris berikutnya tidak ditelan redaksi path", () => {
    expect(sanitizeErrorMessage("read /home/a/notes\nnext line")).toBe("read <path>\nnext line");
    expect(sanitizeErrorMessage("Error: boom\nat foo (/home/a/app.ts:1:2)")).toBe("Error: boom");
  });

  it("pesan panjang 150.000 karakter selesai cepat dan tetap dibatasi 2000 karakter", () => {
    for (const text of [
      "a/".repeat(75_000),
      "a".repeat(150_000),
      ".".repeat(150_000),
      ":".repeat(150_000),
      "(".repeat(150_000),
      " ".repeat(150_000),
    ]) {
      const start = performance.now();
      const out = sanitizeErrorMessage(text);
      expect(out.length).toBeLessThanOrEqual(2001);
      expect(performance.now() - start).toBeLessThan(2000);
    }
  });
});
