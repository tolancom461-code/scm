import type {
  WorkOrderAttachment,
  WorkOrderDocument,
} from "@shared/work-orders";
import { scopedAttachments } from "./print-layout";

function drawingImage(buffer: ArrayBuffer, signal: AbortSignal): Promise<Blob> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(
      new URL("../project-management/dwg.worker.ts", import.meta.url),
      { type: "module" }
    );
    const close = () => {
      worker.terminate();
      clearTimeout(timeout);
      signal.removeEventListener("abort", fail);
    };
    const fail = () => {
      close();
      reject(new Error("تعذّر قراءة مرفق الرسم"));
    };
    const timeout = setTimeout(fail, 45000);
    worker.onmessage = ({ data }) => {
      if (typeof data?.svg !== "string") {
        fail();
        return;
      }
      close();
      resolve(new Blob([data.svg], { type: "image/svg+xml" }));
    };
    worker.onerror = fail;
    signal.addEventListener("abort", fail, { once: true });
    worker.postMessage(buffer, [buffer]);
  });
}

async function* pdfPages(bytes: ArrayBuffer, signal: AbortSignal) {
  const [pdf, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  signal.throwIfAborted();
  const loader = pdf.getDocument({
    data: new Uint8Array(bytes),
  });
  const cancel = () => {
    void loader.destroy();
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const documentPdf = await loader.promise;
    for (let pageIndex = 1; pageIndex <= documentPdf.numPages; pageIndex++) {
      signal.throwIfAborted();
      const page = await documentPdf.getPage(pageIndex);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: 1440 / Math.max(size.width, size.height),
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          value => (value ? resolve(value) : reject(new Error("PDF"))),
          "image/png"
        )
      );
      canvas.width = canvas.height = 0;
      page.cleanup();
      yield blob;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!signal.aborted) await loader.destroy();
  }
}

async function* attachmentImages(
  file: WorkOrderAttachment,
  signal: AbortSignal
) {
  const url = new URL(file.url, location.origin);
  if (
    url.origin !== location.origin ||
    !url.pathname.startsWith("/documents/files/")
  ) {
    throw new Error("مسار المرفق غير متاح");
  }
  const response = await fetch(url, { credentials: "same-origin", signal });
  if (!response.ok) throw new Error("تعذّر تحميل المرفق");
  const ext = file.fileName.split(".").pop()?.toLowerCase();
  if (ext === "pdf") {
    yield* pdfPages(await response.arrayBuffer(), signal);
    return;
  }
  if (ext === "dwg") {
    yield await drawingImage(await response.arrayBuffer(), signal);
    return;
  }
  const types: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
  };
  const type = types[ext ?? ""];
  if (!type) throw new Error("صيغة المرفق غير مدعومة للطباعة");
  yield (await response.blob()).slice(0, undefined, type);
}

export async function appendAttachments(
  doc: Document,
  order: WorkOrderDocument,
  signal: AbortSignal,
  urls: string[]
) {
  const container = doc.querySelector(".photos");
  if (!container) return;
  for (const { file, task } of scopedAttachments(order)) {
    let part = 0;
    try {
      for await (const blob of attachmentImages(file, signal)) {
        signal.throwIfAborted();
        const figure = doc.createElement("figure");
        const paper = /\.(pdf|dwg)$/i.test(file.fileName);
        if (paper) figure.className = "paper";
        const img = doc.createElement("img");
        const src = URL.createObjectURL(blob);
        urls.push(src);
        img.src = src;
        img.alt = file.fileName;
        await img.decode();
        signal.throwIfAborted();
        const caption = doc.createElement("figcaption");
        part++;
        caption.textContent = `${task.name} · ${file.fileName}${/\.pdf$/i.test(file.fileName) ? " · " + part : ""}`;
        figure.append(img, caption);
        container.append(figure);
      }
    } catch {
      signal.throwIfAborted();
      throw new Error(
        `تعذّر تجهيز المرفق «${file.fileName}» للمهمة «${task.name}».`
      );
    }
  }
}
