import { randomUUID } from "node:crypto";
import { and, asc, eq, lte } from "drizzle-orm";
import {
  materialRequisitions,
  requisitionPricing as table,
} from "../../../drizzle/construction";
import { database } from "../../core/database";
import { recordChange } from "../../core/audit";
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
): DraftPricingState {
  const requested = new Set(
    state.items
      .filter(
        item => item.unitCost === null || item.priceSource === "cmms_quote"
      )
      .map(item => item.key)
  );
  if (reply.items.some(quote => !requested.has(quote.key)))
    throw new Error("Unrequested quote");
  const arrivals = new Map(reply.arrivals?.map(a => [a.key, a.receivedAt]));
  if (
    reply.arrivals &&
    (arrivals.size !== requested.size ||
      reply.arrivals.some(a => !requested.has(a.key)))
  )
    throw new Error("Mismatched pricing receipts");
  return {
    ...state,
    items: state.items.map(item => {
      if (item.priceSource === "last_supply") return item;
      const cmmsReceivedAt =
        item.cmmsReceivedAt ?? arrivals.get(item.key) ?? null;
      if (item.unitCost !== null) {
        // During a rolling deployment CMMS may have timed a previously saved quote.
        return cmmsReceivedAt && !item.cmmsReceivedAt
          ? { ...item, cmmsReceivedAt }
          : item;
      }
      const quote = reply.items.find(quote => quote.key === item.key);
      return quote
        ? {
            ...item,
            cmmsReceivedAt,
            ...quote,
            priceSource: "cmms_quote" as const,
          }
        : { ...item, cmmsReceivedAt };
    }),
  };
}
// Only messages we generate here may reach the audit log. Never store a raw
// fetch exception, request headers or a remote response body.
class PricingSyncError extends Error {}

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
    throw new PricingSyncError(
      `CMMS pricing unavailable (HTTP ${response.status})`
    );
  }
  const reader = response.body?.getReader();
  if (!reader) throw new PricingSyncError("Empty CMMS pricing response");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 100_000) {
        await reader.cancel();
        throw new PricingSyncError("Oversized response");
      }
      parts.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  let reply: PricingReply;
  try {
    reply = pricingReply.parse(
      JSON.parse(Buffer.concat(parts).toString("utf8"))
    );
  } catch {
    throw new PricingSyncError("Invalid CMMS pricing response");
  }
  if (reply.revision !== payload.revision)
    throw new PricingSyncError("Stale pricing response");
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
    const attemptedAt = new Date().toISOString();
    const firstSend =
      !row.cancelled &&
      row.state.items.some(item => item.unitCost === null && !item.sentAt);
    const state = firstSend
      ? {
          ...row.state,
          items: row.state.items.map(item =>
            item.unitCost === null && !item.sentAt
              ? { ...item, sentAt: attemptedAt }
              : item
          ),
        }
      : row.state;
    await tx
      .update(table)
      .set({
        ...(firstSend ? { state } : {}),
        leaseId: lease,
        sourceId,
        nextAt: new Date(now.getTime() + 60_000),
      })
      .where(eq(table.requisitionId, id));
    return { ...row, state, sourceId, attemptedAt };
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
              sentAt: _sent,
              cmmsReceivedAt: _received,
              ...line
            }) => line
          ),
  };
  let reply: PricingReply | null = null;
  let failure: string | undefined;
  try {
    reply = await sendDraftPricing(settings, payload);
  } catch (error) {
    failure =
      error instanceof PricingSyncError
        ? error.message
        : error instanceof Error && error.name === "TimeoutError"
          ? "CMMS pricing request timed out"
          : "CMMS pricing connection failed";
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
    let state: DraftPricingState = current.state;
    if (reply && !current.cancelled && request?.status === "draft") {
      try {
        state = mergeDraftQuotes(state, reply);
      } catch {
        failure = "CMMS pricing reply does not match the requested lines";
        reply = null;
      }
    }
    const savedAt = new Date();
    // Audit transitions and failed attempts, not every unchanged 15-second poll.
    const changed = state.items.flatMap((item, index) => {
      const prior = current.state.items[index];
      if (
        prior.cmmsReceivedAt === item.cmmsReceivedAt &&
        prior.unitCost === item.unitCost
      )
        return [];
      return [
        {
          key: item.key,
          sequence: item.sequence,
          itemName: item.itemName,
          // A legacy retry may be the first observed send, not the original one.
          sentAt:
            item.cmmsReceivedAt &&
            item.sentAt &&
            item.sentAt <= item.cmmsReceivedAt
              ? item.sentAt
              : null,
          cmmsReceivedAt: item.cmmsReceivedAt,
          pricedBy: item.pricedBy,
          pricedAt: item.pricedAt,
          returnedAt:
            prior.unitCost === null && item.unitCost !== null
              ? savedAt.toISOString()
              : undefined,
        },
      ];
    });
    const actorId = current.state.syncRequestedBy ?? request?.createdBy;
    if (actorId && (failure || changed.length || current.error)) {
      await recordChange(tx, {
        actorId,
        entityType: "pm_requisition_pricing",
        entityId: id,
        action: failure ? "draftPricing.syncFailed" : "draftPricing.synced",
        reason: failure,
        after: {
          automated: true,
          number: current.number,
          revision: current.revision,
          attemptedAt: claimed.attemptedAt,
          finishedAt: savedAt.toISOString(),
          cancelled: current.cancelled,
          items: failure
            ? payload.items.map(({ key, sequence }) => ({ key, sequence }))
            : changed,
        },
      });
    }
    await tx
      .update(table)
      .set({
        state,
        leaseId: null,
        error: reply ? null : "sync_failed",
        nextAt:
          reply &&
          (current.cancelled ||
            !state.items.some(item => item.unitCost === null))
            ? null
            : new Date(Date.now() + 15_000),
        updatedAt: savedAt,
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
