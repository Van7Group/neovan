# NeoVan

Открытый UI-клон OpenCode (десктоп): только оболочка — сессии, чат, настройки, темы. Функционал не подключён, данные моковые и нейтральные (без персонализации).

- Стек: Vite + React + TS, lucide-react. Запуск: `npm.cmd run dev`, сборка `npm.cmd run build` (+ статик-сервер на dist).
- Структура: `src/app` (композиция, стили), `src/components/{layout,chat,settings,ui}`, `src/data/mock.ts`, `src/themes` (47 тем из MIT OpenCode, генератор `scripts/gen-themes.py`), `src/types.ts`.
- Эталон вида: установленный OpenCode и его MIT-исходники anomalyco/opencode; локальный справочный клон `_ref_opencode` в .gitignore, в репозиторий не входит.
- Запрет: в публичном репозитории не писать про API-ключи, их ротацию и обход лимитов/квот, и не коммитить ничего, кроме оболочки. Такие материалы живут только локально вне git (папка `_local-gateway/`, в .gitignore).
- Репозиторий: https://github.com/Van7Group/neovan (public, main). На этом ПК `gh` залогинен как FindLyTen (ключ в keyring): перед командами `gh` ставить `$env:GH_CONFIG_DIR="$env:APPDATA\GitHub CLI"`. Remote origin привязан к имени FindLyTen — иначе push уходит под чужим сохранённым доступом и ловит 403.
- Память: `STATE.md`, журнал `logs/session-journal.md`.
