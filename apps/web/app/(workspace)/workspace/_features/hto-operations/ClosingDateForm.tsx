"use client";
import { mutate } from "../../_components/data";
import { CloseOutForm } from "../transaction-workspace/CloseOutForm";
import { apiPath, type HtoClosingRow } from "./model";
export function ClosingDateForm({
  row,
  done,
  cancel,
}: {
  row: HtoClosingRow;
  done: () => void;
  cancel: () => void;
}) {
  return (
    <CloseOutForm
      closed={row.status === "closed"}
      manual={!row.matterId}
      initialDate={row.actualCloseDate ?? row.checklistCloseDate ?? ""}
      cancel={cancel}
      save={async (actualClosingDate) => {
        if (row.matterId)
          await mutate(
            `/api/v1/matters/${encodeURIComponent(row.matterId)}/${row.status === "closed" ? "actual-closing-date" : "close-out"}`,
            { expectedRevision: row.matterRevision, actualClosingDate },
            row.status === "closed" ? "PATCH" : "POST",
          );
        else
          await mutate(
            `${apiPath}/rows/${row.id}`,
            {
              expectedRevision: row.revision,
              address: row.address,
              agentRosterId: row.agentRosterId,
              clients: row.clients.map(
                ({ firstName, lastName, email, phone }) => ({
                  firstName,
                  lastName,
                  email,
                  phone,
                }),
              ),
              side: row.side,
              status: "closed",
              closeDate: actualClosingDate,
              contractClosingDate: row.checklistCloseDate,
              listedDate: row.listedDate,
              purchasePriceCents: row.purchasePriceCents,
            },
            "PATCH",
          );
        done();
      }}
    />
  );
}
