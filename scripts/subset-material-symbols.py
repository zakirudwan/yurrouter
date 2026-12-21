#!/usr/bin/env python3
"""Subset font Material Symbols Outlined (3,87 MB) ke ikon yang benar-benar
dipakai dashboard.

Kenapa: font penuh berisi 4.262 nama ikon; dashboard hanya memakai ~315
nama. Di sinyal jelek font penuh adalah unduhan terbesar aplikasi —
jauh lebih besar dari semua JS awal digabung.

Cara kerja:
  1. Nama ikon yang valid diambil dari tabel GSUB font PENUH: setiap
     ligature mengeja satu nama ikon ("expand_more" -> glyph
     expand_more). Ini termasuk ALIAS yang nama glyph-nya beda
     ("assessment" -> glyph insert_chart, "phone" -> call, "3p" ->
     _3p). JANGAN pakai index.d.ts paket material-symbols sebagai
     daftar nama: isinya tidak sama dengan font-nya (371 nama GSUB
     tidak ada di sana, termasuk expand_more/done/auto_awesome) —
     itulah sebabnya subset lama kehilangan 62 ikon terpakai.
  2. Kumpulkan semua string literal di src/**.{js,jsx} (kecuali
     direktori server/non-UI src/app/api/**, src/lib/**, src/sse/**,
     src/mitm/** -- literal di sana, mis. "notes", bukan ikon) DAN
     open-sse/providers/registry/**.js (display.icon tiap provider
     dirender dashboard, jadi ikon registry wajib ikut) yang cocok
     dengan nama valid di atas, plus teks JSX `>nama_ikon<`. Ini
     menangkap ikon statis, ikon dari props (`icon: "hub"`), dan ikon
     hasil ternary — semuanya literal di kode. Nama ikon TIDAK pernah
     dibangun dinamis (tidak ada template string pembentuk nama ikon).
  3. Tambahkan EXTRA_ICONS (ikon UI umum) sebagai pengaman.
  4. Pangkas tabel GSUB dulu ke ligature nama terpakai saja (tanpa ini
     closure subsetter menarik SEMUA ikon karena komponen ligature
     adalah huruf biasa), lalu subset per-glyph tujuan ligature (plus
     varian `.fill`-nya) dengan fitur rlig/rclt dipertahankan, supaya
     teks "expand_more" tetap jadi glyph ikon di browser.
  5. Pin sumbu variabel wght=400, GRAD=0, opsz=24 — persis nilai yang
     dipakai globals.css (.material-symbols-outlined); hanya FILL
     0..1 yang dipertahankan variabel (class .fill-1).
  6. Hasil: src/app/material-symbols-subset.woff2, dimuat oleh
     src/app/material-symbols.css (diimpor root layout).

Gagal keras (exit nonzero, font lama tidak disentuh) bila:
  - ada ikon terkumpul/EXTRA_ICONS yang tidak punya ligature di font
    penuh, atau
  - verifikasi hasil menemukan ikon tanpa ligature/glyph (termasuk
    varian .fill yang ada di font penuh).
Nilai `icon: "..."` eksplisit yang bukan nama ikon valid hanya
diperingatkan keras beserta lokasinya, tidak menggagalkan: itu bug
data di file sumbernya (mis. registry), di luar kuasa script ini —
perbaiki namanya di sana, lalu jalankan ulang.

Jalankan ulang setiap menambah ikon baru yang belum pernah dipakai:
  python3 scripts/subset-material-symbols.py
Butuh fonttools: pip install fonttools brotli
"""

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
REGISTRY = ROOT / "open-sse" / "providers" / "registry"
SCAN_DIRS = [SRC, REGISTRY]
# Direktori server/non-UI yang dikecualikan dari scan ikon, dicerminkan
# persis di tests/unit/material-symbols-subset.test.js (pin paritas).
EXCLUDED_DIRS = [SRC / "app" / "api", SRC / "lib", SRC / "sse", SRC / "mitm"]
FONT_IN = ROOT / "node_modules/material-symbols/material-symbols-outlined.woff2"
FONT_OUT = SRC / "app/material-symbols-subset.woff2"

