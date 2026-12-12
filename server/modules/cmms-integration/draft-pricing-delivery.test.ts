import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  materialRequisitions,
  requisitionPricing,
} from "../../../drizzle/construction";
import { syncDraftPricing } from "./draft-pricing-delivery";
import { pricingView } from "../material-requisitions/draft-pricing";
import { scmAuditEvents } from "../../../drizzle/foundation";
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
      syncRequestedBy: 21,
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
  const header = { id: 7, status: "draft", version: 0, createdBy: 22 };
  const writes = vi.fn();
  const audit = vi.fn();
  const dialect = new MySqlDialect();
  const tx = {
    insert: (table: unknown) => {
      expect(table).toBe(scmAuditEvents);
      return { values: audit };
    },
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: Parameters<typeof dialect.sqlToQuery>[0]) => ({
          for: async () => {
            const params = dialect.sqlToQuery(condition).params;
            if (table === materialRequisitions)
              return exists ? [{ ...header }] : [];
            if (
              params.length > 1 &&
              // Drizzle serializes UTC without a zone. Compare against the
              // same fake clock as the claim instead of parsing as local time.
              (!row.nextAt || row.nextAt > new Date())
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
  return { row, header, writes, audit };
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
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("Durable draft pricing synchronization", () => {
  it("tracks the first receipt and quote once, without sending metadata back or counting return latency", async () => {
    const { row, audit } = fixture();
    const start = "2026-12-12T07:00:00.000Z";
    const receivedAt = "2026-12-12T07:00:02.000Z";
    const pricedAt = "2026-12-12T07:20:00.000Z";
    const returnedAt = "2026-12-12T07:20:15.000Z";
    vi.useFakeTimers();
    vi.setSystemTime(new Date(start));
    const arrivals = [{ key, receivedAt }];
    const response = { revision: 1, items: [], arrivals };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(
        Response.json({
          ...response,
          items: [{ key, pricedBy: "Manager", unitCost: 0, pricedAt }],
        })
      );
    vi.stubGlobal("fetch", fetch);
    await syncDraftPricing(7);
    expect(row.state.items[0]).toMatchObject({
      sentAt: start,
      cmmsReceivedAt: receivedAt,
      unitCost: null,
    });
    vi.setSystemTime(new Date("2026-12-12T07:01:00Z"));
    await syncDraftPricing(7);
    expect(audit).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[1][1].body).toBe(fetch.mock.calls[0][1].body);
    expect(fetch.mock.calls[1][1].body).not.toMatch(
      /sentAt|cmmsReceivedAt|syncRequestedBy/
    );
    vi.setSystemTime(new Date(returnedAt));
    await syncDraftPricing(7);
    expect(audit).toHaveBeenCalledTimes(2);
    expect(audit.mock.calls[1][0]).toMatchObject({
      actorId: 21,
      entityId: 7,
      action: "draftPricing.synced",
      after: {
        automated: true,
        items: [
          {
            key,
            sentAt: start,
            cmmsReceivedAt: receivedAt,
            pricedAt,
            pricedBy: "Manager",
            returnedAt,
          },
        ],
      },
    });
    const view = pricingView(row)!;
    expect(view.state.items[0]).toMatchObject({
      unitCost: 0,
      cmmsReceivedAt: receivedAt,
      pricedAt,
    });
    expect(view.state.items[0]).not.toHaveProperty("pricedBy");
    expect(view.state).not.toHaveProperty("syncRequestedBy");
    expect(view.complete).toBe(true);
    expect(row.nextAt).toBeNull();
  });
  it("rejects a receipt for another item without starting a timer or accepting prices", async () => {
    const { row, audit } = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          revision: 1,
          items: [
            {
              key,
              unitCost: 3,
              pricedBy: "M",
              pricedAt: new Date().toISOString(),
            },
          ],
          arrivals: [
            { key: "b".repeat(64), receivedAt: new Date().toISOString() },
          ],
        })
      )
    );
    await syncDraftPricing(7);
    expect(row.state.items[0].cmmsReceivedAt).toBeUndefined();
    expect(row.state.items[0].unitCost).toBeNull();
    expect(audit.mock.calls[0][0].action).toBe("draftPricing.syncFailed");
  });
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
    const { row, header, audit } = fixture();
    delete row.state.syncRequestedBy;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 503 }))
    );
    await syncDraftPricing(7);
    expect(row.state.items[0].unitCost).toBeNull();
    expect(row.error).toBeTruthy();
    const sentAt = row.state.items[0].sentAt;
    expect(sentAt).toBeTruthy();
    expect(row.state.items[0].cmmsReceivedAt).toBeUndefined();
    expect(pricingView(row)).not.toHaveProperty("error");
    expect(audit.mock.calls[0][0]).toMatchObject({
      actorId: header.createdBy,
      action: "draftPricing.syncFailed",
      reason: expect.stringContaining("503"),
      after: { attemptedAt: sentAt, number: "MR-7" },
    });
    expect(JSON.stringify(audit.mock.calls)).not.toContain("TOKEN");
    expect(row.nextAt!.getTime()).toBeGreaterThan(Date.now());
    expect(header.version).toBe(0);
    row.nextAt = new Date(0);
    vi.stubGlobal("fetch", vi.fn().mockImplementation(reply));
    await syncDraftPricing(7);
    expect(row.state.items[0].unitCost).toBe(12.8);
    expect(row.state.items[0].sentAt).toBe(sentAt);
    expect(row.state.items[0].cmmsReceivedAt).toBeNull();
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
