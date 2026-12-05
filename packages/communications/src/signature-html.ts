import { Parser, parseDocument } from "htmlparser2";
import { isTag } from "domhandler";
import { validSignatureImage } from "./email-body";

const layoutTags = new Set(
  "table tbody thead tfoot tr td th caption colgroup col div p span img a br hr strong em b i u s ul ol li h1 h2 h3 h4 h5 h6 blockquote font center small sup sub mark".split(
    " ",
  ),
);
const activeTags = new Set(
  "script style iframe object embed applet svg math template noscript form input button select textarea option link meta base frame frameset video audio source plaintext xmp".split(
    " ",
  ),
);
function safeUrl(value: string, image = false) {
  const compact = value.replace(/[\u0000-\u0020\u007f]/g, "");
  if (image && validSignatureImage(compact)) return true;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(compact)) return true;
  return (
    /^https?:\/\//i.test(compact) ||
    (!image && /^(?:mailto:|tel:)/i.test(compact))
  );
}
function safeStyle(value: string) {
  const css = value
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\\(?:\r\n|[\n\r\f])/g, "")
    .replace(
      /\\([0-9a-f]{1,6})\s?|\\(.)/gi,
      (_all, hex: string, char: string) =>
        hex
          ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff))
          : char,
    )
    .replace(/[\u0000-\u0020\u007f]/g, "");
  if (
    /expression\(|javascript:|vbscript:|@import|behavior:|-moz-binding/i.test(
      css,
    )
  )
    return false;
  return [...css.matchAll(/url\(([^)]*)\)/gi)].every((match) =>
    safeUrl(match[1].replace(/^["']|["']$/g, ""), true),
  );
}

/** Remove active content by source ranges. Safe markup is never reserialized. */
function stripSignatureContent(source: string) {
  const removals: [number, number][] = [];
  const root = parseDocument(source, {
    withStartIndices: true,
    withEndIndices: true,
  });
  function visit(node: (typeof root.children)[number]) {
    if (!isTag(node)) return;
    if (activeTags.has(node.name)) {
      removals.push([
        node.startIndex!,
        (node.endIndex ?? source.length - 1) + 1,
      ]);
      return;
    }
    node.children.forEach(visit);
  }
  root.children.forEach(visit);
  const parser = new Parser({
    onattribute(name, value) {
      if (
        /^on/i.test(name) ||
        [
          "srcdoc",
          "srcset",
          "ping",
          "formaction",
          "action",
          "dynsrc",
          "lowsrc",
          "xmlns",
          "xlink:href",
          "is",
        ].includes(name) ||
        (["href", "src", "background"].includes(name) &&
          !safeUrl(value, name !== "href")) ||
        (name === "style" && !safeStyle(value))
      ) {
        // htmlparser2's attribute end points at the following whitespace or >.
        removals.push([parser.startIndex, parser.endIndex]);
      }
    },
    onopentag(name) {
      if (!layoutTags.has(name))
        removals.push([parser.startIndex, parser.endIndex + 1]);
    },
    onclosetag(name, implied) {
      if (!implied && !layoutTags.has(name))
        removals.push([parser.startIndex, parser.endIndex + 1]);
    },
    onprocessinginstruction() {
      removals.push([parser.startIndex, parser.endIndex + 1]);
    },
  });
  parser.end(source);
  const merged: [number, number][] = [];
  for (const [start, end] of removals.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  let result = source;
  for (const [start, end] of merged.reverse())
    result = result.slice(0, start) + result.slice(end);
  return result;
}

export function sanitizeSignatureHtml(source: string) {
  let safe = source;
  for (let pass = 0; pass < 8; pass++) {
    const next = stripSignatureContent(safe);
    if (next === safe) return safe;
    safe = next;
  }
  return "";
}

export const signatureBlockTag = "weatherly-signature";
export function signatureBlock(html: string) {
  return `<weatherly-signature data-source="${encodeURIComponent(sanitizeSignatureHtml(html))}"></weatherly-signature>`;
}
/** Opaque blocks prevent the ordinary rich-text sanitizer/editor flattening tables. */
export function protectSignatureBlocks(source: string) {
  let prefix = "WEATHERLY_SIGNATURE_SLOT_";
  while (source.includes(prefix)) prefix += "X";
  const blocks: { token: string; block: string; html: string }[] = [];
  const masked = source.replace(
    /<weatherly-signature\b[^>]*>[\s\S]*?<\/weatherly-signature\s*>/gi,
    (block) => {
      const node = parseDocument(block).children.find(isTag);
      let html = "";
      try {
        html = sanitizeSignatureHtml(
          decodeURIComponent(node?.attribs["data-source"] || ""),
        );
      } catch {
        /* Invalid blocks stay empty. */
      }
      const token = `${prefix}${blocks.length}_END`;
      blocks.push({ token, html, block: signatureBlock(html) });
      return token;
    },
  );
  return {
    masked,
    restoreText: (value: string) =>
      blocks.reduce(
        (value, item) =>
          value.replaceAll(item.token, () => signaturePlainText(item.html)),
        value,
      ),
    restore: (value: string, expand = false) =>
      blocks.reduce(
        (value, item) =>
          value.replaceAll(item.token, () => (expand ? item.html : item.block)),
        value,
      ),
  };
}
export function expandSignatureBlocks(source: string) {
  const parts = protectSignatureBlocks(source);
  return parts.restore(parts.masked, true);
}
export function hasSignatureBlocks(source: string) {
  return /<weatherly-signature\b/i.test(source);
}

export function signaturePlainText(source: string) {
  const root = parseDocument(
    sanitizeSignatureHtml(expandSignatureBlocks(source)),
  );
  const imageNames = new Set<string>();
  function text(node: (typeof root.children)[number]): string {
    if (!isTag(node)) return "data" in node ? node.data : "";
    if (node.name === "br") return "\n";
    if (node.name === "img") {
      const alt = node.attribs.alt?.trim() || "";
      if (!alt || imageNames.has(alt)) return "";
      imageNames.add(alt);
      return alt + "\n";
    }
    return (
      node.children.map(text).join("") +
      (["div", "p", "tr", "td", "li", "table"].includes(node.name) ? "\n" : "")
    );
  }
  return root.children
    .map(text)
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
