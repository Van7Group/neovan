import { freeModel } from "./providerList";
import { FREE_PROVIDERS } from "../data/freeProviders";

// Dollars for a million tokens, in and out, by the id of the model.
export type Prices = Record<string, [number, number]>;
// free: costs nothing. quota: free within the limits of the key. zero: only the catalog says so.
// plan: part of a subscription. unknown: nobody stated a price.
export type Price = { kind: "free" | "quota" | "zero" | "plan" | "paid" | "unknown"; rates?: [number, number] };

const QUOTA = new Set(["google", ...FREE_PROVIDERS.filter(p => p.kind === "plan").map(p => p.id)]);
const PLAN = /-(coding|token|code)-plan(-|$)/;
// These pick a model on their own, so a price of zero means "it depends".
const ROUTER = /(^|[/-])(auto|custom)(-model)?$/;

export function priceOf(id: string, prices: Prices): Price {
  const at = id.indexOf("/"), provider = id.slice(0, at), name = id.slice(at + 1);
  const rates = prices[id];
  const zero = !!rates && !rates[0] && !rates[1];
  const known = freeModel(id);
  if (QUOTA.has(provider) && known) return zero && provider === "google" ? { kind: "free" } : { kind: "quota", rates: zero ? undefined : rates };
  if (rates && !zero) return { kind: "paid", rates };
  if (known || (zero && /[:/-]free$/.test(name))) return { kind: "free" };
  if (PLAN.test(provider)) return { kind: "plan" };
  // A provider with zeros everywhere simply did not state its prices.
  const honest = zero && !ROUTER.test(name) && Object.entries(prices).some(([other, [a, b]]) => other.startsWith(provider + "/") && a + b > 0);
  return { kind: honest ? "zero" : "unknown" };
}

// True lets NeoVan pick the model itself. Undefined keeps it among the free ones for the user only.
export const freeOf = ({ kind }: Price) => kind === "free" || kind === "quota" ? true : kind === "zero" ? undefined : false;

export function priced<M extends { id: string }>(models: M[], prices: Prices) {
  return models.map(m => { const price = priceOf(m.id, prices); return { ...m, price, free: freeOf(price) }; });
}

export function dollars(value: number) {
  const text = value >= 100 ? value.toFixed(0) : value >= 0.1 ? value.toFixed(2) : value.toPrecision(2);
  return "$" + (text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text);
}

const LABELS = { free: "freeTag", quota: "quotaTag", zero: "zeroTag", plan: "planTag", paid: "priceTag", unknown: "unknownTag" } as const;
type Say = (key: (typeof LABELS)[keyof typeof LABELS] | "priceHint", values?: Record<string, string>) => string;

export function priceLabel(price: Price, t: Say) {
  const [input, output] = price.rates ?? [0, 0];
  return t(LABELS[price.kind], { input: dollars(input), output: dollars(output) });
}
export function priceHint(price: Price | undefined, t: Say) {
  return price?.rates ? t("priceHint", { input: dollars(price.rates[0]), output: dollars(price.rates[1]) }) : "";
}
