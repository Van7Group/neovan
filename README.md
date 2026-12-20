# NeoVan

Open-source desktop chat app inspired by OpenCode.

Connect a provider in Settings and choose a chat model.
API keys, chat history, text drafts and usage statistics are stored in the app's local profile.

## Local projects

Choose **Open folder** on Windows to work with a directory. Reopen it after restarting to grant access again.
Plan and Explore can list and read files. Build can also propose UTF-8 edits and PowerShell commands.
Build starts in **Ask first**. **Auto edits** allows file access and edits while asking before commands.
**Full Access** also approves commands automatically. Use it only with trusted projects.
PowerShell runs with your account privileges and can access paths outside the project.
Automatic approvals share tool results with the selected model. Switching sessions or models resets access.
For native ACP tools, connect local OpenCode in **Settings → Providers** and open a trusted folder.
Use **New profile** and **Sign in to OpenCode** for another account. All profiles share the bundled engine.
Profile counters cover the current app run. Account quotas are set by the provider.

## Run

```sh
npm install
npm run dev     # development server
npm run build   # production build into dist/ (then serve dist/ statically)
```

Use Node.js 22.13+ for development and tests.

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

Installed copies check for updates in the background. Select Install and restart to update.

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
  data/mock.ts              chat modes and variants
  themes/                   generated theme CSS + metadata
  types.ts
scripts/gen-themes.py       theme generator
public/fonts/               Inter font
```

## License

MIT — see `LICENSE`.
