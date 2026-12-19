# NeoVan — состояние

Цель: открытый визуальный клон OpenCode (интерфейс, сессии, настройки, темы) — чистая оболочка без функционала и без секретов. Публичный репозиторий содержит только оболочку.

## Сделано
- Структура вместо плоского кода: `src/app`, `src/components/{layout,chat,settings,ui}`, `src/data/mock.ts`, `src/themes`, `src/types.ts`.
- Темы: все 47 тёмных тем OpenCode (MIT) сгенерированы в `src/themes/themes.css` (+ метаданные в `themes.ts`, генератор `scripts/gen-themes.py`); выбор в Настройки → Внешний вид, запоминается в localStorage. Тема меняет все поверхности (CSS-переменные).
- Деперсонализация: убраны VPS1/VPS2, VAN7, legal-pilot*, pc_and_vps_manager, ClaudePilot, личные скриншоты и пути. Демо-проекты нейтральные: my-app, website, scripts.
- Настройки: раздел «Экспериментальное» удалён полностью.
- Опенсорс-обвязка: LICENSE (MIT), README, .gitignore (node_modules, dist, _ref_opencode, shot-*.png).
- Продукт — десктоп (Tauri, `src-tauri/`): веб-сборка только как фронтенд внутри приложения и для dev. Версия 0.3.0 в `src/app/updates.ts`, `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` (синхронно). Ключи провайдера добавляются в Настройки → Провайдеры, лежат только на устройстве (localStorage профиля приложения), чат ходит к провайдеру через Tauri HTTP.
- Автообновления: подписанный фид GitHub Releases (`latest.json`), при старте приложение само качает, устанавливает и перезапускается. Релиз по тегу `v*` собирает `.github/workflows/release-desktop.yml` (Windows, NSIS, подпись из секрета CI; приватный ключ локально в `~/.tauri/neovan.key` — беречь, в репозитории его нет).

## Репозиторий
- https://github.com/Van7Group/neovan (public, ветка main) — создан через gh от FindLyTen, организация Van7Group. Пуш обычным `git push` работает только с remote `https://FindLyTen@github.com/...`.

## Осталось / не делать
- Никакого бэкенда и вызовов моделей — только UI.
- Потом: упаковка (Tauri/Electron) и подключение ядра.
- `_ref_opencode` — локальный справочный клон upstream, в репозиторий не собирать (не переехал из папки — занят процессом, исключён через .gitignore).
