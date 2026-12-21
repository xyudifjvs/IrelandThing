import { emailLink } from "./portal-model";
import s from "../_components/portal.module.css";

export function AppointmentConfirmations({
  business,
  hasCompliance = false,
  packageCode,
}: {
  email?: string;
  business?: string;
  hasCompliance?: boolean;
  packageCode?: string;
}) {
  hasCompliance =
    business === "weatherly" ||
    (packageCode ? packageCode === "complete" : hasCompliance);
  const address = "ireland@weatherlytc.com";
  return (
    <div className={s.appointmentConfirmations}>
      <strong>
        {business === "weatherly"
          ? "Weatherly TC · Contract to Close + Compliance"
          : "Keep me in the loop:"}
      </strong>{" "}
      {hasCompliance
        ? "Please forward all inspection, appraisal and walkthrough confirmations (including ShowingTime approvals) to "
        : "Please forward all newly executed transaction documents, as well as any inspection, appraisal or walkthrough confirmations (including ShowingTime approvals), to "}
      <a href={emailLink(address)!}>{address}</a>.{" "}
      {hasCompliance
          ? "I'll work directly out of your loop to manage document organization, signature requests and distribution of executed documents to the appropriate parties. Once your file is ready, I'll email you so you can open the loop and click Submit for Review."
          : "This allows me to distribute documentation to the appropriate parties and keep everyone informed throughout the transaction."}
      {hasCompliance && (
        <details style={{ marginTop: 8 }}>
          <summary>How to add me to your loop</summary>
          <ol>
            <li>
              Open the loop, scroll down to the <strong>People</strong> section
              and click <strong>Add Person</strong>.
            </li>
            <li>
              Enter my details: <strong>Ireland Weatherly</strong> ·{" "}
              <a href="mailto:ireland@weatherlytc.com">
                ireland@weatherlytc.com
              </a>
            </li>
            <li>
              Set my <strong>Role</strong> to{" "}
              <strong>Transaction Coordinator</strong>.
            </li>
            <li>
              Check <strong>"Add to my team"</strong> (next to the name field)
              before clicking Add Person. This gives me access to all folders.
            </li>
          </ol>
          <p>
            <em>
              Already added me without checking "Add to my team"? Click the
              three dots next to my name and select{" "}
              <strong>Add to my team</strong>.
            </em>
          </p>
        </details>
      )}
    </div>
  );
}
