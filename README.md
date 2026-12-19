# NeoVan

Open-source UI shell inspired by the OpenCode desktop app.

No real backend yet — sessions, messages, and settings are local demo state.

## Run

```sh
npm install
npm run dev     # development server
npm run build   # production build into dist/ (then serve dist/ statically)
```

Requires Node.js 18+.

## Updates

The app checks public GitHub Releases of this repo at startup (and via
Settings → About → «Проверить обновления»). If a newer version exists it
shows a banner linking to the release page; the web build cannot install
itself. Signed desktop self-update will come with desktop packaging.

Releases are cut from version tags: pushing a `v*` tag runs
`.github/workflows/release.yml`, which builds the web bundle and publishes
a GitHub Release with a zip of `dist/`.

## Themes

All 47 dark themes from upstream OpenCode are included
(`src/themes/themes.css`, generated). Switch them in
Settings → Внешний вид (Appearance). To regenerate from a fresh upstream
checkout:

```sh
python scripts/gen-themes.py <path-to-opencode>/packages/ui/src/theme/themes
```

Upstream: https://github.com/anomalyco/opencode (MIT, Copyright (c) 2025 opencode).

## Structure

```
src/
  main.tsx                  entry
  app/                      App composition + global styles
  components/
    layout/                 Titlebar, Sidebar, SessionHeader
    chat/                   MessageList, Composer
    settings/               SettingsDialog
    ui/                     shared controls (chips, menus, token ring)
  data/mock.ts              demo projects/sessions/messages (generic)
  themes/                   generated theme CSS + metadata
  types.ts
scripts/gen-themes.py       theme generator
public/fonts/               Inter font
```

## License

MIT — see `LICENSE`.