# Ikon UI umum sebagai pengaman (mis. untuk state kosong/error yang
# mungkin ditambah belakangan). Biaya per ikon kecil.
EXTRA_ICONS = [
    "add_circle", "arrow_drop_down", "arrow_drop_up", "check_box",
    "check_box_outline_blank", "content_paste", "bookmark",
    "favorite", "filter_list", "flag", "info",
    "more_horiz", "more_vert", "open_in_full", "person_add",
    "reply", "share", "sort_by_alpha",
    "thumb_down", "thumb_up", "undo", "redo", "zoom_in", "zoom_out",
]

# Cap 64: nama ikon terpanjang font penuh 43 karakter
# (signal_cellular_connected_no_internet_4_bar) — cap 40 melewatkannya.
LITERAL_RE = re.compile(r'["\'`]([a-z0-9_]{2,64})["\'`]')
JSX_TEXT_RE = re.compile(r">\s*([a-z0-9_]{2,64})\s*<")
# Referensi ikon eksplisit: icon: "hub", icon="hub", icon={"hub"}.
EXPLICIT_ICON_RE = re.compile(r'\bicon\s*[:=]\s*\{?\s*["\'`]([a-z0-9_]+)["\'`]')


def ligature_map(font):
    """{nama ikon yang dieja ligature: nama glyph tujuan} dari GSUB.

    Nama dieja dari komponen ligature lewat cmap terbalik, jadi alias
    ikut terbaca apa adanya ("assessment" -> "insert_chart").
    """
    rev_cmap = {glyph: chr(cp) for cp, glyph in font.getBestCmap().items()}
    names = {}
    undecodable = 0
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            ext = getattr(sub, "ExtSubTable", sub)
            for first, ligs in getattr(ext, "ligatures", {}).items():
                for lig in ligs:
                    try:
                        name = "".join(
                            rev_cmap[g] for g in [first] + list(lig.Component)
                        )
                    except KeyError:
                        undecodable += 1
                        continue
                    names[name] = lig.LigGlyph
    if undecodable:
        print(f"PERINGATAN: {undecodable} ligature GSUB tidak bisa dieja "
              "lewat cmap, dilewati")
    return names


def collect_icons(valid_names):
    """(ikon terpakai, {nilai icon: eksplisit: [lokasi]})."""
    used = set()
    explicit = {}
    for scan_dir in SCAN_DIRS:
        if not scan_dir.is_dir():
            sys.exit(f"direktori scan tidak ditemukan: {scan_dir}")
        for path in sorted(scan_dir.rglob("*")):
            if path.suffix not in (".js", ".jsx"):
                continue
            # Direktori server/non-UI (EXCLUDED_DIRS): literal di sana
            # (mis. "preview"/"notes") bukan ikon dashboard.
            if any(excluded in path.parents for excluded in EXCLUDED_DIRS):
                continue
            text = path.read_text(errors="ignore")
            for lit in LITERAL_RE.findall(text) + JSX_TEXT_RE.findall(text):
                if lit in valid_names:
                    used.add(lit)
            for match in EXPLICIT_ICON_RE.finditer(text):
                line = text.count("\n", 0, match.start()) + 1
                loc = f"{path.relative_to(ROOT)}:{line}"
                explicit.setdefault(match.group(1), []).append(loc)
    return used, explicit


