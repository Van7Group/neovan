import type { Lang } from "../../app/i18n";

// In the order of the icons and colours in controls.tsx.
const names: Record<Lang, [icons: string, colors: string]> = {
  en: ["code,globe,terminal,folder,book,chart,rocket,star,lightning,processor,database,server,cloud,git branch,bug,wrench,palette,camera,music,briefcase,graduation cap,light bulb,target,gem,layers,compass,leaf,hammer,flask,heart",
    "blue,green,orange,terracotta,purple,turquoise,pink,grey,gold"],
  ru: ["код,глобус,терминал,папка,книга,график,ракета,звезда,молния,процессор,база данных,сервер,облако,ветка git,жук,гаечный ключ,палитра,камера,музыка,портфель,шапка выпускника,лампочка,мишень,кристалл,слои,компас,лист,молоток,колба,сердце",
    "синий,зелёный,оранжевый,терракотовый,фиолетовый,бирюзовый,розовый,серый,золотой"],
  uk: ["код,глобус,термінал,папка,книга,графік,ракета,зірка,блискавка,процесор,база даних,сервер,хмара,гілка git,жук,гайковий ключ,палітра,камера,музика,портфель,шапка випускника,лампочка,мішень,кристал,шари,компас,листок,молоток,колба,серце",
    "синій,зелений,помаранчевий,теракотовий,фіолетовий,бірюзовий,рожевий,сірий,золотий"],
  ro: ["cod,glob,terminal,dosar,carte,grafic,rachetă,stea,fulger,procesor,bază de date,server,nor,ramură git,gândac,cheie fixă,paletă,cameră,muzică,servietă,tocă de absolvent,bec,țintă,cristal,straturi,busolă,frunză,ciocan,balon de laborator,inimă",
    "albastru,verde,portocaliu,cărămiziu,violet,turcoaz,roz,gri,auriu"],
};
export const iconNames = (lang: Lang) => names[lang][0].split(",");
export const colorNames = (lang: Lang) => names[lang][1].split(",");
