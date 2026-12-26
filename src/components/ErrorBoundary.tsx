import { Component, type ReactNode } from "react";
import { APP_VERSION } from "../app/updates";
import { describe, record, report } from "../app/diagnostics";
import { copyText } from "../app/copyText";

// The dictionaries may be what failed, so this screen has its own words.
const words = {
  en: ["Something went wrong", "NeoVan could not draw this window. Your chats are saved.", "Reload", "Copy details", "Copied", "Could not copy"],
  ru: ["Что-то пошло не так", "NeoVan не смог показать окно. Чаты сохранены.", "Перезагрузить", "Скопировать сведения", "Скопировано", "Не удалось скопировать"],
  uk: ["Щось пішло не так", "NeoVan не зміг показати вікно. Чати збережено.", "Перезавантажити", "Скопіювати відомості", "Скопійовано", "Не вдалося скопіювати"],
  ro: ["Ceva nu a mers bine", "NeoVan nu a putut afișa fereastra. Conversațiile sunt salvate.", "Reîncarcă", "Copiază detaliile", "Copiat", "Nu s-a putut copia"],
};

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean; copied?: boolean }> {
  state: { failed: boolean; copied?: boolean } = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { record("window", describe(error)); }
  render() {
    if (!this.state.failed) return this.props.children;
    const lang = document.documentElement.lang as keyof typeof words;
    const [title, text, reload, copy, done, refused] = words[lang] ?? words.en;
    const { copied } = this.state;
    return <main className="crash" role="alert">
      <h1>{title}</h1>
      <p>{text}</p>
      <div>
        <button type="button" className="set-btn primary" autoFocus onClick={() => location.reload()}>{reload}</button>
        <button type="button" className="set-btn" onClick={() => void copyText(report(APP_VERSION)).then(ok => this.setState({ copied: ok }))}>
          {copied === undefined ? copy : copied ? done : refused}</button>
      </div>
    </main>;
  }
}
