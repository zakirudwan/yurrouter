// YurRouter Fase A (item 3) — pemilih akun (langkah ke-2 dari
// provider -> akun -> model).
//
// Ditampilkan HANYA bila provider yang dipilih punya >1 koneksi aktif.
// Dengan 1 akun, pemilih disembunyikan (induk tetap memakai akun itu
// sebagai connectionId untuk pinning backend — lihat useProviderModels).
//
// Label akun = identitas akun itu sendiri (nama/email koneksi) — DI
// SINILAH email boleh tampil: sebagai identitas AKUN, bukan sebagai
// nama provider (nama provider selalu dari katalog registry).

"use client";

import PropTypes from "prop-types";
import { Select } from "./Select";

export function accountLabel(connection) {
  if (!connection) return "";
  return connection.name || connection.id || "Akun";
}

export default function AccountPicker({
  connections = [],
  value = "",
  onChange,
  label = "Akun",
  disabled = false,
  className = "",
}) {
  const list = (connections || []).filter((c) => c && c.isActive !== false);
  // Satu akun (atau belum ada): tidak ada yang perlu dipilih.
  if (list.length <= 1) return null;
  return (
    <Select
      label={label}
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
      options={list.map((c) => ({ value: c.id, label: accountLabel(c) }))}
      placeholder="Pilih akun"
      disabled={disabled}
      className={className}
    />
  );
}

AccountPicker.propTypes = {
  connections: PropTypes.array,
  value: PropTypes.string,
  onChange: PropTypes.func,
  label: PropTypes.string,
  disabled: PropTypes.bool,
  className: PropTypes.string,
};
