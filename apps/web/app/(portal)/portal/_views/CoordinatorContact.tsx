import { emailLink, type PortalFile } from "./portal-model";
import s from "../_components/portal.module.css";

export function coordinatorContactEmail(
  file: Pick<PortalFile, "business" | "businessEmail" | "coordinatorEmail">,
) {
  if (file.businessEmail && emailLink(file.businessEmail))
    return file.businessEmail;
  if (file.business === "hto") return "office@hometeamohio.com";
  if (file.coordinatorEmail && emailLink(file.coordinatorEmail))
    return file.coordinatorEmail;
  return "ireland@weatherlytc.com";
}

export function CoordinatorContact({ file }: { file: PortalFile }) {
  const address = coordinatorContactEmail(file);
  return (
    <section className={s.panel} aria-label="Your TC">
      <h2>Your TC</h2>
      <strong>Ireland Weatherly</strong>
      <p>Weatherly Transaction Co.</p>
      <a href={emailLink(address)!}>{address}</a>
    </section>
  );
}
