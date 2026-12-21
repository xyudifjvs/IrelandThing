import { emailLink, type PortalFile } from "./portal-model";
import s from "../_components/portal.module.css";

export function coordinatorContactEmail(
  _file: Pick<PortalFile, "business" | "businessEmail" | "coordinatorEmail">,
) {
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
