import { useLayoutEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { useLang, type Lang } from "./i18n";
import { isTauri, RELEASE_URL, watchUpdates, type UpdateNotice } from "./updates";

const strings = {
  uk: {
    ready: "Оновлення завантажено.", warning: "Після перезапуску знову додайте ненадіслані файли.",
    install: "Встановити й перезапустити", wait: "Дочекайтеся відповіді.",
    downloading: "Завантаження NeoVan", installing: "Встановлення та перезапуск…",
    failed: "Помилка оновлення. Спробуйте ще раз.", restart: "Перезапустіть NeoVan.",
  },
  ro: {
    ready: "Actualizare descărcată.", warning: "Reatașează fișierele netrimise după repornire.",
    install: "Instalează și repornește", wait: "Așteaptă finalul răspunsului.",
    downloading: "Se descarcă NeoVan", installing: "Instalare și repornire…",
    failed: "Actualizare eșuată. Încearcă din nou.", restart: "Repornește NeoVan.",
  },
  en: {
    ready: "Update downloaded. Ready to install.",
    warning: "You’ll need to reattach unsent files after restart.",
    install: "Install and restart",
    wait: "Wait for the response to finish.",
    downloading: "Downloading NeoVan",
    installing: "Installing NeoVan and restarting…",
    failed: "Update failed. Try again.",
    restart: "Update installed. Restart NeoVan to finish.",
  },
  ru: {
    ready: "Обновление загружено и готово к установке.",
    warning: "После перезапуска неотправленные файлы нужно будет прикрепить заново.",
    install: "Установить и перезапустить",
    wait: "Дождитесь конца ответа.",
    downloading: "Загрузка NeoVan",
    installing: "Устанавливаем NeoVan и перезапускаем…",
    failed: "Не удалось обновить приложение. Попробуйте ещё раз.",
    restart: "Обновление установлено. Перезапустите NeoVan.",
  },
};

export function useUpdates(lang: Lang, working: boolean) {
  const { t } = useLang();
  const [notice, setNotice] = useState<UpdateNotice | null>(null);
  const busy = useRef(working);
  const watcher = useRef<ReturnType<typeof watchUpdates> | null>(null);

  useLayoutEffect(() => {
    const task = watchUpdates(setNotice, () => busy.current);
    watcher.current = task;
    return () => {
      task.stop();
      watcher.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    busy.current = working;
    if (working) watcher.current?.markActivity();
  }, [working]);

  const checkForUpdates = () => watcher.current!.checkForUpdates();
  const installing = notice?.phase === "installing";
  if (!notice) return { banner: null, checkForUpdates, installing };

  const s = strings[lang];
  const { version, phase, percent } = notice;
  const mb = (n: number) => (n / 1_000_000).toLocaleString(lang, { maximumFractionDigits: 1 });
  const size = notice.bytes ? ", " + mb(notice.bytes) + (notice.total ? " / " + mb(notice.total) : "")
    + (lang === "ru" || lang === "uk" ? " МБ" : " MB") : "";
  const desktop = isTauri();
  const offer = phase === "ready" || phase === "available" || phase === "failed";
  const message = {
    available: t("updateAvailable", { version }) + (desktop ? "." : ""),
    ready: s.ready,
    checking: t("checking"),
    downloading: `${s.downloading} ${version}…${percent == null ? "" : ` ${percent}%`}` + size,
    preparing: ({ru:"Подготовка пакета…", en:"Preparing update…", uk:"Підготовка оновлення…", ro:"Se pregătește actualizarea…"})[lang],
    installing: s.installing,
    failed: s.failed,
    restart: s.restart,
  }[phase];

  const banner = (
    <div className="update-banner release-notice" role="status">
      <Download size={17} />
      {phase === "downloading" && percent != null && <progress value={percent} max={100} />}
      <span>{message} {desktop && offer && (working ? s.wait : s.warning)}</span>
      {offer && (desktop ? (
        <button type="button" className="set-btn primary" disabled={working}
          onClick={() => watcher.current?.install()}>
          {s.install}
        </button>
      ) : (
        <a href={RELEASE_URL} target="_blank" rel="noreferrer">{t("openRelease")}</a>
      ))}
      {(offer || phase === "restart") && (
        <button type="button" aria-label={t("close")} onClick={() => watcher.current?.dismiss()}>
          <X size={14} />
        </button>
      )}
    </div>
  );
  return { banner, checkForUpdates, installing };
}
