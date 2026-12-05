import { prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  type Principal,
} from "@weatherly/platform";
import { z } from "zod";
import { lockRosterAgent } from "./roster-write";

const input = z.object({ body: z.string().trim().min(1).max(10000) }).strict();
const editInput = input
  .extend({ expectedRevision: z.number().int().positive() })
  .strict();
const deleteInput = z
  .object({ expectedRevision: z.number().int().positive() })
  .strict();
const selection = {
  id: true,
  body: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
} as const;

// Notes are visible only to their coordinator author, never through contact data.
export async function listRosterNotes(actor: Principal, rosterAgentId: string) {
  assertCoordinator(actor);
  return prisma.$transaction(async (tx) => {
    await lockRosterAgent(tx, rosterAgentId);
    return tx.rosterAgentNote.findMany({
      where: { rosterAgentId, authorId: actor.id },
      select: selection,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  });
}
export async function addRosterNote(
  actor: Principal,
  rosterAgentId: string,
  raw: unknown,
) {
  assertCoordinator(actor);
  const data = input.parse(raw);
  return prisma.$transaction(async (tx) => {
    await lockRosterAgent(tx, rosterAgentId);
    return tx.rosterAgentNote.create({
      data: { ...data, rosterAgentId, authorId: actor.id },
      select: selection,
    });
  });
}
export async function changeRosterNote(
  actor: Principal,
  rosterAgentId: string,
  id: string,
  raw: unknown,
  remove = false,
) {
  assertCoordinator(actor);
  const data = remove ? deleteInput.parse(raw) : editInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    await lockRosterAgent(tx, rosterAgentId);
    const where = { id, rosterAgentId, authorId: actor.id };
    const note = await tx.rosterAgentNote.findFirst({
      where,
      select: selection,
    });
    if (!note) throw new HttpError(404, "NOTE_NOT_FOUND", "Note not found.");
    if (note.revision !== data.expectedRevision)
      throw new HttpError(
        409,
        "REVISION_CONFLICT",
        "This note changed. Refresh and try again.",
      );
    if (remove) {
      await tx.rosterAgentNote.delete({ where: { id } });
      return { deleted: true };
    }
    return tx.rosterAgentNote.update({
      where: { id },
      data: {
        body: (data as z.infer<typeof editInput>).body,
        revision: { increment: 1 },
      },
      select: selection,
    });
  });
}
