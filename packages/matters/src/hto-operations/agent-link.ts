import type { Prisma } from "@weatherly/db";

// Older files have the account FK without the newer direct roster FK. Both
// paths refer to the same roster record; never infer an assignment from a name.
export const htoAgentAccount = {
  name: true,
  rosterAgent: { select: { id: true, name: true } },
} satisfies Prisma.UserSelect;

type RosterLink = { id: string; name: string };
export function htoLinkedAgent(matter: {
  rosterAgent: RosterLink | null;
  agent: { rosterAgent: RosterLink | null } | null;
}) {
  return matter.rosterAgent ?? matter.agent?.rosterAgent ?? null;
}

export function htoAgentFilter(id: string): Prisma.MatterWhereInput {
  return {
    OR: [
      { agentRosterId: id },
      { agentRosterId: null, agent: { rosterAgent: { id } } },
    ],
  };
}