def main():
    try:
        from fontTools.ttLib import TTFont
    except ImportError:
        sys.exit("fonttools belum terpasang: pip install fonttools brotli")
    if not FONT_IN.exists():
        sys.exit(f"font sumber tidak ditemukan: {FONT_IN} (npm install dulu)")

    font = TTFont(FONT_IN)
    name_to_glyph = ligature_map(font)
    if not name_to_glyph:
        sys.exit("GAGAL: tidak ada ligature ikon terbaca dari GSUB font penuh")
    glyph_order = set(font.getGlyphOrder())
    cmap = font.getBestCmap()

    used, explicit = collect_icons(set(name_to_glyph))
    invalid_explicit = {
        name: locs for name, locs in sorted(explicit.items())
        if name not in name_to_glyph
    }
    if invalid_explicit:
        print("PERINGATAN KERAS: nilai icon: berikut BUKAN nama ikon "
              "Material Symbols valid (akan tampil sebagai teks mentah); "
              "perbaiki di file sumbernya:")
        for name, locs in invalid_explicit.items():
            print(f"  {name!r}: {', '.join(locs)}")

    icons = sorted(used | set(EXTRA_ICONS))
    unknown = [i for i in icons if i not in name_to_glyph]
    if unknown:
        sys.exit(f"GAGAL: ikon tanpa ligature di font penuh: {unknown}")
    print(f"{len(icons)} ikon dikumpulkan dari src + registry provider "
          f"+ EXTRA_ICONS (dari {len(name_to_glyph)} nama valid GSUB)")

    # Glyph tujuan tiap nama (alias -> glyph kanonisnya) + varian .fill.
    target_glyphs = {name_to_glyph[i] for i in icons}
    glyphs = set(target_glyphs)
    fill_glyphs = {g + ".fill" for g in target_glyphs
                   if g + ".fill" in glyph_order}
    glyphs |= fill_glyphs
    # Huruf/angka/underscore: komponen ligature nama ikon.
    for ch in "abcdefghijklmnopqrstuvwxyz0123456789_ ":
        glyph = cmap.get(ord(ch))
        if glyph:
            glyphs.add(glyph)

    # Pangkas GSUB ke ligature nama terpakai saja (dieja persis, jadi
    # alias yang dipakai selamat, alias lain ke glyph sama dibuang),
    # dan mapping single-subst (.fill) ke glyph tujuan saja.
    wanted_names = set(icons)
    rev_cmap = {glyph: chr(cp) for cp, glyph in cmap.items()}
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            ext = getattr(sub, "ExtSubTable", sub)
            if hasattr(ext, "ligatures"):
                kept = {}
                for first, ligs in ext.ligatures.items():
                    good = []
                    for lig in ligs:
                        try:
                            name = "".join(
                                rev_cmap[g]
                                for g in [first] + list(lig.Component)
                            )
                        except KeyError:
                            continue
                        if name in wanted_names:
                            good.append(lig)
                    if good:
                        kept[first] = good
                ext.ligatures = kept
            if hasattr(ext, "mapping"):
                ext.mapping = {
                    k: v for k, v in ext.mapping.items() if k in target_glyphs
                }

    from fontTools import subset
    from fontTools.varLib.instancer import instantiateVariableFont

    options = subset.Options(flavor="woff2", layout_features=["rlig", "rclt"],
                             glyph_names=True)
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(glyphs=sorted(glyphs))
    subsetter.subset(font)
    instantiateVariableFont(
        font, {"wght": 400, "GRAD": 0, "opsz": 24}, inplace=True
    )
    font.flavor = "woff2"
    tmp_out = FONT_OUT.parent / (FONT_OUT.name + ".tmp")
    font.save(tmp_out)

    # Verifikasi hasil SEBELUM mengganti font lama: setiap ikon harus
    # punya ligature yang mengeja namanya ke glyph tujuan yang sama,
    # dan glyph tujuan (+ .fill bila ada di font penuh) harus selamat.
    out = TTFont(tmp_out)
    out_names = ligature_map(out)
    out_glyphs = set(out.getGlyphOrder())
    lost = [i for i in icons if out_names.get(i) != name_to_glyph[i]]
    lost_glyphs = sorted((target_glyphs | fill_glyphs) - out_glyphs)
    if lost or lost_glyphs:
        tmp_out.unlink(missing_ok=True)
        sys.exit(f"GAGAL verifikasi, font lama tidak disentuh: "
                 f"ikon tanpa ligature benar={lost} "
                 f"glyph hilang={lost_glyphs}")
    os.replace(tmp_out, FONT_OUT)

    size_kb = FONT_OUT.stat().st_size / 1024
    print(f"hasil: {FONT_OUT.relative_to(ROOT)} {size_kb:.1f} KB "
          f"(dari {FONT_IN.stat().st_size / 1024:.0f} KB), "
          f"{len(out_glyphs)} glyph, {len(out_names)} ligature")
    print("verifikasi OK: semua ikon punya glyph + ligature")
    print(json.dumps({"icons": len(icons), "sizeKb": round(size_kb, 1)}))


if __name__ == "__main__":
    main()
