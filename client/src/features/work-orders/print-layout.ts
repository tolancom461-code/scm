import type { WorkOrderDocument, WorkOrderTask } from "@shared/work-orders";
import css from "./print-layout.css?inline";

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!
  );
const code = (value: string | null) =>
  `<bdi dir="ltr">${escape(value || "—")}</bdi>`;
const date = (value: string) =>
  code(value.slice(0, 10).split("-").reverse().join("/"));
function period(start: string | null, end: string | null) {
  if (start && end)
    return `<span class="period">${date(start)} إلى ${date(end)}</span>`;
  if (start) return `<span class="period">من ${date(start)}</span>`;
  if (end) return `<span class="period">حتى ${date(end)}</span>`;
  return "—";
}
const currency = (value: number | null) =>
  code(
    value === null
      ? "—"
      : value.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
  );

export function scopedAttachments(order: WorkOrderDocument) {
  return order.tasks
    .filter(t => !t.previousOrderNumber)
    .flatMap(task => task.attachments.map(file => ({ task, file })));
}

function requestLabel(task: WorkOrderTask, number: string) {
  const status = task.requestStatuses?.[number];
  const label =
    status === "draft" ? "مسودة" : status === "approved" ? "معتمد" : "";
  return code(number) + (label ? ` <small>(${label})</small>` : "");
}

function numberedTasks(order: WorkOrderDocument) {
  const remaining = new Map(order.tasks.map(task => [task.id, task]));
  const children = new Map<number | null, WorkOrderTask[]>();
  for (const task of order.tasks) {
    const siblings = children.get(task.parentId) ?? [];
    siblings.push(task);
    children.set(task.parentId, siblings);
  }
  const rows: { task: WorkOrderTask; number: string }[] = [];
  function append(task: WorkOrderTask, number: string) {
    if (!remaining.delete(task.id)) return;
    rows.push({ task, number });
    (children.get(task.id) ?? []).forEach((child, index) =>
      append(child, `${number}.${index + 1}`)
    );
  }
  let mainNumber = 0;
  const main = remaining.get(order.rootTaskId);
  if (main) append(main, String(++mainNumber));
  for (const task of remaining.values()) append(task, String(++mainNumber));
  return rows;
}

