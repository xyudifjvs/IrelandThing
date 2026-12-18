import { createHash } from "node:crypto";
import type { ObjectStore } from "@weatherly/documents";
import type { ExtractedVersion } from "./source-bundle";

type StoredSource = ExtractedVersion & {
  objectKey: string;
  checksum: string;
  document: { mimeType: string };
};

function currentLayout(pages: unknown) {
  return (
    Array.isArray(pages) &&
    pages.length > 0 &&
    pages.every((page) => page?.layoutVersion === 1)
  );
}

// Only receives rows already scoped to this open review and pinned version.
// Refresh legacy PDF text in memory, retaining the original file and prior proposals.
export async function refreshLayouts(
  versions: StoredSource[],
  store?: Pick<ObjectStore, "get">,
) {
  let refreshed = false;
  for (const version of versions) {
    if (
      version.document.mimeType !== "application/pdf" ||
      version.processingStatus !== "complete" ||
      currentLayout(version.pages)
    )
      continue;
    const { createObjectStore, extractDocument } =
      await import("@weatherly/documents");
    store ??= createObjectStore();
    const bytes = await store.get(version.objectKey);
    if (createHash("sha256").update(bytes).digest("hex") !== version.checksum)
      throw Error("Source integrity check failed");
    const fresh = await extractDocument(bytes, "application/pdf");
    if (
      fresh.status !== "complete" ||
      !currentLayout(fresh.pages) ||
      !Array.isArray(version.pages) ||
      fresh.pages.length !== version.pages.length
    )
      throw Error("Unable to reconstruct the pinned PDF");
    version.pages = fresh.pages;
    refreshed = true;
  }
  return refreshed;
}
