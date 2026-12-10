import { useState } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/Modal";
import { trpc } from "@/lib/trpc";
import type { Locale } from "@/lib/i18n";
import { crewSelection, type TaskWorkCrew } from "@shared/work-crews";
import { WorkCrewPicker } from "./WorkCrewPicker";

export function WorkCrewDialog({
  projectId,
  taskId,
  locale,
  close,
  saved,
}: {
  projectId: number;
  taskId: number;
  locale: Locale;
  close: () => void;
  saved: () => void;
}) {
  const detail = trpc.projectManagement.detail.useQuery(
    { id: projectId },
    { staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false }
  );
  // Wait for the fresh read after the Gantt save queue has drained; a cached
  // project detail may still contain the task's previous edit version.
  const task =
    detail.isFetchedAfterMount && !detail.isError
      ? detail.data?.tasks.find(task => task.id === taskId)
      : undefined;
  if (task)
    return (
      <CrewForm
        key={taskId}
        projectId={projectId}
        task={task}
        locale={locale}
        close={close}
        saved={saved}
      />
    );
  return (
    <Modal title="CMMS" close={close}>
      <p role="status">
        {detail.error?.message ??
          (detail.isPending || detail.isFetching
            ? "…"
            : "المهمة غير متاحة / Task unavailable")}
      </p>
      {detail.isError && (
        <button type="button" onClick={() => void detail.refetch()}>
          {locale === "ar"
            ? "إعادة المحاولة"
            : locale === "en"
              ? "Retry"
              : "دوبارہ کوشش کریں"}
        </button>
      )}
    </Modal>
  );
}
function CrewForm({
  projectId,
  task,
  locale,
  close,
  saved,
}: {
  projectId: number;
  task: {
    id: number;
    name: string;
    version: number;
    workCrews: TaskWorkCrew[] | null;
  };
  locale: Locale;
  close: () => void;
  saved: () => void;
}) {
  const [value, setValue] = useState(() => crewSelection(task.workCrews));
  const [version] = useState(task.version);
  const [snapshots] = useState(task.workCrews);
  const t = (ar: string, en: string, ur: string) =>
    locale === "ar" ? ar : locale === "en" ? en : ur;
  const mutation = trpc.projectManagement.saveTaskWorkCrews.useMutation({
    onSuccess: () => {
      toast.success(
        t("تم حفظ فرق العمل", "Work teams saved", "ٹیمیں محفوظ ہو گئیں")
      );
      saved();
    },
    onError: error => toast.error(error.message),
  });
  return (
    <Modal
      title={task.name}
      close={() => {
        if (!mutation.isPending) close();
      }}
      closeDisabled={mutation.isPending}
    >
      <form
        className="pm-form"
        onSubmit={event => {
          event.preventDefault();
          if (
            !mutation.isPending &&
            !value.some(team => !team.memberIds.length)
          )
            mutation.mutate({
              key: crypto.randomUUID(),
              projectId,
              taskId: task.id,
              version,
              workCrews: value,
            });
        }}
      >
        <WorkCrewPicker
          value={value}
          snapshots={snapshots}
          onChange={setValue}
          disabled={mutation.isPending}
          canEdit
          locale={locale}
        />
        <button
          className="primary"
          disabled={
            mutation.isPending || value.some(team => !team.memberIds.length)
          }
        >
          {mutation.isPending
            ? t("جاري الحفظ…", "Saving…", "محفوظ ہو رہا ہے…")
            : t("حفظ", "Save", "محفوظ کریں")}
        </button>
      </form>
    </Modal>
  );
}
