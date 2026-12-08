import { useState } from "react";
import type { WorkOrderKind } from "@shared/work-orders";
import { localeMeta, type Locale } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { SavedWorkOrderDialog, WorkOrderFailure } from "./WorkOrderActions";
import { workOrderText } from "./work-order-copy";

export function WorkOrderArchive({ locale }: { locale: Locale }) {
  const t = workOrderText(locale);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<WorkOrderKind | "">("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [cursorHistory, setCursorHistory] = useState<number[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const invalidRange = Boolean(from && to && to < from);
  const orders = trpc.workOrders.list.useQuery(
    {
      q: query.trim() || undefined,
      kind: kind || undefined,
      from: from || undefined,
      to: to || undefined,
      beforeId: cursorHistory.at(-1),
    },
    { retry: false, enabled: !invalidRange }
  );
  const rows = orders.data ?? [];
  const dateFormat = new Intl.DateTimeFormat(localeMeta[locale].formatting, {
    dateStyle: "medium",
    calendar: "gregory",
    numberingSystem: "latn",
    timeZone: "Asia/Riyadh",
  });

  return (
    <section className="wo-archive">
      <h1>{t("archive")}</h1>
      <div className="wo-archive-filters">
        <input
          type="search"
          maxLength={100}
          value={query}
          placeholder={t("search")}
          aria-label={t("search")}
          onChange={event => {
            setQuery(event.target.value);
            setCursorHistory([]);
          }}
        />
        <label>
          {t("kind")}
          <select
            value={kind}
            onChange={event => {
              setKind(event.target.value as WorkOrderKind | "");
              setCursorHistory([]);
            }}
          >
            <option value="">{t("all")}</option>
            <option value="original">{t("original")}</option>
            <option value="supplement">{t("supplement")}</option>
          </select>
        </label>
        <label>
          {t("from")}
          <input
            type="date"
            value={from}
            max={to || undefined}
            onChange={event => {
              setFrom(event.target.value);
              setCursorHistory([]);
            }}
          />
        </label>
        <label>
          {t("to")}
          <input
            type="date"
            value={to}
            min={from || undefined}
            onChange={event => {
              setTo(event.target.value);
              setCursorHistory([]);
            }}
          />
        </label>
      </div>
      {invalidRange ? (
        <p role="alert">{t("dateRange")}</p>
      ) : orders.error ? (
        <WorkOrderFailure
          message={orders.error.message}
          locale={locale}
          retry={() => void orders.refetch()}
        />
      ) : orders.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : rows.length === 0 ? (
        <p>{t("empty")}</p>
      ) : (
        <div className="wo-archive-scroll">
          <table>
            <thead>
              <tr>
                {(
                  [
                    "number",
                    "kind",
                    "project",
                    "task",
                    "originalNumber",
                    "issuedAt",
                  ] as const
                ).map(key => (
                  <th key={key} scope="col">
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(order => (
                <tr key={order.id}>
                  <td>
                    <button
                      className="wo-button"
                      type="button"
                      aria-label={t("open") + " " + order.number}
                      onClick={() => setActive(order.id)}
                    >
                      <bdi>{order.number}</bdi>
                    </button>
                  </td>
                  <td>{t(order.kind)}</td>
                  <td>
                    {order.projectName}
                    <small>
                      <bdi>{order.projectNumber}</bdi>
                    </small>
                  </td>
                  <td>{order.rootTaskName}</td>
                  <td>
                    <bdi>{order.originalNumber ?? "—"}</bdi>
                  </td>
                  <td>{dateFormat.format(new Date(order.issuedAt))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!invalidRange && (cursorHistory.length > 0 || rows.length === 50) && (
        <nav className="wo-paging">
          <button
            type="button"
            className="wo-button"
            disabled={cursorHistory.length === 0}
            onClick={() => setCursorHistory(history => history.slice(0, -1))}
          >
            {t("previous")}
          </button>
          <button
            type="button"
            className="wo-button"
            disabled={rows.length !== 50}
            onClick={() =>
              setCursorHistory(history => [
                ...history,
                rows[rows.length - 1].id,
              ])
            }
          >
            {t("next")}
          </button>
        </nav>
      )}
      {active !== null && (
        <SavedWorkOrderDialog
          id={active}
          locale={locale}
          onClose={() => setActive(null)}
        />
      )}
    </section>
  );
}
