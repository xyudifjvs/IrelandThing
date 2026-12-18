import { describe, expect, it } from "vitest";
import { extractDocument } from "../src/formats";

const text = (x: number, y: number, value: string, size = 11) =>
  `BT /F1 ${size} Tf ${x} ${y} Td (${value}) Tj ET`;
const stream = (value: string, extra = "") =>
  `<< ${extra} /Length ${Buffer.byteLength(value)} >>\nstream\n${value}\nendstream`;

// Real PDF streams in paint order. An e-signature service paints values long
// after the original numbered lines, often a few points off their baselines.
function form(pages: string[][], widgets: string[] = [], images = false) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  if (images)
    objects.push(
      stream(
        "abcdefabcdef",
        "/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8",
      ),
      stream(
        "q 34 0 0 36 0 0 cm /Mark Do Q",
        "/Type /XObject /Subtype /Form /Matrix [1 0 0 1 8 2] /BBox [0 0 34 36] /Resources << /XObject << /Mark 4 0 R >> >>",
      ),
    );
  const xobjects = images ? "/XObject << /Stamp 5 0 R /Mark 4 0 R >>" : "";
  const children = [];
  for (const [index, page] of pages.entries()) {
    const contents = objects.push(stream(page.join("\n")));
    const annotations =
      index === 0 ? widgets.map((widget) => `${objects.push(widget)} 0 R`) : [];
    const id = objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> ${xobjects} >> /Contents ${contents} 0 R /Annots [${annotations.join(" ")}] >>`,
    );
    children.push(`${id} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${children.join(" ")}] /Count ${pages.length} >>`;
  let source = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = Buffer.byteLength(source);
    source += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  const start = Buffer.byteLength(source);
  return Buffer.from(
    source +
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${start}\n%%EOF`,
  );
}

