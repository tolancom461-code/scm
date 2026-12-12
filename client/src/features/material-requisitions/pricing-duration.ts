import type { Locale } from "@/lib/i18n";
import type { PricedLine } from "@shared/draft-pricing";

const units = ["day", "hour", "minute", "second"] as const;
const formatters = new Map<string, Intl.NumberFormat>();

function elapsedLabel(ms: number, locale: Locale) {
  const seconds = Math.floor(ms / 1000);
  if (!seconds)
    return {
      ar: "أقل من ثانية",
      en: "less than a second",
      ur: "ایک سیکنڈ سے کم",
    }[locale];
  const values = [
    Math.floor(seconds / 86400),
    Math.floor(seconds / 3600) % 24,
    Math.floor(seconds / 60) % 60,
    seconds < 60 ? seconds : 0,
  ];
  const parts: string[] = [];
  for (const [i, value] of values.entries()) {
    if (!value) continue;
    const key = locale + units[i];
    let format = formatters.get(key);
    if (!format) {
      format = new Intl.NumberFormat(locale, {
        style: "unit",
        unit: units[i],
        unitDisplay: "long",
        numberingSystem: "latn",
      });
      formatters.set(key, format);
    }
    const part = format.format(value);
    // After منذ / خلال the Arabic dual takes the oblique form.
    parts.push(
      locale === "ar" && value === 2 ? part.replace(/ان$/, "ين") : part
    );
    if (parts.length === 2) break;
  }
  return parts.join({ ar: " و", en: " ", ur: " اور " }[locale]);
}

export function pricingDuration(
  item: Pick<
    PricedLine,
    "unitCost" | "priceSource" | "cmmsReceivedAt" | "pricedAt"
  >,
  now: number,
  locale: Locale
) {
  const t = (ar: string, en: string, ur: string) => ({ ar, en, ur })[locale];
  if (item.priceSource === "last_supply")
    return {
      kind: "neutral",
      label: t("آخر سعر توريد", "Last supply price", "آخری سپلائی کی قیمت"),
    };
  const pending = item.unitCost === null;
  if (pending && item.cmmsReceivedAt === undefined)
    return {
      kind: "neutral",
      label: t(
        "بانتظار تأكيد الوصول",
        "Awaiting receipt",
        "وصولی کی تصدیق کا انتظار"
      ),
    };
  const start = Date.parse(item.cmmsReceivedAt ?? "");
  const end = pending ? now : Date.parse(item.pricedAt ?? "");
  const duration =
    Number.isFinite(end - start) && end >= start
      ? elapsedLabel(end - start, locale)
      : null;
  if (pending)
    return {
      kind: "waiting",
      label: duration
        ? t(
            `تحت التسعير منذ ${duration}`,
            `Awaiting pricing for ${duration}`,
            `${duration} سے قیمت کا انتظار`
          )
        : t("تحت التسعير", "Awaiting pricing", "قیمت کا انتظار"),
    };
  return {
    kind: "done",
    label: duration
      ? t(
          `تم التسعير خلال ${duration}`,
          `Priced in ${duration}`,
          `${duration} میں قیمت مقرر ہوئی`
        )
      : t("تم التسعير", "Priced", "قیمت مقرر ہو گئی"),
  };
}
