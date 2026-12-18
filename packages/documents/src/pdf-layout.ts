import {
  AnnotationMode,
  getDocument,
  OPS,
  Util,
  VerbosityLevel,
  type PDFPageProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { HttpError } from "@weatherly/platform";

type Run = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

// The form and each signer may have been painted in separate passes. Never
// assume a later text object belongs at the bottom of the page.
async function pageRuns(page: PDFPageProxy) {
  const view = page.getViewport({ scale: 1 });
  const runs: Run[] = [];
  const { items } = await page.getTextContent();
  for (const item of items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const [x, y] = view.convertToViewportPoint(
      item.transform[4],
      item.transform[5],
    );
    runs.push({
      text: item.str,
      x,
      y,
      width: item.width * view.scale,
      height: item.height * view.scale,
    });
  }

  // Non-flattened AcroForms may store values only in widget appearances.
  // Ignore hidden/private fields and inconsistent display vs logical values.
  for (const a of await page.getAnnotations({ intent: "display" })) {
    if (
      a.subtype !== "Widget" ||
      a.fieldType !== "Tx" ||
      a.hidden ||
      a.password ||
      a.annotationFlags & (1 | 2 | 32) ||
      typeof a.fieldValue !== "string" ||
      !a.fieldValue.trim() ||
      !Array.isArray(a.rect) ||
      a.rect.length !== 4
    )
      continue;
    const text = a.fieldValue.trim();
    if (a.hasAppearance && a.textContent?.join(" ").trim() !== text) continue;
    const [left, top, right, bottom] = view.convertToViewportRectangle(a.rect);
    if (
      left === right ||
      top === bottom ||
      Math.max(left, right) < 0 ||
      Math.min(left, right) > view.width ||
      Math.max(top, bottom) < 0 ||
      Math.min(top, bottom) > view.height
    )
      continue;
    const height =
      a.defaultAppearanceData?.fontSize || Math.min(12, Math.abs(bottom - top));
    runs.push({
      text,
      x: Math.min(left, right),
      y: (top + bottom) / 2 + height * 0.35,
      width: Math.abs(right - left),
      height,
    });
  }
  return runs;
}

// PDF.js can return "within ____ days" as one run, and "2" as another.
// Split only at printed fill lines. Approximate their extents within the
// measured run, accounting for narrow glyphs in proportional fonts.
function splitBlanks(run: Run): (Run & { parent?: Run })[] {
  if (!run.text.includes("__")) return [run];
  const parts = run.text.split(/(_{2,})/).filter(Boolean);
  const weights = parts.map((part) => {
    let width = 0;
    for (const ch of part) {
      width += /[.,:;! ilI'|]/.test(ch)
        ? 0.25
        : /[mwMW@]/.test(ch)
          ? 0.85
          : 0.55;
    }
    return width;
  });
  const scale = run.width / weights.reduce((a, b) => a + b);
  let x = run.x;
  return parts.map((text, i) => {
    const width = weights[i] * scale;
    const part = { ...run, text, x, width, parent: run };
    x += width;
    return part;
  });
}

// Small signature-service stamps are images with no text. Report only a
// spatial match to an initials blank, never the contents or a signature claim.
async function markImages(page: PDFPageProxy, parts: Run[][]) {
  const blanks = parts
    .flat()
    .filter(
      (part) =>
        /^_{2,12}$/.test(part.text) && part.width >= 10 && part.width <= 75,
    );
  if (!blanks.length) return;
  const { fnArray, argsArray } = await page.getOperatorList({
    annotationMode: AnnotationMode.DISABLE,
  });
  let matrix: number[] = page.getViewport({ scale: 1 }).transform;
  const stack: number[][] = [];
  const counts = new Map<Run, number>();
  for (const [i, op] of fnArray.entries()) {
    const args = argsArray[i];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (op === OPS.paintFormXObjectBegin && args[0])
        matrix = Util.transform(matrix, args[0]);
    } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) {
      matrix = stack.pop() ?? matrix;
    } else if (op === OPS.transform) {
      matrix = Util.transform(matrix, args);
    } else if (op === OPS.paintImageXObject) {
      const [a, b, c, d, x, y] = matrix;
      const w = Math.abs(a),
        h = Math.abs(d);
      // Ignore page scans, broad signature blocks and rotated artwork.
      if (
        Math.abs(b) > 0.1 ||
        Math.abs(c) > 0.1 ||
        w < 18 ||
        w > 48 ||
        h < 18 ||
        h > 48 ||
        w / h < 0.7 ||
        w / h > 1.4
      )
        continue;
      const left = Math.min(x, x + a);
      const center = y + d / 2;
      // An image must align with exactly one underline's left edge and
      // straddle the baseline, including paired "____ /____" alternatives.
      const matches = blanks.filter(
        (blank) =>
          Math.abs(blank.x - left) <= 10 &&
          Math.abs(blank.y - blank.height * 0.4 - center) <= 5,
      );
      for (const blank of matches) {
        counts.set(blank, (counts.get(blank) ?? 0) + matches.length);
      }
    }
  }
  for (const [blank, count] of counts)
    if (count === 1) blank.text += " [image mark] ";
}

