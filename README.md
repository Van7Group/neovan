# NeoVan

Open-source desktop chat app inspired by OpenCode.

Add your own OpenCode API key in Settings to choose a model and chat directly with the provider.
API keys, chat history, text drafts and usage statistics are stored in the app's local profile.

## Run

```sh
npm install
npm run dev     # development server
npm run build   # production build into dist/ (then serve dist/ statically)
```

Requires Node.js 18+.

## Desktop app & updates

NeoVan is a desktop app (Tauri). The Vite frontend is only the UI layer
inside it; there is no separate web product.

```sh
npm run tauri dev     # run the desktop app in development (needs Rust + MSVC)
npm run tauri build   # build the installer locally
```

Releases are cut from version tags: pushing a `v*` tag runs
`.github/workflows/release-desktop.yml`, which builds the Windows
installer, signs the update and publishes a GitHub Release (including the updater feed
`latest.json`).

Installed copies check that feed at startup: when a newer signed build
exists they download it, install it and relaunch automatically.

Provider API keys are entered in Settings → Providers and stored only on
that device (never in this repository). The chat then talks to the
provider directly from the app.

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
