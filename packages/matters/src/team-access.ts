import { prisma, type Prisma } from "@weatherly/db";
import { HttpError, type Principal } from "@weatherly/platform";

/** Checked from the current roster on every read; never trust a client/session flag. */
export async function requireTeamLeader(
  actor: Principal,
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  if (
    actor.role !== "agent" ||
    !(await db.rosterAgent.findFirst({
      where: {
        userId: actor.id,
        business: "hto",
        archivedAt: null,
        teamLeaderView: true,
      },
      select: { id: true },
    }))
  )
    throw new HttpError(
      403,
      "TEAM_ACCESS_DENIED",
      "You don't have access to this page.",
    );
}
