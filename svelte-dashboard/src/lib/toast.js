// Toast bersama v2: antrean pemberitahuan singkat non-modal
// (tersalin, tema diganti, density diganti) yang dulu hanya
// berupa teks tombol berubah sesaat atau notice yang menggeser
// layout. Komponen penampilnya Toasts.svelte, dipasang sekali
// di +layout.svelte; halaman cukup memanggil toast().
import { writable } from "svelte/store";

const MAX_TOASTS = 4;
let nextId = 1;
const timers = new Map();

export const toasts = writable([]);

export function dismissToast(id) {
  const timer = timers.get(id);
  if (timer) {
    clearTimeout(timer);
    timers.delete(id);
  }
  toasts.update((list) => list.filter((t) => t.id !== id));
}

/**
 * Tampilkan toast. tone: "ok" | "warn" | "bad" | "info" (token
 * --yr-status-*). timeout ms; 0 = tetap sampai ditutup manual.
 */
export function toast(message, { tone = "ok", timeout = 3600 } = {}) {
  const id = nextId++;
  toasts.update((list) => [...list.slice(-(MAX_TOASTS - 1)), { id, message, tone }]);
  if (timeout > 0) {
    timers.set(
      id,
      setTimeout(() => dismissToast(id), timeout)
    );
  }
  return id;
}
