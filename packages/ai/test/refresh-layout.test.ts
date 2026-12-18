import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { refreshLayouts } from "../src/creation-extraction/refresh-layout";
import { assembleCreationSources } from "../src/creation-extraction/source-bundle";
const bytes = Buffer.from("synthetic signed PDF");
const extractDocument = vi.hoisted(() => vi.fn());
vi.mock("@weatherly/documents", () => ({
  extractDocument,
  createObjectStore: vi.fn(),
}));
const source = () => ({
  documentId: "d",
  versionId: "v",
  objectKey: "private",
  checksum: createHash("sha256").update(bytes).digest("hex"),
  pages: [{ page: 1, text: "stale" }],
  processingStatus: "complete",
  document: { mimeType: "application/pdf" },
});
it("reconstructs legacy pages once per packet and never forwards storage data", async () => {
  const store = { get: vi.fn(async () => bytes) };
  const v = source();
  extractDocument.mockResolvedValue({
    status: "complete",
    pages: [{ page: 1, text: "closing 9/7/2027", layoutVersion: 1 }],
  });
  expect(await refreshLayouts([v], store)).toBe(true);
  expect(await refreshLayouts([v], store)).toBe(false);
  expect(store.get).toHaveBeenCalledTimes(1);
  expect(
    assembleCreationSources([{ documentId: "d", versionId: "v" }], [v]),
  ).toEqual({
    documents: [
      {
        documentId: "d",
        versionId: "v",
        pages: [{ page: 1, text: "closing 9/7/2027" }],
      },
    ],
  });
});
it("does not use corrupted sources or partial PDF results", async () => {
  await expect(
    refreshLayouts([source()], { get: async () => Buffer.from("wrong") }),
  ).rejects.toThrow("integrity");
  extractDocument.mockResolvedValue({ status: "complete", pages: [] });
  await expect(
    refreshLayouts([source()], { get: async () => bytes }),
  ).rejects.toThrow("reconstruct");
});
