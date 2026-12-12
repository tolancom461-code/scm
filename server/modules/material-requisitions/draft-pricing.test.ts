import { afterEach, describe, expect, it, vi } from "vitest";
import {
  prepareDraftPricing,
  priceLineKey,
  assertDraftPriced,
} from "./draft-pricing";
import { fetchCatalogItems } from "./catalog-provider";
import {
  pricingComplete,
  type PricingLine,
} from "../../../shared/draft-pricing";
import {
  mergeDraftQuotes,
  sendDraftPricing,
} from "../cmms-integration/draft-pricing-delivery";
vi.mock("./catalog-provider", () => ({ fetchCatalogItems: vi.fn() }));
vi.mock("../../core/database", () => ({ database: vi.fn() }));
const unit = { code: "PCS", nameAr: "قطعة", nameEn: "Piece", nameUr: "عدد" };
const lines = Array.from({ length: 15 }, (_, i) => ({
  sequence: i + 1,
  catalogItemId: String(i + 1),
  catalogCode: "C-" + (i + 1),
  itemName: "صنف " + (i + 1),
  quantity: "2",
  unit,
  specifications: "",
  notes: "",
}));
function catalog(priced = 6) {
  return lines.map((line, index) => ({
    id: line.catalogItemId,
    code: line.catalogCode,
    name: line.itemName,
    unit,
    specifications: "",
    imageUrl: null,
    lastSupply:
      index < priced
        ? {
            unitCost: 12.8,
            unit: "Piece",
            purchaseUnitCost: 320,
            purchaseUnit: "Carton",
            receiptNumber: "RCV-1",
          }
        : null,
  }));
}
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
describe("Draft requisition pricing", () => {
  it("retains the receipt on re-save and approval but starts fresh for a changed item", async () => {
    vi.mocked(fetchCatalogItems).mockResolvedValue(catalog(0));
    const first = await prepareDraftPricing([lines[0]], "P", null);
    const key = first.items[0].key;
    const receivedAt = "2026-12-12T08:00:00Z";
    const pending = mergeDraftQuotes(first, {
      revision: 1,
      arrivals: [{ key, receivedAt }],
      items: [],
    });
    const saved = await prepareDraftPricing([lines[0]], "P", "Task", pending);
    expect(saved.items[0].cmmsReceivedAt).toBe(receivedAt);
    const pricedAt = "2026-12-12T08:10:00Z";
    const priced = mergeDraftQuotes(saved, {
      revision: 2,
      arrivals: [{ key, receivedAt }],
      items: [{ key, unitCost: 5, pricedAt, pricedBy: "M" }],
    });
    const final = await prepareDraftPricing([lines[0]], "P", null, priced);
    assertDraftPriced(final, [lines[0]]);
    expect(final.items[0]).toMatchObject({
      cmmsReceivedAt: receivedAt,
      pricedAt,
    });
    const updated = await prepareDraftPricing(
      [{ ...lines[0], quantity: "5" }],
      "P",
      null,
      final
    );
    expect(updated.items[0].cmmsReceivedAt).toBeUndefined();
    expect(updated.items[0].pricedAt).toBeUndefined();
  });
  it("splits 15 items into 6 historical estimates and 9 pending, then completes them one by one", async () => {
    vi.mocked(fetchCatalogItems).mockResolvedValue(catalog());
    let state = await prepareDraftPricing(lines, "مشروع", "مهمة");
    expect(state.items.filter(item => item.unitCost !== null)).toHaveLength(6);
    expect(state.items.filter(item => item.unitCost === null)).toHaveLength(9);
    expect(pricingComplete(state)).toBe(false);
    expect(() => assertDraftPriced(state, lines)).toThrow("Complete pricing");
    for (const item of state.items.slice(6))
      state = mergeDraftQuotes(state, {
        revision: 1,
        items: [
          {
            key: item.key,
            unitCost: 20,
            pricedBy: "Manager",
            pricedAt: new Date().toISOString(),
          },
        ],
      });
    expect(pricingComplete(state)).toBe(true);
    expect(() => assertDraftPriced(state, lines)).not.toThrow();
    expect(
      state.items
        .slice(0, 6)
        .every(
          item => item.priceSource === "last_supply" && item.unitCost === 12.8
        )
    ).toBe(true);
    expect(
      state.items.slice(6).every(item => item.priceSource === "cmms_quote")
    ).toBe(true);
    expect(fetchCatalogItems).toHaveBeenCalledOnce();
  });
  it("retains saved prices without a network call, including zero, across harmless quantity formatting", async () => {
    vi.mocked(fetchCatalogItems).mockResolvedValue(catalog(15));
    const state = await prepareDraftPricing(lines, "P", null);
    state.items[0].unitCost = 0;
    vi.mocked(fetchCatalogItems).mockClear();
    const next = await prepareDraftPricing(
      lines.map(line => ({ ...line, quantity: "2.000000000" })),
      "Renamed project",
      null,
      state
    );
    expect(next.items[0].unitCost).toBe(0);
    expect(pricingComplete(next)).toBe(true);
    expect(fetchCatalogItems).not.toHaveBeenCalled();
  });
  it("resets changed specifications and rejects stale prices at approval", async () => {
    vi.mocked(fetchCatalogItems).mockResolvedValue(catalog(15));
    const state = await prepareDraftPricing(lines, "P", null);
    const changed = lines.map((line, i) =>
      i === 0 ? { ...line, specifications: "Changed" } : line
    );
    expect(() => assertDraftPriced(state, changed)).toThrow();
    vi.mocked(fetchCatalogItems).mockResolvedValue([
      { ...catalog()[0], lastSupply: null },
    ]);
    const next = await prepareDraftPricing(changed, "P", null, state);
    expect(next.items[0].unitCost).toBeNull();
    expect(next.items[1].unitCost).toBe(12.8);
    expect(() =>
      mergeDraftQuotes(next, {
        revision: 2,
        items: [
          {
            key: state.items[0].key,
            unitCost: 30,
            pricedBy: "M",
            pricedAt: new Date().toISOString(),
          },
        ],
      })
    ).toThrow("Unrequested");
  });
  it("does not approve absent, empty, partial or mismatched pricing", () => {
    for (const state of [null, { projectName: "P", taskName: null, items: [] }])
      expect(() => assertDraftPriced(state, lines)).toThrow();
    expect(priceLineKey(lines[0])).not.toBe(
      priceLineKey({ ...lines[0], unit: { ...unit, nameAr: "كيس" } })
    );
  });
  it("requests missing prices when a supply unit does not match the requisition unit", async () => {
    vi.mocked(fetchCatalogItems).mockResolvedValue([
      {
        ...catalog()[0],
        lastSupply: {
          unitCost: 2,
          unit: "Bag",
          purchaseUnitCost: 100,
          purchaseUnit: "Carton",
          receiptNumber: "RCV",
        },
      },
    ]);
    expect(
      (await prepareDraftPricing([lines[0]], "P", null)).items[0].unitCost
    ).toBeNull();
  });
  it("requires the price extension and propagates infrastructure failures", async () => {
    vi.mocked(fetchCatalogItems).mockResolvedValue([
      { ...catalog()[0], lastSupply: undefined },
    ]);
    await expect(
      prepareDraftPricing([lines[0]], "P", null)
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    vi.mocked(fetchCatalogItems).mockRejectedValue(new Error("offline"));
    await expect(prepareDraftPricing([lines[0]], "P", null)).rejects.toThrow(
      "offline"
    );
  });
  it("uses the existing integration token, bounds responses and rejects stale replies", async () => {
    const payload = {
      instanceId: "pscm",
      requisitionId: 1,
      number: "MR-1",
      revision: 2,
      cancelled: false,
      projectName: "P",
      taskName: null,
      items: [{ ...lines[0], key: priceLineKey(lines[0]) } as PricingLine],
    };
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ revision: 2, items: [] }));
    vi.stubGlobal("fetch", fetch);
    const settings = {
      endpoint: new URL("https://cmms.example/api/v1/pscm/purchase-requests"),
      token: "TOKEN",
      instanceId: "pscm",
    };
    await expect(sendDraftPricing(settings, payload)).resolves.toEqual({
      revision: 2,
      items: [],
    });
    expect(String(fetch.mock.calls[0][0])).toBe(
      "https://cmms.example/api/v1/pscm/draft-pricing"
    );
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer TOKEN");
    fetch.mockResolvedValue(Response.json({ revision: 1, items: [] }));
    await expect(sendDraftPricing(settings, payload)).rejects.toThrow("Stale");
    fetch.mockResolvedValue(new Response("x".repeat(100001)));
    await expect(sendDraftPricing(settings, payload)).rejects.toThrow(
      "Oversized"
    );
  });
});
