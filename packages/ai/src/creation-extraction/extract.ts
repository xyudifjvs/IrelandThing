import { HttpError } from "@weatherly/platform";
import { generateStructured } from "../gateway";
import { restoreLineNumbers } from "./evidence";
import { creationRuntimePrompt } from "./prompt";
import { normalizeCreationProposal } from "./proposal";
import {
  creationResponseSchema,
  creationResponseInstructions,
  decodeCreationResponse,
} from "./response";
import type { CreationSources } from "./source-bundle";

export async function extractCreationProposal(
  sources: CreationSources | null,
  {
    signal,
    generate = generateStructured,
  }: {
    signal?: AbortSignal;
    generate?: typeof generateStructured;
  } = {},
) {
  if (!sources)
    return { status: "unavailable", reason: "source_unavailable" } as const;
  // Short, packet-local aliases avoid transcription errors on long opaque
  // identifiers. Restore the exact pinned IDs before persisting any evidence.
  const packet = {
    documents: sources.documents.map(({ pages }, index) => ({
      documentId: "D" + (index + 1),
      versionId: "V" + (index + 1),
      pages,
    })),
  };
  const ids = new Map(
    packet.documents.map(({ versionId }, i) => [
      versionId,
      sources.documents[i].versionId,
    ]),
  );
  const budget = AbortSignal.timeout(60000);
  const deadline = signal ? AbortSignal.any([signal, budget]) : budget;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (deadline.aborted)
      return { status: "unavailable", reason: "interrupted" } as const;
    try {
      const result = await generate({
        purpose: "document_extraction",
        instructions: `${creationRuntimePrompt}\n\n${creationResponseInstructions}`,
        data: packet,
        schema: creationResponseSchema,
        signal: deadline,
      });
      if (deadline.aborted)
        return { status: "unavailable", reason: "interrupted" } as const;
      const answer = creationResponseSchema.parse(result.data);
      for (const { evidence } of [...answer.facts, ...answer.dates]) {
        const savedId = ids.get(evidence.versionId);
        if (savedId) {
          evidence.versionId = savedId;
          const page = sources.documents
            .find((d) => d.versionId === savedId)
            ?.pages.find((p) => p.page === evidence.page);
          if (page)
            evidence.quote = restoreLineNumbers(page.text, evidence.quote);
        }
      }
      return {
        status: "proposed",
        proposal: normalizeCreationProposal(
          decodeCreationResponse(answer),
          sources,
        ),
        model: result.model,
        provider: result.provider,
      } as const;
    } catch (error) {
      if (deadline.aborted)
        return { status: "unavailable", reason: "interrupted" } as const;
      const invalid =
        error instanceof HttpError &&
        ["AI_INVALID_RESULT", "AI_EMPTY_RESULT"].includes(error.code);
      if (!invalid)
        return {
          status: "unavailable",
          reason: "provider_unavailable",
        } as const;
    }
  }
  return { status: "unavailable", reason: "invalid_response" } as const;
}
