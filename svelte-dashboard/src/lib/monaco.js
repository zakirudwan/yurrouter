// Monaco lazy-load — sistem yang sama dengan dashboard legacy:
// @monaco-editor/react di sana tidak memakai paket monaco-editor dari
// node_modules; loader-nya mengambil Monaco dari jsdelivr, di-pin ke
// versi package.json lewat src/shared/constants/monaco.js
// (MONACO_VERSION/MONACO_VS_PATH). Di sini pin yang sama dipakai dan
// loader AMD-nya baru diunduh saat editor pertama kali dipasang,
// jadi bundle v2 tidak ikut membengkak oleh Monaco (~MB).
// tests/unit/monaco-version.test.js menjaga pin legacy tetap sama
// dengan paket terpasang; samakan MONACO_VERSION di bawah bila naik.

export const MONACO_VERSION = "0.57.0";
export const MONACO_VS_PATH = `https://cdn.jsdelivr.net/npm/monaco-editor@${MONACO_VERSION}/min/vs`;

const LOAD_TIMEOUT_MS = 15000;

let monacoPromise = null;

/**
 * Muat Monaco sekali (singleton) lewat loader AMD jsdelivr.
 * Gagal/timeout -> promise dibuang supaya panggilan berikutnya
 * bisa mencoba lagi; pemanggil menampilkan fallback textarea.
 */
export function loadMonaco() {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Monaco hanya bisa dimuat di browser."));
  }
  if (window.monaco?.editor) return Promise.resolve(window.monaco);
  if (monacoPromise) return monacoPromise;

  monacoPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      monacoPromise = null;
      reject(new Error("Memuat editor Monaco kehabisan waktu."));
    }, LOAD_TIMEOUT_MS);
    const fail = (message) => {
      clearTimeout(timer);
      monacoPromise = null;
      reject(new Error(message));
    };

    // Tanpa MonacoEnvironment, sama seperti @monaco-editor/loader legacy:
    // Monaco jatuh ke worker main-thread untuk layanan bahasa.
    const start = () => {
      if (!window.require?.config) {
        fail("Loader Monaco tidak tersedia.");
        return;
      }
      window.require.config({ paths: { vs: MONACO_VS_PATH } });
      window.require(
        ["vs/editor/editor.main"],
        () => {
          clearTimeout(timer);
          if (window.monaco?.editor) resolve(window.monaco);
          else fail("Editor Monaco gagal dimuat.");
        },
        () => fail("Editor Monaco gagal dimuat.")
      );
    };

    if (window.require?.config) {
      start();
      return;
    }
    const script = document.createElement("script");
    script.src = `${MONACO_VS_PATH}/loader.js`;
    script.async = true;
    script.onload = start;
    script.onerror = () => fail("Loader Monaco gagal diunduh.");
    document.head.appendChild(script);
  });
  return monacoPromise;
}
