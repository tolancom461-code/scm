import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ClipboardList, X } from "lucide-react";
import {
  scopeWorkOrderDocument,
  type WorkOrderDocument,
} from "@shared/work-orders";
import { trpc } from "@/lib/trpc";
import { localeMeta, type Locale } from "@/lib/i18n";
import { workOrderText } from "./work-order-copy";
import "./work-order-controls.css";

const PrintableOrder = lazy(() =>
  import("./WorkOrderDocument").then(m => ({ default: m.WorkOrderDocument }))
);
const emptySelection: number[] = [];

type MainTaskChoice = {
  id: number;
  name: string;
  originalNumber: string | null;
};

export function MainTaskSelection({
  choices,
  selected,
  locale,
  busy,
  onSelection,
}: {
  choices: MainTaskChoice[];
  selected: number[];
  locale: Locale;
  busy: boolean;
  onSelection: (ids: number[]) => void;
}) {
  const t = workOrderText(locale);
  const originalNumber = choices.find(
    choice => selected.includes(choice.id) && choice.originalNumber
  )?.originalNumber;
  const incompatible = (choice: MainTaskChoice) =>
    Boolean(
      originalNumber &&
        choice.originalNumber &&
        choice.originalNumber !== originalNumber
    );
  return (
    <fieldset className="wo-main-tasks" disabled={busy}>
      <legend>{t("chooseMainTasks")}</legend>
      <p className="wo-selection-hint">{t("mainTasksHint")}</p>
      <div className="wo-main-task-list">
        {choices.map(choice => (
          <label key={choice.id} className="wo-main-task-choice">
            <input
              type="checkbox"
              checked={selected.includes(choice.id)}
              disabled={incompatible(choice)}
              onChange={event => {
                const checked = event.currentTarget.checked;
                onSelection(
                  choices
                    .filter(item =>
                      item.id === choice.id
                        ? checked
                        : selected.includes(item.id)
                    )
                    .map(item => item.id)
                );
              }}
            />
            <span>{choice.name}</span>
            {choice.originalNumber && (
              <small>
                {t("originalNumber")} <bdi>{choice.originalNumber}</bdi>
              </small>
            )}
          </label>
        ))}
      </div>
      {choices.some(incompatible) && (
        <p className="wo-selection-hint">{t("differentOriginals")}</p>
      )}
      {!selected.length && (
        <p role="alert" className="wo-error wo-selection-hint">
          {t("chooseAtLeastOneTask")}
        </p>
      )}
    </fieldset>
  );
}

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

function SavedDocument({
  id,
  locale,
  taskId,
  taskIds,
}: {
  id: number;
  locale: Locale;
  taskId?: number;
  taskIds?: number[];
}) {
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
  return (
    <PrintableOrder
      snapshot={order.data}
      locale={locale}
      taskId={taskId}
      taskIds={taskIds}
    />
  );
}

export function SavedWorkOrderDialog({
  id,
  locale,
  taskId,
  taskIds,
  onClose,
}: {
  id: number;
  locale: Locale;
  taskId?: number;
  taskIds?: number[];
  onClose: () => void;
}) {
  return (
    <OrderPanel
      locale={locale}
      title={workOrderText(locale)("workOrder")}
      onClose={onClose}
    >
      <SavedDocument
        id={id}
        locale={locale}
        taskId={taskId}
        taskIds={taskIds}
      />
    </OrderPanel>
  );
}

type TaskOrderProps = TaskContext & { onClose: () => void };

export function WorkOrderDialog(props: TaskOrderProps) {
  return (
    <TaskOrderDialog key={`${props.projectId}:${props.taskId}`} {...props} />
  );
}

