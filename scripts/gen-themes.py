#!/usr/bin/env python3
"""Generate NeoVan theme CSS/TS from the upstream MIT OpenCode themes.

Usage:
  python scripts/gen-themes.py [path-to-themes-dir]

Default themes dir: reference clone _ref_opencode/.../themes
or set OPENCODE_THEMES_DIR. Upstream: https://github.com/anomalyco/opencode
(packages/ui/src/theme/themes, MIT License, Copyright (c) 2025 opencode).
"""
import json
import os
import sys


def hex_rgb(h):
    h = h.lstrip("#")
    if len(h) == 8:
        h = h[:6]
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def mix(a, b, t):
    """Mix hex a toward hex b by t (0..1)."""
    ra, ga, ba = hex_rgb(a)
    rb, gb, bb = hex_rgb(b)
    return "#%02x%02x%02x" % tuple(round(x + (y - x) * t) for x, y in zip((ra, ga, ba), (rb, gb, bb)))


def solid(v):
    return v if v and v.startswith("#") else None


def luminance(color):
    rgb = (x / 255 for x in hex_rgb(color))
    linear = (x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in rgb)
    return sum(a * b for a, b in zip(linear, (.2126, .7152, .0722)))


def readable(color, surface, light, ratio=4.5):
    # Adjust only as far as needed for contrast against the least favorable surface.
    background = luminance(surface) + .05
    for step in range(101):
        candidate = mix(color, "#000000" if light else "#ffffff", step / 100) if step else color
        foreground = luminance(candidate) + .05
        if (background / foreground if light else foreground / background) >= ratio:
            return candidate
    raise ValueError(f"Insufficient contrast for {color} on {surface}")


def palette(mode, light):
    pal = mode["palette"]
    ov = {k: solid(v) for k, v in mode.get("overrides", {}).items()}
    neutral, ink, primary = (pal[k] for k in ("neutral", "ink", "primary"))
    text = ov.get("text-strong") or ink
    dim = ov.get("text-base") or mix(ink, neutral, .38)
    faint = ov.get("text-weak") or mix(ink, neutral, .58)
    card = ov.get("surface-raised-base") or mix(neutral, "#ffffff", .18 if light else .05)
    card2 = mix(card, "#ffffff", .03)
    outer = ov.get("surface-base") or mix(neutral, "#000000", .035 if light else .16)
    composer = mix(card, "#ffffff", .38 if light else .05)
    bubble = mix(card, ink, .055) if light else mix(card, "#ffffff", .1)
    selected = mix(card, ink, .10) if light else mix(card, "#ffffff", .12)
    surface = (min if light else max)((outer, card, card2, composer, bubble, selected), key=luminance)
    return {
        "--outer": outer,
        "--card": card,
        "--card2": card2,
        "--composer": composer,
        "--bubble": bubble,
        "--selected": selected,
        "--border": ov.get("border-weak-base") or mix(dim, card, .8 if light else .72),
        "--border2": mix(dim, card, .68 if light else .65),
        "--text": readable(text, surface, light),
        "--dim": readable(dim, surface, light),
        "--faint": readable(faint, surface, light),
        "--primary": readable(primary, surface, light, 3),
    }


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.dirname(here)
    default = os.path.join(root, "_ref_opencode", "packages", "ui", "src", "theme", "themes")
    if not os.path.isdir(default):
        default = os.path.join(os.path.dirname(root), os.path.relpath(default, root))
    themes_dir = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("OPENCODE_THEMES_DIR", default)
    if not os.path.isdir(themes_dir):
        sys.exit(f"themes dir not found: {themes_dir} (pass path or set OPENCODE_THEMES_DIR)")

    white = {
        "--outer": "#f7f8fa", "--card": "#ffffff", "--card2": "#ffffff",
        "--composer": "#ffffff", "--bubble": "#f1f3f5", "--selected": "#e3e7ec",
        "--border": "#e1e4e8", "--border2": "#ccd2d9",
        "--text": "#191d23", "--dim": "#464e58", "--faint": "#59616b", "--primary": "#283544",
    }
    charcoal = {
        "--outer": "#15171a", "--card": "#1c1e21", "--card2": "#202327",
        "--composer": "#26292d", "--bubble": "#303338", "--selected": "#363a40",
        "--border": "#32353a", "--border2": "#474c54",
        "--text": "#f4f5f6", "--dim": "#bdc3ca", "--faint": "#a6aeb7", "--primary": "#d6dee7",
    }
    css_blocks = []
    metas = []

    def add(tid, name, dark, light, dark_meta, light_meta):
        for suffix, colors in [("", dark), ('[data-mode="light"]', light)]:
            rules = "\n".join(f"  {k}: {v};" for k, v in colors.items())
            css_blocks.append(f'[data-theme="{tid}"]{suffix} {{\n{rules}\n}}')

        def swatch(colors):
            return {key: colors[key] for key in ("neutral", "primary", "ink")}

        metas.append({"id": tid, "name": name, **swatch(dark_meta), "light": swatch(light_meta)})

    def neutral_swatch(colors):
        return {"neutral": colors["--card"], "primary": colors["--primary"], "ink": colors["--text"]}

    add("white", "White", charcoal, white, neutral_swatch(charcoal), neutral_swatch(white))
    for fname in sorted(os.listdir(themes_dir)):
        if not fname.endswith(".json"):
            continue
        with open(os.path.join(themes_dir, fname), encoding="utf-8") as f:
            data = json.load(f)
        tid = data.get("id", fname[:-5])
        add(tid, data.get("name", tid), palette(data["dark"], False), palette(data["light"], True),
            data["dark"]["palette"], data["light"]["palette"])

    themes_dir_out = os.path.join(root, "src", "themes")
    os.makedirs(themes_dir_out, exist_ok=True)
    header = "/* Generated by scripts/gen-themes.py from MIT OpenCode themes (anomalyco/opencode). Do not edit by hand. */\n"
    with open(os.path.join(themes_dir_out, "themes.css"), "w", encoding="utf-8") as f:
        f.write(header + "\n".join(css_blocks) + "\n")

    ts_metas = ",\n".join("  " + json.dumps(m, ensure_ascii=False) for m in metas)
    ts = (
        "/* Generated by scripts/gen-themes.py from MIT OpenCode themes (anomalyco/opencode). Do not edit by hand. */\n"
        "export interface ThemeMeta {\n"
        "  id: string;\n"
        "  name: string;\n"
        "  neutral: string;\n"
        "  primary: string;\n"
        "  ink: string;\n"
        "  light: { neutral: string; primary: string; ink: string };\n"
        "}\n\n"
        f"export const THEMES: ThemeMeta[] = [\n{ts_metas},\n];\n\n"
        'export const DEFAULT_THEME_ID = "oc-2";\n'
    )
    with open(os.path.join(themes_dir_out, "themes.ts"), "w", encoding="utf-8") as f:
        f.write(ts)
    print(f"wrote {len(metas)} themes")


if __name__ == "__main__":
    main()
