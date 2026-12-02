// SSRF guard bersama: apakah alamat IP privat / loopback / link-local /
// tidak bisa dirutekan ke internet publik (RFC 1918, RFC 3927, RFC 4291,
// RFC 6598, RFC 6890)? Menerima IPv4, IPv6, dan IPv4-mapped IPv6.
// Dipakai webhookDispatch (src/lib/yur) dan image concern — satu
// implementasi supaya klasifikasinya tidak drift antar salinan.

import { isIP } from "node:net";

function isPrivateIpv4Bytes([a, b]) {
  if (a === 10) return true; // 10/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 127) return true; // 127/8 loopback
  if (a === 169 && b === 254) return true; // 169.254/16 link-local (metadata!)
  if (a === 0) return true; // 0/8 ("this network")
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
  if (a >= 224) return true; // multicast + reserved (>= 224/4)
  return false;
}

/**
 * Parse IPv6 menjadi 16 byte, atau null bila tidak valid. Menangani
 * kompresi "::", bentuk expanded (0:0:0:0:0:0:0:1), IPv4 tertanam di
 * ekor (::ffff:10.0.0.1), dan zone id (fe80::1%eth0). Klasifikasi
 * berbasis byte — cek prefix string lama lolos bentuk expanded dan
 * IPv4-mapped heksadesimal (::ffff:7f00:1 = 127.0.0.1).
 */
function parseIpv6Bytes(v) {
  let s = v;
  const zone = s.indexOf("%");
  if (zone !== -1) s = s.slice(0, zone);
  // IPv4 tertanam: ganti ekor "a.b.c.d" dengan dua grup heksadesimal.
  const v4Tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Tail) {
    const parts = v4Tail[1].split(".").map(Number);
    if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    s = `${s.slice(0, v4Tail.index)}${hi}:${lo}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (text) => {
    if (!text) return [];
    const groups = text.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
    return groups.some((g) => Number.isNaN(g)) ? null : groups;
  };
  const head = parseGroups(halves[0]);
  const tail = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (head === null || tail === null) return null;
  let groups;
  if (halves.length === 2) {
    if (head.length + tail.length > 7) return null; // "::" = minimal satu grup nol
    groups = [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
  } else {
    if (head.length !== 8) return null;
    groups = head;
  }
  const bytes = [];
  for (const g of groups) bytes.push(g >> 8, g & 0xff);
  return bytes;
}

export function isPrivateIp(ip) {
  if (typeof ip !== "string" || !ip) return true; // fail-closed
  let v = ip.trim().toLowerCase();
  // Hostname URL IPv6 membawa kurung siku ("[2606:4700::1111]").
  if (v.startsWith("[") && v.endsWith("]")) v = v.slice(1, -1);
  const family = isIP(v.split("%")[0]);
  if (family === 4) {
    const parts = v.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    return isPrivateIpv4Bytes(parts);
  }
  if (family === 6) {
    const b = parseIpv6Bytes(v);
    if (!b) return true; // fail-closed
    // IPv4-mapped ::ffff:0:0/96 -> nilai IPv4-nya (termasuk bentuk hex).
    if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) {
      return isPrivateIpv4Bytes(b.slice(12));
    }
    if (b.every((x) => x === 0)) return true; // :: unspecified
    if (b.slice(0, 15).every((x) => x === 0) && b[15] === 1) return true; // ::1 loopback
    if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
    if ((b[0] & 0xfe) === 0xfc) return true; // fc00::/7 ULA
    if (b[0] === 0xff) return true; // ff00::/8 multicast
    return false;
  }
  return true; // bukan IP yang dikenali -> fail-closed
}
