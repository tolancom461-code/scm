import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkOrderDocument } from "@shared/work-orders";
import { MainTaskSelection, WorkOrderDialog } from "./WorkOrderActions";
import { workOrderText } from "./work-order-copy";

// Exercise the dialog's query and event boundary without opening a native dialog.
const hooks = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as { current: unknown }[],
  stateIndex: 0,
  refIndex: 0,
}));
const rpc = vi.hoisted(() => ({
  preview: vi.fn(),
  mutation: vi.fn(),
  mutate: vi.fn(),
  reset: vi.fn(),
}));
vi.mock("react", async importOriginal => ({
  ...(await importOriginal<typeof React>()),
  useState(initial: unknown) {
    const index = hooks.stateIndex++;
    if (!(index in hooks.states)) hooks.states[index] = initial;
    return [
      hooks.states[index],
      (value: unknown) => (hooks.states[index] = value),
    ];
  },
  useRef(initial: unknown) {
    const index = hooks.refIndex++;
    return (hooks.refs[index] ??= { current: initial });
  },
  useEffect(effect: () => void) {
    effect();
  },
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      workOrders: {
        list: { invalidate: vi.fn() },
        preview: { invalidate: vi.fn() },
      },
    }),
    workOrders: {
      preview: { useQuery: rpc.preview },
      issue: { useMutation: rpc.mutation },
    },
  },
}));

const choices = [
  { id: 1, name: "Electrical", originalNumber: "WO-001" },
  { id: 8, name: "Mechanical", originalNumber: null },
  { id: 20, name: "Plumbing", originalNumber: "WO-002" },
];
const document: WorkOrderDocument = {
  number: null,
  issuedAt: null,
  issuedBy: "Engineer",
  kind: "original",
  originalNumber: null,
  projectId: 7,
  projectName: "Project",
  projectNumber: "PRJ-7",
  rootTaskId: 1,
  rootTaskName: "Electrical",
  startDate: null,
  endDate: null,
  tasks: [],
  totalCost: null,
};
const previewData = {
  existingId: null as number | null,
  fingerprint: "fingerprint-a",
  document,
  taskChoices: choices,
};

