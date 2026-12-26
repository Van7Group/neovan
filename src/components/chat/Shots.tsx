import { useCallback, useEffect, useState } from "react";
import { useLang } from "../../app/i18n";
import { loadShot } from "../../app/shotStore";
import { Lightbox } from "./Lightbox";

// Pages the agent looked at. A picture that is no longer kept is left out.
export function Shots({ ids }: { ids: string[] }) {
  const { t } = useLang();
  const [shots, setShots] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string>();
  const key = ids.join("\n");
  useEffect(() => {
    let active = true;
    for (const id of key.split("\n")) void loadShot(id).then(src => { if (active && src) setShots(old => ({ ...old, [id]: src })); });
    return () => { active = false; };
  }, [key]);
  const close = useCallback(() => setOpen(undefined), []);
  const ready = ids.filter(id => shots[id]);
  if (!ready.length) return null;
  return <><div className="shots">
    {ready.map(id => <button key={id} type="button" title={t("shotOpen")} aria-label={t("shotOpen")} onClick={() => setOpen(id)}><img src={shots[id]} alt="" /></button>)}
  </div>
  {open && <Lightbox src={shots[open]} alt={t("pictureOf", { n: ready.indexOf(open) + 1 })} onClose={close} closeLabel={t("close")} />}
  </>;
}
