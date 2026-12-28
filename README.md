# NeoVan

A free, open-source desktop app for working with AI agents on your own files.
Made by [Van7 Group](https://van7-moldova.com/projects.html). Windows, early version.

**[Download for Windows](https://github.com/Van7Group/neovan/releases/latest)**

![A project in NeoVan: agents, their results and changed files](docs/screenshot.png)

## What it does

- **Works in your folder.** Open a project and ask in plain language. Agents read files, propose edits and run checks.
- **Several agents at once.** Orchestrator splits a task between up to six agents, then a lead agent checks the result. If a model reaches its limit, agents move to another free model, and an unfinished run can be continued.
- **Shows every change.** See added and removed lines in the chat and next to the file list.
- **You set the limits.** Ask before edits and commands, allow edits only, or give full access for one chat.
- **Free models and your own keys.** Nine providers with free access are listed with their limits, and 315 can be connected with a key.
- **Tasks on a schedule.** A task can start by itself every day, every week or once, while NeoVan is running.
- **Projects on your server.** Open a folder over SSH. A long task can go on there with your computer switched off.
- **Skills and MCP servers.** Add ready instructions and extra tools for agents in Settings.
- **Readable answers.** Tables, code blocks and diagrams.
- **Your data stays with you.** Chats, settings and keys are stored on your computer. Text and file contents that a model needs are sent to the provider you chose.

The interface is available in English, Russian, Ukrainian and Romanian.

## Get started

1. Download the installer from the [latest release](https://github.com/Van7Group/neovan/releases/latest) and run it.
   The app is not signed with a paid certificate yet, so Windows may show a warning. Choose **More info**, then **Run anyway**.
2. Open **Settings, Providers**. Connect OpenCode, sign in to Codex with ChatGPT, paste a key of a listed provider, or add your own server by its address.
3. Choose **Open folder** and write what you need.

The close button hides NeoVan next to the clock, so scheduled tasks keep running. To quit, use the menu of the icon there.
Starting together with Windows is off until you turn it on in Settings, General.

Installed copies find updates themselves and install them when you agree.

## About free models

NeoVan is free. Models belong to their providers, who decide which of them are free, set the limits
and may use requests to free models for training. Check the provider's terms before sending private files.
A list of free models with sources is kept by [Van7Labs](https://van7-moldova.com/labs/access/).

Prices of models come from the public models.dev catalog. Models without the **Free** or **Free limit** mark may cost money at the provider. NeoVan never picks them by itself.
In the installed app, keys are kept in Windows Credential Manager. If you run the interface in a browser
instead, keys stay in the data of that browser, which is less protected. Agents run through the bundled OpenCode engine
or through Codex, if you sign in to it. Codex is installed separately and does not need OpenCode.

## Stay safe

Commands run with your Windows account and can reach files outside the project. Use **Full Access** only
in projects you trust, and keep them in Git or make a copy first. Files that usually hold secrets,
such as `.env`, are asked about unless Full Access is on. Codex follows its own rules: it can read any file of the project,
these included, without asking. Programs an agent leaves running, such as a dev server,
are closed when its engine stops.

## Development

Built with Tauri, React and TypeScript. Node.js 22.13 or newer is required. The desktop build also needs Rust and MSVC.

```sh
npm install
npm test
npm run dev                       # interface only
node scripts/prepare-opencode.mjs # fetch the bundled engine
npm run tauri dev                 # desktop app
```

A pushed `v*` tag builds the Windows installer, signs the update and publishes a release. The tag must match the version in `package.json`.
Keep `src-tauri/Cargo.lock` in the repository: the release is built from it.

## Themes

The palettes from upstream OpenCode are included
(`src/themes/themes.css`, generated). Switch them in
Settings, Appearance. To regenerate from a fresh upstream
checkout:

```sh
python scripts/gen-themes.py <path-to-opencode>/packages/ui/src/theme/themes
```

Upstream: https://github.com/anomalyco/opencode (MIT, Copyright (c) 2025 opencode).

## License

MIT, see `LICENSE`. NeoVan is an independent project inspired by [OpenCode](https://github.com/anomalyco/opencode)
and is not affiliated with it.
