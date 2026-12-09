import type { Locale } from "@/lib/i18n";

const labels = {
  archive: [
    "أوامر تشغيل المشاريع",
    "Project work orders",
    "منصوبوں کے ورک آرڈرز",
  ],
  workOrder: ["أمر التشغيل", "Work order", "ورک آرڈر"],
  issue: ["إصدار أمر تشغيل", "Issue work order", "ورک آرڈر جاری کریں"],
  issueSupplement: [
    "إصدار أمر تكميلي",
    "Issue supplementary order",
    "ضمنی آرڈر جاری کریں",
  ],
  issuing: ["جارٍ إصدار الأمر…", "Issuing work order…", "آرڈر جاری ہو رہا ہے…"],
  preview: ["معاينة أمر التشغيل", "Work order preview", "ورک آرڈر کا پیش منظر"],
  chooseMainTasks: [
    "المهام الرئيسية المشمولة في الأمر",
    "Main tasks included in this order",
    "اس آرڈر میں شامل مرکزی کام",
  ],
  mainTasksHint: [
    "تُضمَّن المهام الفرعية المباشرة لكل مهمة رئيسية محددة.",
    "Each selected main task includes its direct subtasks.",
    "ہر منتخب مرکزی کام کے براہ راست ذیلی کام شامل ہوں گے۔",
  ],
  chooseAtLeastOneTask: [
    "حدد مهمة رئيسية واحدة على الأقل.",
    "Select at least one main task.",
    "کم از کم ایک مرکزی کام منتخب کریں۔",
  ],
  differentOriginals: [
    "لا يمكن جمع مهام من أوامر أصلية مختلفة. ألغِ التحديد الحالي لاختيار أمر أصلي آخر.",
    "Tasks from different original orders cannot be combined. Clear the current selection to choose another original order.",
    "مختلف اصل آرڈرز کے کام ایک ساتھ شامل نہیں ہو سکتے۔ دوسرا اصل آرڈر چننے کے لیے موجودہ انتخاب ہٹائیں۔",
  ],
  chooseAttachments: [
    "المرفقات التي تريد تضمينها في الأمر (اختياري)",
    "Attachments to include in this order (optional)",
    "اس آرڈر میں شامل کرنے کے لیے منسلک فائلیں (اختیاری)",
  ],
  refresh: ["تحديث المعاينة", "Refresh preview", "پیش منظر تازہ کریں"],
  close: ["إغلاق", "Close", "بند کریں"],
  open: ["فتح الأمر", "Open order", "آرڈر کھولیں"],
  retry: ["إعادة المحاولة", "Retry", "دوبارہ کوشش کریں"],
  loading: ["جارٍ التحميل…", "Loading…", "لوڈ ہو رہا ہے…"],
  number: ["رقم الأمر", "Order number", "آرڈر نمبر"],
  originalNumber: [
    "رقم الأمر الأصلي",
    "Original order number",
    "اصل آرڈر نمبر",
  ],
  project: ["المشروع", "Project", "منصوبہ"],
  task: ["المهمة", "Task", "کام"],
  kind: ["نوع الأمر", "Order type", "آرڈر کی قسم"],
  issuedAt: ["تاريخ الإصدار", "Issue date", "اجرا کی تاریخ"],
  original: ["أمر تشغيل", "Work order", "ورک آرڈر"],
  supplement: ["أمر تشغيل تكميلي", "Supplementary work order", "ضمنی ورک آرڈر"],
  all: ["الكل", "All", "سب"],
  search: [
    "بحث برقم الأمر أو المشروع أو اسم المهمة",
    "Search by order, project or task",
    "آرڈر، منصوبہ یا کام تلاش کریں",
  ],
  from: ["من تاريخ", "From date", "تاریخ سے"],
  to: ["إلى تاريخ", "To date", "تاریخ تک"],
  dateRange: [
    "حدد تاريخ نهاية يساوي تاريخ البداية أو يليه.",
    "Choose an end date on or after the start date.",
    "اختتامی تاریخ آغاز کی تاریخ یا اس کے بعد ہونی چاہیے۔",
  ],
  empty: [
    "لا توجد أوامر مطابقة.",
    "No matching work orders.",
    "کوئی مماثل ورک آرڈر نہیں۔",
  ],
  readOnly: [
    "عرض فقط. إصدار الأمر يتطلب صلاحية إدارة المهام.",
    "View only. Issuing requires task management permission.",
    "صرف دیکھنے کی اجازت ہے۔ اجرا کے لیے کاموں کا انتظام کرنے کی اجازت درکار ہے۔",
  ],
  previous: ["السابق", "Previous", "پچھلا"],
  next: ["التالي", "Next", "اگلا"],
} as const;

export function workOrderText(locale: Locale) {
  const index = locale === "ar" ? 0 : locale === "en" ? 1 : 2;
  return (key: keyof typeof labels) => labels[key][index];
}
