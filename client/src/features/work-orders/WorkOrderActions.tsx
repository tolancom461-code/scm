import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ClipboardList, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { localeMeta, type Locale } from "@/lib/i18n";
import { workOrderText } from "./work-order-copy";
import "./work-order-controls.css";

const PrintableOrder = lazy(() =>
  import("./WorkOrderDocument").then(m => ({ default: m.WorkOrderDocument }))
);

type TaskContext = {
  projectId: number;
  taskId: number;
  locale: Locale;
  permissions: string[];
};

function OrderPanel({
  locale,
  title,
  busy = false,
  onClose,
  children,
}: {
  locale: Locale;
  title: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const t = workOrderText(locale);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className="wo-order-panel"
      dir={localeMeta[locale].direction}
      aria-labelledby={heading}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          if (!busy) onClose();
        }
      }}
      onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="wo-panel-title">
        <h2 id={heading}>{title}</h2>
        <button
          type="button"
          className="wo-button"
          disabled={busy}
          onClick={onClose}
          aria-label={t("close")}
        >
          <X size={18} />
        </button>
      </header>
      <Suspense fallback={<p role="status">{t("loading")}</p>}>
        {children}
      </Suspense>
    </dialog>,
    document.fullscreenElement ?? document.body
  );
}

export function WorkOrderFailure({
  message,
  retry,
  locale,
}: {
  message: string;
  retry: () => void;
  locale: Locale;
}) {
  return (
    <p role="alert" className="wo-error">
      {message}{" "}
      <button type="button" className="wo-button" onClick={retry}>
        {workOrderText(locale)("retry")}
      </button>
    </p>
  );
}

function SavedDocument({ id, locale }: { id: number; locale: Locale }) {
  const order = trpc.workOrders.get.useQuery({ id }, { retry: false });
  if (order.error)
    return (
      <WorkOrderFailure
        message={order.error.message}
        retry={() => void order.refetch()}
        locale={locale}
      />
    );
  if (!order.data)
    return <p role="status">{workOrderText(locale)("loading")}</p>;
  return <PrintableOrder snapshot={order.data} locale={locale} />;
}

export function SavedWorkOrderDialog({
  id,
  locale,
  onClose,
}: {
  id: number;
  locale: Locale;
  onClose: () => void;
}) {
  return (
    <OrderPanel
      locale={locale}
      title={workOrderText(locale)("workOrder")}
      onClose={onClose}
    >
      <SavedDocument id={id} locale={locale} />
    </OrderPanel>
  );
}

export function WorkOrderDialog({
  projectId,
  taskId,
  permissions,
  locale,
  onClose,
}: TaskContext & { onClose: () => void }) {
  const t = workOrderText(locale);
  const [issuedId, setIssuedId] = useState<number | null>(null);
  const [documentReady, setDocumentReady] = useState(false);
  const canView = permissions.includes("pm.view");
  const canIssue = canView && permissions.includes("pm.tasks.manage");
  const utils = trpc.useUtils();
  const preview = trpc.workOrders.preview.useQuery(
    { projectId, taskId },
    {
      enabled: canView && issuedId === null,
      refetchOnWindowFocus: false,
      retry: false,
      staleTime: 0,
      refetchOnMount: "always",
    }
  );
  const issue = trpc.workOrders.issue.useMutation({
    onSuccess(order) {
      setIssuedId(order.id);
      void utils.workOrders.list.invalidate();
      void utils.workOrders.preview.invalidate();
    },
  });
  const info = preview.isFetching || preview.isError ? undefined : preview.data;
  const savedId = issuedId ?? info?.existingId;
  if (!canView) return null;
  if (savedId != null)
    return (
      <SavedWorkOrderDialog id={savedId} locale={locale} onClose={onClose} />
    );
  return (
    <OrderPanel
      locale={locale}
      title={t("preview")}
      onClose={onClose}
      busy={issue.isPending}
    >
      {preview.error ? (
        <WorkOrderFailure
          locale={locale}
          message={preview.error.message}
          retry={() => void preview.refetch()}
        />
      ) : !info ? (
        <p role="status">{t("loading")}</p>
      ) : (
        <>
          <div className="wo-issue-controls">
            {issue.error && (
              <p role="alert" className="wo-error">
                {issue.error.message}
              </p>
            )}
            {canIssue ? (
              issue.error ? (
                <button
                  className="wo-button"
                  type="button"
                  disabled={preview.isFetching}
                  onClick={async () => {
                    const updated = await preview.refetch();
                    if (updated.isSuccess) issue.reset();
                  }}
                >
                  {t("refresh")}
                </button>
              ) : (
                <button
                  className="wo-primary"
                  type="button"
                  disabled={
                    !documentReady || issue.isPending || preview.isFetching
                  }
                  onClick={() =>
                    issue.mutate({
                      projectId,
                      taskId,
                      fingerprint: info.fingerprint,
                    })
                  }
                >
                  {t(
                    issue.isPending
                      ? "issuing"
                      : info.document.kind === "supplement"
                        ? "issueSupplement"
                        : "issue"
                  )}
                </button>
              )
            ) : (
              <p>{t("readOnly")}</p>
            )}
          </div>
          <PrintableOrder
            snapshot={info.document}
            locale={locale}
            onReadyChange={setDocumentReady}
          />
        </>
      )}
    </OrderPanel>
  );
}

export function WorkOrderButton(props: TaskContext) {
  const [open, setOpen] = useState(false);
  if (!props.permissions.includes("pm.view")) return null;
  return (
    <>
      <button
        type="button"
        className="wo-button"
        onClick={event => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <ClipboardList size={16} aria-hidden="true" />
        {workOrderText(props.locale)(
          props.permissions.includes("pm.tasks.manage") ? "issue" : "workOrder"
        )}
      </button>
      {open && <WorkOrderDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