function lineText(parts: (Run & { parent?: Run })[]) {
  let output = "";
  let previous: (typeof parts)[number] | undefined;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part.text.trim()) continue;
    const next = parts[i + 1];
    // Suppress only the underline beneath a value. Unfilled blanks matter
    // (e.g. a form can specify a default period when the box is left empty).
    if (
      /^_{2,}$/.test(part.text) &&
      ((previous && previous.x + previous.width > part.x + 0.5) ||
        (part.parent &&
          i >= 2 &&
          parts[i - 2].parent === part.parent &&
          !previous?.parent) ||
        (next && next.x < part.x + part.width - 0.5))
    )
      continue;
    if (previous) {
      const gap = part.x - (previous.x + previous.width);
      // A number flush against the label ("before___") still starts a
      // separate field. Preserve unbroken words made from adjacent runs.
      const fieldBoundary =
        previous.parent !== part.parent &&
        /[\p{L}\d:]$/u.test(previous.text) &&
        /^[\p{L}\d]/u.test(part.text);
      if (fieldBoundary || Math.abs(gap) > part.height * 0.12) output += " ";
    }
    output += part.text;
    previous = part;
  }
  return output.replace(/ +/g, " ").trim();
}

async function pageText(page: PDFPageProxy) {
  const runs = await pageRuns(page);
  const lines: Run[][] = [];
  for (const run of runs.sort((a, b) => a.y - b.y)) {
    const line = lines.at(-1);
    const first = line?.[0];
    // Compare against the first baseline rather than chaining offsets that
    // could join two adjoining lines of the form.
    if (
      line &&
      first &&
      run.y - first.y <= Math.min(5, Math.max(first.height, run.height) * 0.45)
    ) {
      line.push(run);
    } else {
      lines.push([run]);
    }
  }
  const rows = lines.map((line) =>
    line.flatMap(splitBlanks).sort((a, b) => a.x - b.x),
  );
  await markImages(page, rows);
  return rows.map(lineText).join("\n");
}

export async function extractPdf(bytes: Buffer) {
  const task = getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 250)
      throw new HttpError(
        413,
        "TOO_MANY_PAGES",
        "Split PDF files longer than 250 pages",
      );
    const pages = [];
    for (let page = 1; page <= doc.numPages; page++) {
      const pdfPage = await doc.getPage(page);
      try {
        const text = await pageText(pdfPage);
        pages.push({ page, text, layoutVersion: 1 });
      } finally {
        pdfPage.cleanup();
      }
    }
    const text = pages.map((p) => p.text).join("\n\n");
    return {
      text,
      pages,
      status: text.trim() ? "complete" : "needs_ocr",
      error: text.trim()
        ? null
        : "This scanned PDF has no extractable text; AI/OCR review must use the approved OpenRouter gateway",
    };
  } finally {
    await task.destroy();
  }
}