export function workOrderMarkup(order: WorkOrderDocument) {
  const isSupplement = order.kind === "supplement";
  const title = isSupplement ? "أمر تشغيل تكميلي" : "أمر تشغيل";
  const taskLabel =
    (order.displayTaskIds?.length ?? 0) > 1
      ? "المهام الرئيسية"
      : order.displayTaskId != null &&
          order.tasks.find(task => task.id === order.displayTaskId)?.parentId !=
            null
        ? "المهمة"
        : "المهمة الرئيسية";
  const rows = numberedTasks(order)
    .map(({ task, number }) => {
      const badge = task.previousOrderNumber
        ? '<small class="old">✓ سبق إصدارها</small>'
        : isSupplement
          ? '<small class="new">جديدة</small>'
          : "";
      return `<tr><td>${code(number)} ـ ${escape(task.name)} ${badge}</td>
      <td>${period(task.startDate, task.endDate)}</td>
      <td>${task.requestNumbers.map(n => requestLabel(task, n)).join("<br>") || "—"}</td></tr>`;
    })
    .join("");
  const dateOfIssue = order.issuedAt
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Riyadh",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }).format(new Date(order.issuedAt))
    : "";
  const files = scopedAttachments(order);
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
    <title>${escape(order.number || title)}</title><style>${css}</style></head>
    <body><main class="sheet">
    <div class="brand"><strong>PSCM | إدارة المشاريع</strong><span>${
      dateOfIssue ? "تاريخ الإصدار " + code(dateOfIssue) : "معاينة قبل الإصدار"
    }</span></div>
    <h1>${title}</h1><p class="english">${isSupplement ? "Supplementary Work Order" : "Work Order"}</p>
    <h2>${taskLabel} · ${escape(order.rootTaskName)}</h2>
    <table><colgroup><col style="width:20%"><col style="width:30%"><col style="width:20%"><col style="width:30%"></colgroup>
    <tbody><tr><th>${isSupplement ? "رقم أمر التشغيل التكميلي" : "رقم أمر التشغيل"}</th><td>${code(order.number)}</td>
    <th>المشروع</th><td>${escape(order.projectName)}<br>${code(order.projectNumber)}</td></tr>
    <tr><th>الفترة المخططة</th><td>${period(order.startDate, order.endDate)}</td>
    <th>حالة الأمر</th><td>${order.number ? "صادر" : "معاينة قبل الإصدار"}</td></tr>
    <tr><th>مُعدّ الأمر</th><td colspan="${isSupplement ? 1 : 3}">${escape(order.issuedBy || "—")}</td>
    ${isSupplement ? `<th>الأمر الأصلي</th><td>${code(order.originalNumber)}</td>` : ""}</tr></tbody></table>
    <h2>${isSupplement ? "نطاق أمر التشغيل التكميلي" : "نطاق أمر التشغيل"}</h2><table class="summary"><colgroup><col style="width:46%">
    <col style="width:30%"><col style="width:24%"></colgroup>
    <thead><tr><th>المهمة</th><th>الفترة المخططة</th><th>رقم طلب مواد</th></tr></thead>
    <tbody>${rows}</tbody></table>
    ${files.length ? '<h2>مرفقات المهام</h2><section class="photos"></section>' : ""}
    <section class="signatures"><h2>التوقيعات</h2><div class="signature-grid">
    ${["إعداد الأمر", "اعتماد الأمر", "استلام التكليف"]
      .map(
        role =>
          `<div><strong>${role}</strong>الاسم: ........................<br>التوقيع والتاريخ: ................</div>`
      )
      .join("")}
    </div></section></main></body></html>`;
}

interface Slice {
  task: WorkOrderTask;
  start: number;
  end: number;
}
function materialRows({ task, start, end }: Slice) {
  const items = task.materials.slice(start, end);
  const commonRequest =
    task.requestNumbers.length === 1 ? task.requestNumbers[0] : null;
  const rows = items
    .map(
      (m, i) => `<tr>${
        i === 0
          ? `<td class="task" rowspan="${items.length}">
    <strong>${escape(task.name)}</strong>${start ? "<small>استكمال مواد المهمة</small>" : ""}
    <small>${period(task.startDate, task.endDate)}</small>
    ${commonRequest ? `<small>رقم طلب مواد ${code(commonRequest)}</small>` : ""}</td>`
          : ""
      }
    <td class="item">${escape(m.itemName)}${commonRequest ? "" : `<small>${code(m.requestNumber)}</small>`}</td>
    <td>${code(m.quantity)}</td><td>${escape(m.unit)}</td><td>${date(m.needDate)}</td>
    <td>${currency(m.unitCost)}</td><td>${currency(m.totalCost)}</td></tr>`
    )
    .join("");
  return (
    rows +
    (end === task.materials.length
      ? `<tr class="subtotal"><th colspan="6">
    تكلفة مواد المهمة · ${escape(task.name)}</th><td>${currency(task.totalCost)}</td></tr>`
      : "")
  );
}

// Measure the final A4 layout in its own document. Only split a single task when
// it exceeds an empty page; keep its subtotal with the last material.
export function paginateMaterials(doc: Document, order: WorkOrderDocument) {
  const tasks = order.tasks.filter(
    t => !t.previousOrderNumber && t.materials.length
  );
  if (!tasks.length) return;
  const maxHeight = (276 * 96) / 25.4;
  let current: Slice[] = [];
  let appendixPage = 1;
  const createPage = () => {
    const node = doc.createElement("section");
    node.className = "sheet";
    node.innerHTML = `<div class="brand"><strong>PSCM | إدارة المشاريع</strong>${code(order.number)}</div>
      <h2>ملحق المواد المطلوبة والتكاليف</h2><p class="note">${escape(order.rootTaskName)} · المبالغ بالريال السعودي</p>
      <table class="materials"><colgroup>${[27, 24, 7, 8, 12, 10, 12].map(n => `<col style="width:${n}%">`).join("")}</colgroup>
      <thead><tr>${["المهمة", "المادة المطلوبة", "الكمية", "الوحدة", "تاريخ الاحتياج", "تكلفة الوحدة", "إجمالي الصنف"].map(t => `<th>${t}</th>`).join("")}</tr></thead>
      <tbody></tbody></table><p class="page-end">ملحق ${code(order.number)} · صفحة الملحق ${appendixPage++}</p>`;
    doc.body.append(node);
    return node;
  };
  let sheet = createPage();
  const paint = (slices: Slice[], total: boolean) => {
    sheet.querySelector("tbody")!.innerHTML =
      slices.map(materialRows).join("") +
      (total
        ? `<tr class="overall"><th colspan="6">التكلفة الإجمالية لمواد الأمر (ر.س.)</th>
        <td>${currency(order.totalCost)}</td></tr>`
        : "");
    return sheet.getBoundingClientRect().height <= maxHeight;
  };
  const advance = () => {
    paint(current, false);
    current = [];
    sheet = createPage();
  };
  for (const task of tasks) {
    const end = task.materials.length;
    const full = { task, start: 0, end };
    const finalTask = task === tasks[tasks.length - 1];
    if (current.length && !paint([...current, full], finalTask)) advance();
    if (paint([...current, full], finalTask)) {
      current.push(full);
      continue;
    }
    let start = 0;
    while (start < end) {
      let low = start + 1,
        high = end,
        best = low;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (paint([{ task, start, end: mid }], finalTask && mid === end)) {
          best = mid;
          low = mid + 1;
        } else high = mid - 1;
      }
      current = [{ task, start, end: best }];
      start = best;
      if (start < end) advance();
    }
  }
  paint(current, true);
}
