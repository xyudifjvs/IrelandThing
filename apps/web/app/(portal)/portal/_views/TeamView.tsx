"use client";
import { usePortalSession } from "./portal-session";
import { CalendarWorkspace } from "./AgentCalendar";
import { HtoOperations } from "../../../(workspace)/workspace/_features/hto-operations/HtoOperations";
import s from "../_components/portal.module.css";
export function TeamView({ calendar = false }: { calendar?: boolean }) {
  const session = usePortalSession();
  if (session.role !== "agent" || !session.teamLeaderView)
    return (
      <div className={s.main}>
        <p>You don't have access to this page.</p>
      </div>
    );
  return calendar ? (
    <CalendarWorkspace team />
  ) : (
    <div className={s.main}>
      <HtoOperations readOnly />
    </div>
  );
}
