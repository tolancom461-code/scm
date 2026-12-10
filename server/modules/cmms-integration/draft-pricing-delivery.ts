import { randomUUID } from "node:crypto";
import { and, asc, eq, lte } from "drizzle-orm";
import {
  materialRequisitions,
  requisitionPricing as table,
} from "../../../drizzle/construction";
import { database } from "../../core/database";
import {
  pricingReply,
  type PricingPayload,
  type PricingReply,
  type DraftPricingState,
} from "../../../shared/draft-pricing";
import {
  cmmsPurchaseSettings,
  type CmmsPurchaseSettings,
} from "./purchase-client";

export function mergeDraftQuotes(
  state: DraftPricingState,
  reply: PricingReply
) {
  const requested = new Set(
    state.items
      .filter(
        item => item.unitCost === null || item.priceSource === "cmms_quote"
      )
      .map(item => item.key)
  );
  if (reply.items.some(quote => !requested.has(quote.key)))
    throw new Error("Unrequested quote");
  return {
    ...state,
    items: state.items.map(item => {
      const quote = reply.items.find(quote => quote.key === item.key);
      return quote
        ? { ...item, ...quote, priceSource: "cmms_quote" as const }
        : item;
    }),
  };
}
export async function sendDraftPricing(
  settings: CmmsPurchaseSettings,
  payload: PricingPayload
): Promise<PricingReply> {
  const endpoint = new URL(settings.endpoint);
  endpoint.pathname = "/api/v1/pscm/draft-pricing";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.token}`,
    },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("CMMS pricing unavailable");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty response");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 100_000) {
        await reader.cancel();
        throw new Error("Oversized response");
      }
      parts.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const reply = pricingReply.parse(
    JSON.parse(Buffer.concat(parts).toString("utf8"))
  );
  if (reply.revision !== payload.revision)
    throw new Error("Stale pricing response");
  return reply;
}
export async function syncDraftPricing(id: number) {
  const settings = cmmsPurchaseSettings();
  if (!settings) return;
  const db = await database();
  const now = new Date();
  const lease = randomUUID();
  const claimed = await db.transaction(async tx => {
    const [row] = await tx
      .select()
      .from(table)
      .where(and(eq(table.requisitionId, id), lte(table.nextAt, now)))
      .for("update");
    if (!row) return null;
    const sourceId = row.sourceId ?? settings.instanceId;
    await tx
      .update(table)
      .set({
        leaseId: lease,
        sourceId,
        nextAt: new Date(now.getTime() + 60_000),
      })
      .where(eq(table.requisitionId, id));
    return { ...row, sourceId };
  });
  if (!claimed) return;
  const payload: PricingPayload = {
    instanceId: claimed.sourceId,
    requisitionId: id,
    number: claimed.number,
    revision: claimed.revision,
    cancelled: claimed.cancelled,
    projectName: claimed.state.projectName,
    taskName: claimed.state.taskName,
    items: claimed.cancelled
      ? []
      : claimed.state.items
          .filter(
            item => item.unitCost === null || item.priceSource === "cmms_quote"
          )
          .map(
            ({
              unitCost: _cost,
              priceSource: _source,
              pricedAt: _at,
              pricedBy: _by,
              ...line
            }) => line
          ),
  };
  let reply: PricingReply | null = null;
  try {
    reply = await sendDraftPricing(settings, payload);
  } catch {
    /* retry without exposing credentials */
  }
  // Lock order matches save/approve/delete: requisition first, then its pricing outbox.
  await db.transaction(async tx => {
    const [request] = await tx
      .select()
      .from(materialRequisitions)
      .where(eq(materialRequisitions.id, id))
      .for("update");
    const [current] = await tx
      .select()
      .from(table)
      .where(eq(table.requisitionId, id))
      .for("update");
    if (
      !current ||
      current.leaseId !== lease ||
      current.revision !== claimed.revision
    )
      return;
    let state = current.state;
    if (reply && !current.cancelled && request?.status === "draft") {
      try {
        state = mergeDraftQuotes(state, reply);
      } catch {
        reply = null;
      }
    }
    await tx
      .update(table)
      .set({
        state,
        leaseId: null,
        error: reply
          ? null
          : "تعذّر مزامنة التسعير مع CMMS؛ ستتم إعادة المحاولة. / CMMS pricing sync failed; retrying.",
        nextAt:
          reply &&
          (current.cancelled ||
            !state.items.some(item => item.unitCost === null))
            ? null
            : new Date(Date.now() + 15_000),
        updatedAt: new Date(),
      })
      .where(eq(table.requisitionId, id));
    // Prices are a separate server-owned snapshot. A form never submits them;
    // its next save merges these fresh prices by fingerprint under the same lock.
    // Do not invalidate an open item editor just because a quote arrived.
  });
}
export function startDraftPricingDelivery() {
  let running = false;
  const sweep = async () => {
    if (running || !cmmsPurchaseSettings()) return;
    running = true;
    try {
      const db = await database();
      const rows = await db
        .select({ id: table.requisitionId })
        .from(table)
        .where(lte(table.nextAt, new Date()))
        .orderBy(asc(table.nextAt), asc(table.requisitionId))
        .limit(10);
      for (const row of rows) await syncDraftPricing(row.id);
    } catch {
      console.error("[CMMS draft pricing] Sync remains queued.");
    } finally {
      running = false;
    }
  };
  void sweep();
  setInterval(() => void sweep(), 15_000).unref();
}
