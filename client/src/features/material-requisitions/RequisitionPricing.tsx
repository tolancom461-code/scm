import type { Locale } from "@/lib/i18n";
import type { DraftPricingState } from "@shared/draft-pricing";
import { ItemImage } from "./CatalogItemImage";
type Item = {
  sequence: number;
  itemName: string;
  quantity: string;
  unit: { nameAr: string; nameEn: string; nameUr: string };
  specifications: string;
  notes: string;
  needDate: string;
  catalogCode?: string;
  imageUrl?: string | null;
  cmmsCategoryName?: string | null;
  cmmsReviewRoleName?: string | null;
};
export function RequisitionPricing({
  number,
  state,
  items,
  locale,
  error,
  project,
}: {
  number: string;
  state: DraftPricingState;
  items: Item[];
  locale: Locale;
  error?: string | null;
  project?: {
    cmmsSiteName?: string | null;
    cmmsSectionName?: string | null;
    cmmsAssetName?: string | null;
  };
}) {
  const t = (ar: string, en: string, ur: string) =>
    locale === "ar" ? ar : locale === "en" ? en : ur;
  const money = (value: number) =>
    value.toLocaleString(
      locale === "ar" ? "ar-SA" : locale === "ur" ? "ur-PK" : "en-US",
      { minimumFractionDigits: 2, maximumFractionDigits: 4 }
    );
  const prices = new Map(state.items.map(item => [item.sequence, item]));
  return (
    <section className="mr-pricing">
      <p className="mr-help">
        {t(
          "أسعار تقديرية للوحدة بالريال قبل الضريبة. يبقى الاعتماد يدويًا بعد اكتمال التسعير.",
          "Estimated unit prices in SAR before tax. Approval remains manual after pricing is complete.",
          "ٹیکس سے پہلے ریال میں تخمینی قیمتیں؛ مکمل قیمت کے بعد دستی منظوری۔"
        )}
      </p>
      {error && <p role="alert">{error}</p>}
      {[true, false].map(priced => {
        const group = items.filter(
          item => (prices.get(item.sequence)?.unitCost != null) === priced
        );
        return (
          <section
            key={String(priced)}
            className={`mr-pricing-group ${priced ? "priced" : "pending"}`}
          >
            <h3>
              {t(
                priced ? "الأصناف المسعّرة" : "أصناف بانتظار التسعير",
                priced ? "Priced items" : "Awaiting pricing",
                priced ? "قیمت والے آئٹمز" : "قیمت کے منتظر آئٹمز"
              )}{" "}
              ({group.length}) — <bdi>{number}</bdi>
            </h3>
            {!group.length ? (
              <p>—</p>
            ) : (
              <div className="mr-view-table">
                <table>
                  <thead>
                    <tr>
                      {[
                        t("م", "#", "#"),
                        t("الصنف", "Item", "آئٹم"),
                        t("الكمية", "Quantity", "مقدار"),
                        t("الوحدة", "Unit", "یونٹ"),
                        t(
                          "التكلفة التقديرية",
                          "Estimated unit cost",
                          "تخمینی لاگت"
                        ),
                        t("إجمالي التكلفة", "Total", "کل"),
                        t("المواصفات", "Specifications", "تفصیلات"),
                        t("ملاحظات", "Notes", "نوٹس"),
                        t("تاريخ الاحتياج", "Need date", "ضرورت کی تاریخ"),
                      ].map(label => (
                        <th key={label}>{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {group.map(item => {
                      const price = prices.get(item.sequence);
                      return (
                        <tr key={item.sequence}>
                          <td>{item.sequence}</td>
                          <td>
                            {item.itemName}
                            <details className="mr-pricing-item-details">
                              <summary>
                                {t(
                                  "تفاصيل الصنف",
                                  "Item details",
                                  "آئٹم کی تفصیلات"
                                )}
                              </summary>
                              <ItemImage
                                url={item.imageUrl}
                                name={item.itemName}
                                locale={locale}
                              />
                              <p>
                                <bdi>{item.catalogCode}</bdi>
                              </p>
                              {project && (
                                <>
                                  <p>
                                    {t("الموقع", "Site", "مقام")}:{" "}
                                    {project.cmmsSiteName ?? "—"}
                                  </p>
                                  <p>
                                    {t("القسم", "Section", "شعبہ")}:{" "}
                                    {project.cmmsSectionName ?? "—"}
                                  </p>
                                  <p>
                                    {t("الأصل", "Asset", "اثاثہ")}:{" "}
                                    {project.cmmsAssetName ?? "—"}
                                  </p>
                                </>
                              )}
                              <p>
                                {t("التصنيف", "Category", "زمرہ")}:{" "}
                                {item.cmmsCategoryName ?? "—"}
                              </p>
                              <p>
                                {t(
                                  "جهة المراجعة",
                                  "Review department",
                                  "جائزہ شعبہ"
                                )}
                                : {item.cmmsReviewRoleName ?? "—"}
                              </p>
                            </details>
                            {price?.priceSource === "cmms_quote" && (
                              <small className="mr-price-source">
                                {t(
                                  "تسعير CMMS",
                                  "CMMS estimate",
                                  "CMMS تخمینہ"
                                )}
                              </small>
                            )}
                          </td>
                          <td>
                            <bdi>{item.quantity}</bdi>
                          </td>
                          <td>
                            {locale === "ar"
                              ? item.unit.nameAr
                              : locale === "en"
                                ? item.unit.nameEn
                                : item.unit.nameUr}
                          </td>
                          <td>
                            {price?.unitCost == null
                              ? ""
                              : money(price.unitCost)}
                          </td>
                          <td>
                            {price?.unitCost == null
                              ? ""
                              : money(Number(item.quantity) * price.unitCost)}
                          </td>
                          <td>{item.specifications}</td>
                          <td>{item.notes}</td>
                          <td>
                            <bdi>{item.needDate}</bdi>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  {priced && (
                    <tfoot>
                      <tr>
                        <th colSpan={5}>
                          {t(
                            "الإجمالي التقديري للأصناف المسعّرة",
                            "Estimated total of priced items",
                            "قیمت والے آئٹمز کا کل تخمینہ"
                          )}
                        </th>
                        <td>
                          {money(
                            group.reduce(
                              (sum, item) =>
                                sum +
                                Number(item.quantity) *
                                  (prices.get(item.sequence)?.unitCost ?? 0),
                              0
                            )
                          )}
                        </td>
                        <td colSpan={3} />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
          </section>
        );
      })}
    </section>
  );
}
