import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { RequisitionPricing } from "./RequisitionPricing";
import { pricingDuration } from "./pricing-duration";
import type { DraftPricingState } from "@shared/draft-pricing";
describe("Requisition pricing sections", () => {
  beforeEach(() => vi.stubGlobal("React", React));
  afterEach(() => vi.unstubAllGlobals());
  it("counts only confirmed CMMS time, stopping at pricing even for a zero price", () => {
    const start = "2026-12-12T07:00:00Z";
    const now = Date.parse(start);
    const line = { unitCost: null, priceSource: null, cmmsReceivedAt: start };
    expect(pricingDuration(line, now + 25 * 60_000, "ar").label).toBe(
      "تحت التسعير منذ 25 دقيقة"
    );
    expect(pricingDuration(line, now + 135 * 60_000, "ar").label).toBe(
      "تحت التسعير منذ ساعتين و15 دقيقة"
    );
    const priced = {
      ...line,
      unitCost: 0,
      priceSource: "cmms_quote" as const,
      pricedAt: "2026-12-12T07:12:00Z",
    };
    for (const tick of [now + 735_000, now + 86_400_000]) {
      expect(pricingDuration(priced, tick, "ar").label).toBe(
        "تم التسعير خلال 12 دقيقة"
      );
    }
    expect(
      pricingDuration({ ...line, cmmsReceivedAt: undefined }, now, "ar").label
    ).toBe("بانتظار تأكيد الوصول");
    expect(
      pricingDuration({ ...line, cmmsReceivedAt: null }, now, "ar").label
    ).toBe("تحت التسعير");
    expect(
      pricingDuration({ ...priced, cmmsReceivedAt: null }, now, "ar").label
    ).toBe("تم التسعير");
    expect(
      pricingDuration({ ...priced, priceSource: "last_supply" }, now, "ar")
        .label
    ).toBe("آخر سعر توريد");
    expect(pricingDuration(line, now + 5000, "en").label).toBe(
      "Awaiting pricing for 5 seconds"
    );
  });
  it("shows both groups under the same MR number, with quantities, units and read-only prices", () => {
    const unit = {
      code: "PCS",
      nameAr: "قطعة",
      nameEn: "Piece",
      nameUr: "عدد",
    };
    const items = [
      {
        sequence: 1,
        itemName: "Valve",
        quantity: "2",
        unit,
        specifications: "Brass",
        notes: "",
        needDate: "2026-12-15",
      },
      {
        sequence: 2,
        itemName: "Pump",
        quantity: "1",
        unit,
        specifications: "",
        notes: "Urgent",
        needDate: "2026-12-15",
      },
    ];
    const state: DraftPricingState = {
      projectName: "P",
      taskName: null,
      items: items.map((item, i) => ({
        ...item,
        key: String(i).repeat(64),
        catalogItemId: String(i),
        catalogCode: "C",
        unitCost: i === 0 ? 12.8 : null,
        priceSource: i === 0 ? "last_supply" : null,
      })),
    };
    const html = renderToStaticMarkup(
      React.createElement(RequisitionPricing, {
        number: "MR-27",
        state,
        items,
        locale: "en",
      })
    );
    expect(html.match(/MR-27/g)).toHaveLength(2);
    expect(html).toContain("Priced items");
    expect(html).toContain("Awaiting pricing");
    expect(html).toContain("Pricing time");
    expect(html).toContain("Last supply price");
    expect(html).toContain("Awaiting receipt");
    expect(html).toContain("12.80");
    expect(html).toContain("25.60");
    expect(html).toContain("2026-12-15");
    expect(html).toContain("Brass");
    expect(html).toContain("Urgent");
    expect(html).not.toContain("<input");
    for (const [group, visible, hidden] of [
      ["priced", "Valve", "Pump"],
      ["pending", "Pump", "Valve"],
    ] as const) {
      const filtered = renderToStaticMarkup(
        React.createElement(RequisitionPricing, {
          number: "MR-27",
          state,
          items,
          locale: "en",
          group,
        })
      );
      expect(filtered).toContain(visible);
      expect(filtered).not.toContain(hidden);
      expect(filtered.match(/MR-27/g)).toHaveLength(1);
    }
    state.items[1].cmmsReceivedAt = "2026-12-12T07:00:00Z";
    state.items[1].pricedAt = "2026-12-12T07:12:00Z";
    state.items[1].priceSource = "cmms_quote";
    state.items[1].unitCost = 0;
    const finished = renderToStaticMarkup(
      React.createElement(RequisitionPricing, {
        state,
        number: "MR-27",
        items,
        locale: "ar",
        group: "priced",
      })
    );
    expect(finished).toContain("مدة التسعير");
    expect(finished).toContain("تم التسعير خلال 12 دقيقة");
    expect(finished).toContain("آخر سعر توريد");
    expect(finished).not.toContain("تحت التسعير");
  });
});
