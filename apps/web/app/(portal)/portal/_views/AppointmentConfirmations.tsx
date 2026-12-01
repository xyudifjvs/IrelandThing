import { emailLink } from "./portal-model";
import s from "../_components/portal.module.css";

export function AppointmentConfirmations({ email, business, hasCompliance = false }: { email?: string; business?: string; hasCompliance?: boolean }) {
  const address = email && emailLink(email) ? email : business === "hto" ? "office@hometeamohio.com" : "ireland@weatherlytc.com";
  return (
    <p className={s.appointmentConfirmations}>
      <strong>Appointment confirmations:</strong>{" "}
      {hasCompliance ? "Please forward any inspection, appraisal or walkthrough confirmations you receive to " : "Please forward any executed documents and inspection, appraisal or walkthrough confirmations to "}
      <a href={emailLink(address)!}>{address}</a> so I can keep everyone updated.
    </p>
  );
}
