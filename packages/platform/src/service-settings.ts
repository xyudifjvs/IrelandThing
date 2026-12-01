import { prisma, type Prisma } from "@weatherly/db";
import { HttpError } from "./index";
export const defaultServiceSettings = {
  id: "default",
  offerClosingGifts: false,
  weatherlyBusinessEmail: "ireland@weatherlytc.com",
  htoBusinessEmail: "office@hometeamohio.com",
  revision: 1,
};
export async function serviceSettings(
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return (
    (await db.serviceSettings.findUnique({ where: { id: "default" } })) ??
    defaultServiceSettings
  );
}
export async function assertClosingGiftsOffered(
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  if (!(await serviceSettings(db)).offerClosingGifts)
    throw new HttpError(
      409,
      "GIFTS_NOT_OFFERED",
      "Closing gifts are not currently offered.",
    );
}
/** Work on a copy: saved drafts and historical receipts retain their original answers. */
export function intakeWithoutGifts(payload: Record<string, unknown>) {
  const copy = structuredClone(payload);
  copy.gift = { requested: false };
  const reference = copy.referenceIntake as
    { fields?: Record<string, unknown> } | undefined;
  if (reference?.fields)
    for (const key of ["gift", "tier", "giftOpt", "giftAgree"])
      delete reference.fields[key];
  return copy;
}
