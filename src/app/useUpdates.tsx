import { useLayoutEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { useLang, type Lang } from "./i18n";
import { isTauri, RELEASE_URL, watchUpdates, type UpdateNotice } from "./updates";

const strings = {
  uk: {
    ready: "Оновлення завантажено.",
    install: "Встановити й перезапустити", wait: "Дочекайтеся відповіді.",
    downloading: "Завантаження NeoVan", installing: "Встановлення та перезапуск…",
    failed: "Помилка оновлення. Спробуйте ще раз.", restart: "Оновлення встановлено. Перезапустіть NeoVan.", relaunch: "Перезапустити NeoVan",
  },
  ro: {
    ready: "Actualizare descărcată.",
    install: "Instalează și repornește", wait: "Așteaptă finalul răspunsului.",
    downloading: "Se descarcă NeoVan", installing: "Instalare și repornire…",
    failed: "Actualizare eșuată. Încearcă din nou.", restart: "Actualizare instalată. Repornește NeoVan.", relaunch: "Repornește NeoVan",
  },
  en: {
    ready: "Update downloaded. Ready to install.",
    install: "Install and restart",
    wait: "Wait for the response to finish.",
    downloading: "Downloading NeoVan",
    installing: "Installing NeoVan and restarting…",
    failed: "Update failed. Try again.",
    restart: "Update installed. Restart NeoVan to finish.",
    relaunch: "Restart NeoVan",
  },
  ru: {
    ready: "Обновление загружено и готово к установке.",
    install: "Установить и перезапустить",
    wait: "Дождитесь конца ответа.",
    downloading: "Загрузка NeoVan",
    installing: "Устанавливаем NeoVan и перезапускаем…",
    failed: "Не удалось обновить приложение. Попробуйте ещё раз.",
    restart: "Обновление установлено. Перезапустите NeoVan.",
    relaunch: "Перезапустить NeoVan",
  },
};

export function useUpdates(lang: Lang, working: boolean) {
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

  const banner = (
    <UpdateBanner notice={notice} lang={lang} working={working}
      onInstall={() => watcher.current?.install()} onDismiss={() => watcher.current?.dismiss()} />
  );
  return { banner, checkForUpdates, installing };
}

export function UpdateBanner({ notice, lang, working, onInstall, onDismiss }: {
  notice: UpdateNotice; lang: Lang; working: boolean; onInstall: () => void; onDismiss: () => void;
}) {
  const { t } = useLang();
  const s = strings[lang];
  const { version, phase, percent } = notice;
  const mb = (n: number) => (n / 1_000_000).toLocaleString(lang, { maximumFractionDigits: 1 });
  const size = notice.bytes ? ", " + mb(notice.bytes) + (notice.total ? " / " + mb(notice.total) : "")
    + (lang === "ru" || lang === "uk" ? " МБ" : " MB") : "";
  const desktop = isTauri();
  const offer = phase === "ready" || phase === "available" || phase === "failed";
  const restart = phase === "restart";
  const message = {
    available: t("updateAvailable", { version }) + (desktop ? "." : ""),
    ready: s.ready,
    checking: t("checking"),
    downloading: `${s.downloading} ${version}…`,
    preparing: ({ru:"Подготовка пакета…", en:"Preparing update…", uk:"Підготовка оновлення…", ro:"Se pregătește actualizarea…"})[lang],
    installing: s.installing,
    failed: s.failed,
    restart: s.restart,
  }[phase];

  return (
    <div className="update-banner release-notice">
      <Download size={17} />
      {phase === "downloading" && percent != null && <progress value={percent} max={100} />}
      <span><span role="status">{message} {desktop && working && (offer || restart) && s.wait}</span>
        {/* Not read out: it changes many times a second. */}
        {phase === "downloading" && <span aria-hidden="true">{percent == null ? "" : `${percent}%`}{size}</span>}</span>
      {(offer || restart) && (desktop ? (
        <button type="button" className="set-btn primary" disabled={working}
          onClick={onInstall}>
          {restart ? s.relaunch : s.install}
        </button>
      ) : (
        <a href={RELEASE_URL} target="_blank" rel="noreferrer">{t("openRelease")}</a>
      ))}
      {(offer || restart) && (
        <button type="button" aria-label={t("close")} onClick={onDismiss}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