describe("signed PDF layout", () => {
  it("distinguishes localized images at paired initial blanks without treating a logo or several overlays as a choice", async () => {
    const bytes = form(
      [
        [
          text(
            54,
            680,
            "Buyer ____ /____ (insert initials here) has delivered OR ____ /____ shall deliver",
          ),
          text(54, 643, "____ /____ First alternative"),
          text(54, 616, "____ /____ Second alternative"),
          text(54, 590, "____ /____ Ambiguous"),
          text(54, 560, "____ /____ No mark"),
          "q 1 0 0 1 80 665 cm /Stamp Do Q",
          "q 1 0 0 1 48 601 cm /Stamp Do Q",
          "q 34 0 0 36 56 577 cm /Mark Do Q",
          "q 34 0 0 36 58 576 cm /Mark Do Q",
          "q 34 0 0 36 440 547 cm /Mark Do Q",
          "q 440 0 0 100 56 510 cm /Mark Do Q",
        ],
      ],
      [],
      true,
    );
    const { text: result } = await extractDocument(bytes, "application/pdf");
    expect(result.match(/\[image mark\]/g)).toHaveLength(2);
    expect(result).toContain(
      "Buyer ____ [image mark] /____ (insert initials here) has delivered OR ____ /____ shall deliver",
    );
    expect(result).toContain("____ /____ First alternative");
    expect(result).toContain("____ [image mark] /____ Second alternative");
  });

  it("reads static text and distant overlays by printed position, pinning each page without modifying the original", async () => {
    const bytes = form([
      [
        text(20, 670, "735", 9),
        text(
          54,
          670,
          "1 Closing: Transaction to be closed, on or before __________________ unless extended by agreement.",
        ),
        text(20, 657, "736", 9),
        text(54, 657, "An extension requires written consent."),
        text(20, 644, "737", 9),
        text(
          54,
          644,
          "2 Verification of condition: Buyer may inspect the home within _____ calendar days before closing.",
        ),
        text(54, 631, "Remedies: _____ calendar days."),
        text(
          54,
          618,
          "3 Buyer must deposit $_____________ within _____ calendar days after final acceptance.",
        ),
        ...Array.from({ length: 22 }, (_, i) =>
          text(
            54,
            600 - i * 13,
            "Additional boilerplate that precedes the second layer.",
          ),
        ),
        text(282, 619, "5", 10),
        text(166.5, 619, "4,500.00", 10),
        text(294, 671, "05/14/2027", 10),
        text(358, 646, "2", 10),
      ],
      [
        text(54, 580, "Buyer signature"),
        text(300, 580, "Seller signature"),
        text(54, 540, "Date: __________________"),
        text(300, 540, "Date: __________________"),
        text(326, 540, "04/17/2027", 10),
        text(82, 543, "04/18/2027", 10),
        text(312, 560, "Verified 04/17/27 8:30 PM", 9),
        text(55, 560, "Signed by: Example Buyer", 9),
      ],
    ]);
    const before = Buffer.from(bytes);
    const result = await extractDocument(bytes, "application/pdf");
    expect(bytes.equals(before)).toBe(true);
    expect(result.status).toBe("complete");
    expect(result.pages).toMatchObject([
      { page: 1, layoutVersion: 1 },
      { page: 2, layoutVersion: 1 },
    ]);
    const first = result.pages[0].text.replace(/\s+/g, " ");
    expect(first).toContain("closed, on or before 05/14/2027 unless extended");
    expect(first).toContain("within 2 calendar days before closing.");
    expect(first).toContain("Remedies: _____ calendar days.");
    expect(first).toContain(
      "deposit $4,500.00 within 5 calendar days after final acceptance.",
    );
    expect(first).not.toContain("04/18/2027");
    expect(result.pages[1].text.replace(/\s+/g, " ")).toEqual(
      "Buyer signature Seller signature Signed by: Example Buyer Verified 04/17/27 8:30 PM Date: 04/18/2027 Date: 04/17/2027",
    );
  });

  it("separates dates and day counts even when the printed blank touches the surrounding text", async () => {
    const bytes = form([
      [
        text(
          54,
          710,
          "Closing on or before___________ unless mutually changed in writing.",
          10,
        ),
        text(
          54,
          696,
          "Buyer to deliver the inspection request to Seller within_________calendar days.",
          10,
        ),
        text(293, 698, "5", 10),
        text(146, 712, "05/12/2027", 10),
      ],
    ]);
    const result = await extractDocument(bytes, "application/pdf");
    expect(result.text).toContain("on or before 05/12/2027 unless");
    expect(result.text).toContain("within 5 calendar days.");
  });

  it("keeps visible text widgets on their rows, excluding hidden, no-view and password fields", async () => {
    const widget = (y: number, value: string, flags = 4, fieldFlags = 0) =>
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T (field${y}) /Rect [120 ${y - 4} 198 ${y + 10}] /F ${flags} /Ff ${fieldFlags} /V (${value}) /DA (/F1 10 Tf 0 g) >>`;
    const bytes = form(
      [
        [
          text(54, 600, "Received:"),
          text(54, 580, "All other terms unchanged."),
        ],
      ],
      [
        widget(600, "06 / 21 / 2028"),
        widget(553, "hidden", 2),
        widget(530, "not_visible", 32),
        widget(510, "password", 4, 8192),
        widget(-400, "off_page"),
      ],
    );
    const result = await extractDocument(bytes, "application/pdf");
    expect(result.text.replace(/\s+/g, " ")).toEqual(
      "Received: 06 / 21 / 2028 All other terms unchanged.",
    );
  });

  it("keeps text-free pages empty and requests OCR rather than treating page counters as evidence", async () => {
    const result = await extractDocument(
      form([["10 10 20 20 re f"], []]),
      "application/pdf",
    );
    expect(result.status).toBe("needs_ocr");
    expect(result.pages).toMatchObject([
      { page: 1, text: "" },
      { page: 2, text: "" },
    ]);
  });

  it("keeps the original page-count limit", async () => {
    await expect(
      extractDocument(
        form(Array.from({ length: 251 }, () => [])),
        "application/pdf",
      ),
    ).rejects.toMatchObject({ code: "TOO_MANY_PAGES" });
  });
});