type Element = React.ReactElement<Record<string, unknown>>;
function children(element: Element): Element[] {
  return React.Children.toArray(
    element.props.children as React.ReactNode
  ).filter(React.isValidElement) as Element[];
}
function child(element: Element, name: string): Element | undefined {
  return children(element).find(
    node => typeof node.type === "function" && node.type.name === name
  );
}
function dialog(taskId = 1): Element {
  hooks.stateIndex = 0;
  hooks.refIndex = 0;
  const element = WorkOrderDialog({
    projectId: 7,
    taskId,
    locale: "en",
    permissions: ["pm.view", "pm.tasks.manage"],
    onClose: vi.fn(),
  });
  return (element.type as unknown as (props: unknown) => Element)(
    element.props
  );
}
function selector(panel: Element) {
  return child(panel, "MainTaskSelection")!.props as React.ComponentProps<
    typeof MainTaskSelection
  >;
}
function draft(panel: Element) {
  return child(panel, "DraftOrder")!.props as {
    taskId: number;
    taskIds?: number[];
    selected: number[];
    onSelection: (ids: number[]) => void;
    onIssue: (ids: number[]) => void;
  };
}
function preview(data: typeof previewData | undefined, fetching = false) {
  rpc.preview.mockReturnValue({
    data,
    isFetching: fetching,
    isError: false,
    refetch: vi.fn(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  hooks.states = [];
  hooks.refs = [];
  preview(previewData);
  rpc.mutation.mockReturnValue({
    isPending: false,
    error: null,
    mutate: rpc.mutate,
    reset: rpc.reset,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("main-task work-order selection", () => {
  it.each(["ar", "en", "ur"] as const)(
    "renders localized compact choices and existing references in %s",
    locale => {
      const markup = renderToStaticMarkup(
        React.createElement(MainTaskSelection, {
          choices,
          selected: [1],
          locale,
          busy: false,
          onSelection: vi.fn(),
        })
      );
      expect(markup).toContain(workOrderText(locale)("chooseMainTasks"));
      expect(markup).toContain(workOrderText(locale)("mainTasksHint"));
      expect(markup).toContain("Electrical");
      expect(markup).toContain("Mechanical");
      expect(markup).toContain("Plumbing");
      expect(markup).toContain("<bdi>WO-001</bdi>");
      expect(markup).toContain("<bdi>WO-002</bdi>");
      expect(markup).toContain(workOrderText(locale)("differentOriginals"));
    }
  );

  it("keeps canonical choice order and prevents mixing original families", () => {
    const onSelection = vi.fn();
    const group = MainTaskSelection({
      choices,
      selected: [8],
      locale: "en",
      busy: false,
      onSelection,
    }) as Element;
    const list = children(group).find(
      node => node.props.className === "wo-main-task-list"
    )!;
    const inputs = children(list).map(label => children(label)[0]);
    (inputs[0].props.onChange as React.ChangeEventHandler<HTMLInputElement>)({
      currentTarget: { checked: true },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(onSelection).toHaveBeenCalledWith([1, 8]);
    const selectedGroup = MainTaskSelection({
      choices,
      selected: [1, 8],
      locale: "en",
      busy: true,
      onSelection,
    }) as Element;
    expect(selectedGroup.props.disabled).toBe(true);
    const selectedList = children(selectedGroup).find(
      node => node.props.className === "wo-main-task-list"
    )!;
    expect(children(children(selectedList)[2])[0].props.disabled).toBe(true);
    expect(children(children(selectedList)[1])[0].props.disabled).toBe(false);
  });

  it("keeps choices visible for an existing main-task order and previews edits", () => {
    preview({ ...previewData, existingId: 11 });
    const saved = dialog();
    expect(selector(saved).selected).toEqual([1]);
    expect(child(saved, "SavedDocument")?.props).toMatchObject({
      id: 11,
      taskId: 1,
    });
    selector(saved).onSelection([1, 8]);
    preview({ ...previewData, fingerprint: "fingerprint-b" });
    const updated = dialog();
    expect(rpc.preview).toHaveBeenLastCalledWith(
      { projectId: 7, taskId: 1, taskIds: [1, 8] },
      expect.objectContaining({ enabled: true })
    );
    expect(draft(updated).taskIds).toEqual([1, 8]);
    draft(updated).onIssue([101]);
    draft(updated).onIssue([101]);
    expect(rpc.mutate).toHaveBeenCalledTimes(1);
    expect(rpc.mutate).toHaveBeenCalledWith({
      projectId: 7,
      taskId: 1,
      taskIds: [1, 8],
      fingerprint: "fingerprint-b",
      selectedAttachmentIds: [101],
    });
    selector(updated).onSelection([8]);
    expect(hooks.states[1]).toEqual([1, 8]);
  });

  it("preserves a clicked subtask alone without selecting its parent", () => {
    preview({ ...previewData, existingId: 11 });
    const saved = dialog(2);
    expect((saved.type as { name: string }).name).toBe("SavedWorkOrderDialog");
    expect(saved.props).toMatchObject({ id: 11, taskId: 2 });
    expect(saved.props.taskIds).toBeUndefined();
    expect(rpc.preview).toHaveBeenLastCalledWith(
      { projectId: 7, taskId: 2 },
      expect.anything()
    );
  });

  it("recovers from empty selection and blocks stale or loading issuance", () => {
    const initial = dialog();
    const staleIssue = draft(initial).onIssue;
    selector(initial).onSelection([]);
    staleIssue([]);
    expect(rpc.mutate).not.toHaveBeenCalled();
    preview(undefined);
    const empty = dialog();
    expect(selector(empty).selected).toEqual([]);
    expect(child(empty, "DraftOrder")).toBeUndefined();
    expect(rpc.preview).toHaveBeenLastCalledWith(
      { projectId: 7, taskId: 1, taskIds: [] },
      expect.objectContaining({ enabled: false })
    );
    const markup = renderToStaticMarkup(
      React.createElement(MainTaskSelection, selector(empty))
    );
    expect(markup).toContain('role="alert"');
    selector(empty).onSelection([8]);
    preview(undefined, true);
    const loading = dialog();
    expect(selector(loading).selected).toEqual([8]);
    expect(child(loading, "DraftOrder")).toBeUndefined();
    preview({ ...previewData, fingerprint: "fingerprint-c" });
    draft(dialog()).onIssue([]);
    expect(rpc.mutate).toHaveBeenCalledWith({
      projectId: 7,
      taskId: 1,
      taskIds: [8],
      fingerprint: "fingerprint-c",
      selectedAttachmentIds: [],
    });
  });

  it("resets attachment choices when the task selection or fingerprint changes", () => {
    draft(dialog()).onSelection([101]);
    expect(draft(dialog()).selected).toEqual([101]);
    preview({ ...previewData, fingerprint: "fingerprint-new" });
    expect(draft(dialog()).selected).toEqual([]);
    draft(dialog()).onSelection([108]);
    const panel = dialog();
    selector(panel).onSelection([8]);
    expect(draft(dialog()).selected).toEqual([]);
  });

  it("disables the selector while issuance is pending", () => {
    rpc.mutation.mockReturnValue({
      isPending: true,
      mutate: rpc.mutate,
      reset: rpc.reset,
    });
    expect(selector(dialog()).busy).toBe(true);
  });
});
