import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  materialRequisitions,
  requisitionPricing,
} from "../../../drizzle/construction";
import { syncDraftPricing } from "./draft-pricing-delivery";
const f = vi.hoisted(() => ({ db: vi.fn() }));
vi.mock("../../core/database", () => ({ database: f.db }));
vi.mock("./purchase-client", () => ({
  cmmsPurchaseSettings: () => ({
    endpoint: new URL("https://cmms.example/api/v1/pscm/purchase-requests"),
    token: "TOKEN",
    instanceId: "pscm",
  }),
}));
const key = "a".repeat(64);
function fixture(cancelled = false, exists = true) {
  const row: typeof requisitionPricing.$inferSelect = {
    requisitionId: 7,
    number: "MR-7",
    revision: 1,
    sourceId: null,
    nextAt: new Date(0),
    leaseId: null,
    error: null,
    updatedAt: new Date(0),
    cancelled,
    state: {
      projectName: "P",
      taskName: "T",
      items: [
        {
          key,
          sequence: 1,
          itemName: "Valve",
          catalogItemId: "1",
          catalogCode: "C1",
          quantity: "2",
          unit: { code: "PCS", nameAr: "قطعة", nameEn: "Piece", nameUr: "عدد" },
          specifications: "",
          notes: "",
          unitCost: null,
          priceSource: null,
        },
      ],
    },
  };
  const header = { id: 7, status: "draft", version: 0 };
  const writes = vi.fn();
  const dialect = new MySqlDialect();
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: Parameters<typeof dialect.sqlToQuery>[0]) => ({
          for: async () => {
            const params = dialect.sqlToQuery(condition).params;
            if (table === materialRequisitions)
              return exists ? [{ ...header }] : [];
            if (
              params.length > 1 &&
              (!row.nextAt || row.nextAt > new Date(params[1] as string))
            )
              return [];
            return [{ ...row, state: structuredClone(row.state) }];
          },
        }),
      }),
    }),
    update: (table: unknown) => ({
      set: (fields: Record<string, unknown>) => ({
        where: async () => {
          writes(table, fields);
          if (table === requisitionPricing) Object.assign(row, fields);
          else
            Object.assign(header, { ...fields, version: header.version + 1 });
        },
      }),
    }),
  };
  f.db.mockResolvedValue({
    transaction: (run: (tx: unknown) => unknown) => run(tx),
  });
  return { row, header, writes };
}
const reply = () =>
  Response.json({
    revision: 1,
    items: [
      {
        key,
        unitCost: 12.8,
        pricedBy: "Manager",
        pricedAt: new Date().toISOString(),
      },
    ],
  });
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());
describe("Durable draft pricing synchronization", () => {
  it("merges returned prices once without invalidating an open item editor", async () => {
    const { row, header } = fixture();
    const fetch = vi.fn().mockImplementation(reply);
    vi.stubGlobal("fetch", fetch);
    await syncDraftPricing(7);
    expect(row.state.items[0].unitCost).toBe(12.8);
    expect(row.state.items[0].priceSource).toBe("cmms_quote");
    expect(header.version).toBe(0);
    expect(row.nextAt).toBeNull();
    expect(row.leaseId).toBeNull();
    await syncDraftPricing(7);
    expect(fetch).toHaveBeenCalledOnce();
    expect(header.version).toBe(0);
  });
  it("retains a retryable outbox after transport failure without losing the draft or its items", async () => {
    const { row, header } = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 503 }))
    );
    await syncDraftPricing(7);
    expect(row.state.items[0].unitCost).toBeNull();
    expect(row.error).toBeTruthy();
    expect(row.nextAt!.getTime()).toBeGreaterThan(Date.now());
    expect(header.version).toBe(0);
    row.nextAt = new Date(0);
    vi.stubGlobal("fetch", vi.fn().mockImplementation(reply));
    await syncDraftPricing(7);
    expect(row.state.items[0].unitCost).toBe(12.8);
    expect(row.error).toBeNull();
  });
  it("ignores a late reply when the user has saved a newer revision", async () => {
    const { row, header } = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        row.revision = 2;
        row.leaseId = null;
        return reply();
      })
    );
    await syncDraftPricing(7);
    expect(row.revision).toBe(2);
    expect(row.state.items[0].unitCost).toBeNull();
    expect(header.version).toBe(0);
  });
  it("delivers a cancellation tombstone after the original draft has been deleted", async () => {
    const { row } = fixture(true, false);
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ revision: 1, items: [] }));
    vi.stubGlobal("fetch", fetch);
    await syncDraftPricing(7);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      cancelled: true,
      items: [],
      requisitionId: 7,
      number: "MR-7",
    });
    expect(row.nextAt).toBeNull();
    expect(row.error).toBeNull();
  });
  it("does not accept an unrelated line key returned by the remote system", async () => {
    const { row, header } = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          revision: 1,
          items: [
            {
              key: "b".repeat(64),
              unitCost: 5,
              pricedBy: "M",
              pricedAt: new Date().toISOString(),
            },
          ],
        })
      )
    );
    await syncDraftPricing(7);
    expect(row.error).toBeTruthy();
    expect(row.state.items[0].unitCost).toBeNull();
    expect(header.version).toBe(0);
  });
});
