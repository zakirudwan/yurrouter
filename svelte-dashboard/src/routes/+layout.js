// SPA statis: tidak ada SSR, semua rute di-prerender jadi HTML kosong
// yang diisi di klien (data dari /api/... satu origin).
export const ssr = false;
export const prerender = true;
export const trailingSlash = "always";
