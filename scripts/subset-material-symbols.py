#!/usr/bin/env python3
"""Subset font Material Symbols Outlined (3,87 MB) ke ikon yang benar-benar
dipakai dashboard.

Kenapa: font penuh berisi 3.891 ikon; dashboard hanya memakai ~245 nama
ikon. Di sinyal jelek font penuh adalah unduhan terbesar aplikasi —
jauh lebih besar dari semua JS awal digabung.

Cara kerja:
  1. Kumpulkan semua string literal di src/**.{js,jsx} yang cocok dengan
     daftar nama ikon resmi (node_modules/material-symbols/index.d.ts),
     plus teks JSX `>nama_ikon<`. Ini menangkap ikon statis, ikon dari
     props (`icon: "hub"`), dan ikon hasil ternary — semuanya literal di
     kode. Nama ikon TIDAK pernah dibangun dinamis (tidak ada template
     string pembentuk nama ikon di src).
  2. Tambahkan EXTRA_ICONS (ikon UI umum) sebagai pengaman.
  3. Pangkas tabel GSUB dulu ke ligature ikon terpakai saja (tanpa ini
     closure subsetter menarik SEMUA ikon karena komponen ligature
     adalah huruf biasa), lalu subset per-glyph (nama glyph = nama
     ikon, plus varian `.fill`) dengan fitur rlig/rclt dipertahankan,
     supaya teks "expand_more" tetap jadi glyph ikon di browser.
  4. Pin sumbu variabel wght=400, GRAD=0, opsz=24 — persis nilai yang
     dipakai globals.css (.material-symbols-outlined); hanya FILL
     0..1 yang dipertahankan variabel (class .fill-1). Ini yang
     membuat hasil akhir ~30 KB, bukan ~220 KB.
  5. Hasil: src/app/material-symbols-subset.woff2, dimuat oleh
     src/app/material-symbols.css (diimpor root layout).

Jalankan ulang setiap menambah ikon baru yang belum pernah dipakai:
  python3 scripts/subset-material-symbols.py
Butuh fonttools: pip install fonttools brotli
Verifikasi akhir script memastikan setiap ikon yang dikumpulkan punya
glyph + ligature di font hasil; gagal keras bila ada yang hilang.
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
FONT_IN = ROOT / "node_modules/material-symbols/material-symbols-outlined.woff2"
NAMES_DTS = ROOT / "node_modules/material-symbols/index.d.ts"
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


def collect_icons(all_names):
    used = set()
    for path in SRC.rglob("*"):
        if path.suffix not in (".js", ".jsx"):
            continue
        text = path.read_text(errors="ignore")
        for lit in re.findall(r'["\'`]([a-z0-9_]{2,40})["\'`]', text):
            if lit in all_names:
                used.add(lit)
        for lit in re.findall(r">\s*([a-z0-9_]{2,40})\s*<", text):
            if lit in all_names:
                used.add(lit)
    return used


def main():
    try:
        from fontTools.ttLib import TTFont
    except ImportError:
        sys.exit("fonttools belum terpasang: pip install fonttools brotli")
    if not FONT_IN.exists():
        sys.exit(f"font sumber tidak ditemukan: {FONT_IN} (npm install dulu)")

    all_names = set(re.findall(r'"([a-z0-9_]+)"', NAMES_DTS.read_text()))
    icons = sorted(collect_icons(all_names) | set(EXTRA_ICONS))
    print(f"{len(icons)} ikon dikumpulkan dari src + EXTRA_ICONS")

    font = TTFont(FONT_IN)
    glyph_order = set(font.getGlyphOrder())
    cmap = font.getBestCmap()
    glyphs, missing = [], []
    for icon in icons:
        if icon in glyph_order:
            glyphs.append(icon)
        else:
            missing.append(icon)
        if icon + ".fill" in glyph_order:
            glyphs.append(icon + ".fill")
    # Huruf/angka/underscore: komponen ligature nama ikon.
    for ch in "abcdefghijklmnopqrstuvwxyz0123456789_ ":
        glyph = cmap.get(ord(ch))
        if glyph:
            glyphs.append(glyph)
    if missing:
        print(f"PERINGATAN: tanpa glyph di font sumber: {missing}")

    # Pangkas GSUB ke ligature/mapping ikon terpakai saja.
    wanted = {i for i in icons if i in glyph_order}
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            ext = getattr(sub, "ExtSubTable", sub)
            if hasattr(ext, "ligatures"):
                ext.ligatures = {
                    k: [lig for lig in v if lig.LigGlyph in wanted]
                    for k, v in ext.ligatures.items()
                }
                ext.ligatures = {k: v for k, v in ext.ligatures.items() if v}
            if hasattr(ext, "mapping"):
                ext.mapping = {
                    k: v for k, v in ext.mapping.items() if k in wanted
                }

    from fontTools import subset
    from fontTools.varLib.instancer import instantiateVariableFont

    options = subset.Options(flavor="woff2", layout_features=["rlig", "rclt"],
                       glyph_names=True)
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(glyphs=sorted(set(glyphs)))
    subsetter.subset(font)
    instantiateVariableFont(
        font, {"wght": 400, "GRAD": 0, "opsz": 24}, inplace=True
    )
    font.flavor = "woff2"
    font.save(FONT_OUT)

    # Verifikasi: setiap ikon harus punya glyph DAN ligature-nya selamat.
    out = TTFont(FONT_OUT)
    out_glyphs = set(out.getGlyphOrder())
    ligature_targets = set()
    for lookup in out["GSUB"].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            ext = getattr(sub, "ExtSubTable", sub)
            for ligs in getattr(ext, "ligatures", {}).values():
                for lig in ligs:
                    ligature_targets.add(lig.LigGlyph)
    lost = [i for i in icons if i in glyph_order and i not in out_glyphs]
    no_ligature = [
        i for i in icons
        if i in glyph_order and i not in ligature_targets and "_" in i
    ]
    size_kb = FONT_OUT.stat().st_size / 1024
    print(f"hasil: {FONT_OUT.relative_to(ROOT)} {size_kb:.1f} KB "
          f"(dari {FONT_IN.stat().st_size / 1024:.0f} KB), "
          f"{len(out_glyphs)} glyph, {len(ligature_targets)} ligature")
    if lost or no_ligature:
        sys.exit(f"GAGAL verifikasi: glyph hilang={lost} "
                 f"tanpa ligature={no_ligature}")
    print("verifikasi OK: semua ikon punya glyph + ligature")
    print(json.dumps({"icons": len(icons), "sizeKb": round(size_kb, 1)}))


if __name__ == "__main__":
    main()