function TaskOrderDialog({
  projectId,
  taskId,
  permissions,
  locale,
  onClose,
}: TaskOrderProps) {
  const t = workOrderText(locale);
  const [issuedId, setIssuedId] = useState<number | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState<number[] | null>(null);
  const [knownTaskChoices, setKnownTaskChoices] = useState<MainTaskChoice[]>(
    []
  );
  const issueInFlight = useRef(false);
  const selectionRevision = useRef(0);
  const [attachmentChoice, setAttachmentChoice] = useState<{
    fingerprint: string;
    ids: number[];
  } | null>(null);
  const canView = permissions.includes("pm.view");
  const canIssue = canView && permissions.includes("pm.tasks.manage");
  const utils = trpc.useUtils();
  const preview = trpc.workOrders.preview.useQuery(
    {
      projectId,
      taskId,
      ...(selectedTaskIds === null ? {} : { taskIds: selectedTaskIds }),
    },
    {
      enabled: canView && issuedId === null && selectedTaskIds?.length !== 0,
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
    onSettled() {
      issueInFlight.current = false;
    },
  });
  useEffect(() => {
    if (preview.data?.taskChoices)
      setKnownTaskChoices(preview.data.taskChoices);
  }, [preview.data]);
  const taskChoices = preview.data?.taskChoices ?? knownTaskChoices;
  const selectingMainTasks = taskChoices.some(choice => choice.id === taskId);
  const selected = selectedTaskIds ?? [taskId];
  const previewSelectionRevision = selectionRevision.current;
  const hasSelection = !selectingMainTasks || selected.length > 0;
  const info = preview.isFetching || preview.isError ? undefined : preview.data;
  const savedId = issuedId ?? info?.existingId;
  if (!canView) return null;
  if (savedId != null && (issuedId !== null || !selectingMainTasks))
    return (
      <SavedWorkOrderDialog
        id={savedId}
        locale={locale}
        taskId={selectedTaskIds === null ? taskId : undefined}
        taskIds={selectedTaskIds ?? undefined}
        onClose={onClose}
      />
    );
  return (
    <OrderPanel
      locale={locale}
      title={t(savedId != null ? "workOrder" : "preview")}
      onClose={onClose}
      busy={issue.isPending}
    >
      {selectingMainTasks && (
        <MainTaskSelection
          choices={taskChoices}
          selected={selected}
          locale={locale}
          busy={issue.isPending}
          onSelection={ids => {
            if (issueInFlight.current || issue.isPending) return;
            selectionRevision.current += 1;
            setSelectedTaskIds(ids);
            setAttachmentChoice(null);
            issue.reset();
          }}
        />
      )}
      {!hasSelection ? null : preview.error ? (
        <WorkOrderFailure
          locale={locale}
          message={preview.error.message}
          retry={() => void preview.refetch()}
        />
      ) : !info ? (
        <p role="status">{t("loading")}</p>
      ) : savedId != null ? (
        <SavedDocument
          id={savedId}
          locale={locale}
          taskId={selectedTaskIds === null ? taskId : undefined}
          taskIds={selectedTaskIds ?? undefined}
        />
      ) : (
        <DraftOrder
          key={info.fingerprint}
          snapshot={info.document}
          taskId={taskId}
          taskIds={selectedTaskIds ?? undefined}
          selected={
            attachmentChoice?.fingerprint === info.fingerprint
              ? attachmentChoice.ids
              : emptySelection
          }
          onSelection={ids =>
            setAttachmentChoice({ fingerprint: info.fingerprint, ids })
          }
          locale={locale}
          canIssue={canIssue}
          busy={issue.isPending}
          error={issue.error?.message}
          onRefresh={async () => {
            const updated = await preview.refetch();
            if (updated.isSuccess) issue.reset();
          }}
          onIssue={selectedAttachmentIds => {
            if (
              issueInFlight.current ||
              issue.isPending ||
              selectionRevision.current !== previewSelectionRevision ||
              !hasSelection ||
              preview.isFetching
            )
              return;
            issueInFlight.current = true;
            issue.mutate({
              projectId,
              taskId,
              ...(selectedTaskIds === null ? {} : { taskIds: selectedTaskIds }),
              fingerprint: info.fingerprint,
              selectedAttachmentIds,
            });
          }}
        />
      )}
    </OrderPanel>
  );
}

function DraftOrder({
  snapshot,
  taskId,
  taskIds,
  selected,
  onSelection,
  locale,
  canIssue,
  busy,
  error,
  onRefresh,
  onIssue,
}: {
  snapshot: WorkOrderDocument;
  taskId: number;
  taskIds?: number[];
  selected: number[];
  onSelection: (ids: number[]) => void;
  locale: Locale;
  canIssue: boolean;
  busy: boolean;
  error?: string;
  onRefresh: () => void;
  onIssue: (selectedAttachmentIds: number[]) => void;
}) {
  const t = workOrderText(locale);
  const [readyDocument, setReadyDocument] = useState<WorkOrderDocument | null>(
    null
  );
  const scopedTasks =
    scopeWorkOrderDocument(snapshot, taskIds ?? taskId)?.tasks ?? [];
  const groups = scopedTasks.filter(
    task => !task.previousOrderNumber && task.attachments.length
  );
  const document = useMemo<WorkOrderDocument>(
    () => ({
      ...snapshot,
      displayTaskId: taskIds ? undefined : taskId,
      displayTaskIds: taskIds,
      tasks: snapshot.tasks.map(task => ({
        ...task,
        attachments:
          task.previousOrderNumber ||
          !scopedTasks.some(row => row.id === task.id)
            ? []
            : task.attachments.filter(file => selected.includes(file.id)),
      })),
    }),
    [selected, snapshot, taskId, taskIds]
  );
  const onReadyChange = useCallback(
    (ready: boolean) => {
      setReadyDocument(previous =>
        ready ? document : previous === document ? null : previous
      );
    },
    [document]
  );

  return (
    <>
      {groups.length > 0 && (
        <fieldset className="wo-attachments" disabled={busy}>
          <legend>{t("chooseAttachments")}</legend>
          <div className="wo-attachment-list">
            {groups.map(task => (
              <fieldset key={task.id} className="wo-attachment-group">
                <legend>{task.name}</legend>
                {task.attachments.map(file => (
                  <label key={file.id}>
                    <input
                      type="checkbox"
                      checked={selected.includes(file.id)}
                      onChange={event => {
                        const checked = event.currentTarget.checked;
                        onSelection(
                          checked
                            ? [...selected, file.id]
                            : selected.filter(id => id !== file.id)
                        );
                      }}
                    />
                    <bdi>{file.fileName}</bdi>
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        </fieldset>
      )}
      <div className="wo-issue-controls">
        {error && (
          <p role="alert" className="wo-error">
            {error}
          </p>
        )}
        {canIssue ? (
          error ? (
            <button className="wo-button" type="button" onClick={onRefresh}>
              {t("refresh")}
            </button>
          ) : (
            <button
              className="wo-primary"
              type="button"
              disabled={readyDocument !== document || busy}
              onClick={() =>
                onIssue(
                  document.tasks.flatMap(task =>
                    task.attachments.map(file => file.id)
                  )
                )
              }
            >
              {t(
                busy
                  ? "issuing"
                  : snapshot.kind === "supplement"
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
        snapshot={document}
        locale={locale}
        taskId={taskIds ? undefined : taskId}
        taskIds={taskIds}
        onReadyChange={onReadyChange}
      />
    </>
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
