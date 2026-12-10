import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { RequisitionPricing } from "./RequisitionPricing";
import type { DraftPricingState } from "@shared/draft-pricing";
describe("Requisition pricing sections", () => {
  beforeEach(() => vi.stubGlobal("React", React));
  afterEach(() => vi.unstubAllGlobals());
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
    expect(html).toContain("12.80");
    expect(html).toContain("25.60");
    expect(html).toContain("2026-12-15");
    expect(html).toContain("Brass");
    expect(html).toContain("Urgent");
    expect(html).not.toContain("<input");
  });
});
