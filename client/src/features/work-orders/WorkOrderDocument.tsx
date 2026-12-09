import { useEffect, useMemo, useRef, useState } from "react";
import {
  scopeWorkOrderDocument,
  type WorkOrderDocument as Snapshot,
} from "@shared/work-orders";
import type { Locale } from "@/lib/i18n";
import { appendAttachments } from "./print-attachments";
import { paginateMaterials, workOrderMarkup } from "./print-layout";

export function WorkOrderDocument({
  snapshot,
  locale = "ar",
  taskId,
  taskIds,
  onReadyChange,
}: {
  snapshot: Snapshot;
  locale?: Locale;
  taskId?: number;
  taskIds?: number[];
  onReadyChange?: (ready: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState<Document | null>(null);
  const [prepared, setPrepared] = useState<{
    document: Document;
    snapshot: Snapshot;
  } | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const displaySnapshot = useMemo(
    () =>
      taskIds != null ||
      taskId != null ||
      snapshot.displayTaskIds != null ||
      snapshot.displayTaskId != null
        ? scopeWorkOrderDocument(snapshot, taskIds ?? taskId)
        : snapshot,
    [snapshot, taskId, taskIds]
  );
  const markup = useMemo(
    () => (displaySnapshot ? workOrderMarkup(displaySnapshot) : ""),
    [displaySnapshot]
  );
  const t = (ar: string, en: string, ur: string) =>
    locale === "en" ? en : locale === "ur" ? ur : ar;
  useEffect(() => {
    if (
      !loaded ||
      loaded !== frame.current?.contentDocument ||
      !displaySnapshot
    )
      return;
    const signalController = new AbortController();
    const urls: string[] = [];
    setPrepared(null);
    setError("");
    void (async () => {
      await loaded.fonts.ready;
      signalController.signal.throwIfAborted();
      paginateMaterials(loaded, displaySnapshot);
      await appendAttachments(
        loaded,
        displaySnapshot,
        signalController.signal,
        urls
      );
      if (!signalController.signal.aborted) {
        setPrepared({ document: loaded, snapshot: displaySnapshot });
      }
    })().catch((e: unknown) => {
      if (!signalController.signal.aborted)
        setError(
          e instanceof Error ? e.message : "تعذّر تجهيز أمر التشغيل للطباعة."
        );
    });
    return () => {
      signalController.abort();
      loaded.querySelector(".photos")?.replaceChildren();
      loaded.querySelectorAll("section.sheet").forEach(node => node.remove());
      urls.forEach(url => URL.revokeObjectURL(url));
    };
  }, [loaded, displaySnapshot, retry]);
  const ready =
    !!prepared &&
    prepared.snapshot === displaySnapshot &&
    prepared.document === loaded &&
    prepared.document === frame.current?.contentDocument;
  useEffect(() => {
    onReadyChange?.(ready);
    return () => onReadyChange?.(false);
  }, [ready, onReadyChange]);
  if (!displaySnapshot)
    return (
      <p role="alert">
        {t(
          "المهمة المختارة غير موجودة في نسخة أمر التشغيل.",
          "The selected task is not included in this work order.",
          "منتخب کام اس ورک آرڈر میں شامل نہیں ہے۔"
        )}
      </p>
    );
  return (
    <section
      aria-label={t(
        "نسخة أمر التشغيل",
        "Work order document",
        "ورک آرڈر دستاویز"
      )}
    >
      {snapshot.number && (
        <button
          type="button"
          disabled={!ready}
          onClick={() => {
            frame.current?.contentWindow?.focus();
            frame.current?.contentWindow?.print();
          }}
        >
          {t(
            "طباعة / حفظ PDF",
            "Print / Save PDF",
            "پرنٹ / پی ڈی ایف محفوظ کریں"
          )}
        </button>
      )}
      {error ? (
        <p role="alert">
          {error}{" "}
          <button type="button" onClick={() => setRetry(n => n + 1)}>
            {t("إعادة المحاولة", "Retry", "دوبارہ کوشش کریں")}
          </button>
        </p>
      ) : (
        !ready && (
          <p role="status">
            {t(
              "جارٍ تجهيز المستند…",
              "Preparing the document…",
              "دستاویز تیار ہو رہی ہے…"
            )}
          </p>
        )
      )}
      <iframe
        key={markup}
        ref={frame}
        title={t(
          "معاينة أمر التشغيل",
          "Work order preview",
          "ورک آرڈر کا پیش منظر"
        )}
        style={{
          display: "block",
          width: "100%",
          height: "min(70vh, 870px)",
          marginTop: 8,
          border: "1px solid #cdd5dc",
          borderRadius: 6,
        }}
        srcDoc={markup}
        onLoad={event => {
          const iframe = event.currentTarget;
          iframe.contentWindow?.scrollTo({ top: 0 });
          setLoaded(iframe.contentDocument);
        }}
      />
    </section>
  );
}
