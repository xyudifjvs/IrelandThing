import { Heading } from "../_components/WorkspaceHeading";
import { NotesViews } from "../_features/private-notes/NotesViews";

export const dynamic = "force-dynamic";

export default function NotesPage() {
  return (
    <>
      <Heading
        eyebrow="Private workspace"
        title="Notes"
        subtitle="Keep your scratchpad and to-dos in one place."
      />
      <NotesViews />
    </>
  );
}
