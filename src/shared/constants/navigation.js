// Kompatibilitas path lama. Definisi navigasi TUNGGAL sekarang berada di
// src/shared/navigation.js (modul data murni siap Svelte); file ini hanya
// meneruskan ekspornya supaya konsumen lama tidak perlu berubah serentak.
// Jangan menambah definisi menu di sini.
export * from "../navigation.js";
