"use client";
import { useEffect, useRef, useState } from "react";
import { api, mutate } from "../../_components/data";
import type {
  ComplianceOperation,
  ComplianceSnapshot,
} from "../../../../../../../packages/matters/src/compliance/model";

type Pending = {
  operation: ComplianceOperation;
  resolve: ((saved: boolean) => void)[];
};
export function useCompliance(matterId: string) {
  const [snapshot, setSnapshot] = useState<ComplianceSnapshot | null>(null);
  const [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const current = useRef<ComplianceSnapshot | null>(null),
    pending = useRef<Pending[]>([]),
    running = useRef(false),
    blocked = useRef(false),
    alive = useRef(false),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const url = `/api/v1/matters/${encodeURIComponent(matterId)}/compliance`;
  async function reload() {
    if (running.current || pending.current.length) return;
    setLoading(true);
    setError("");
    blocked.current = false;
    try {
      const result = await api<ComplianceSnapshot>(url);
      current.current = result;
      if (alive.current) setSnapshot(result);
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }
  async function flush() {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (running.current || blocked.current || !current.current) return;
    running.current = true;
    if (alive.current) setSaving(true);
    try {
      while (pending.current.length) {
        const next = pending.current.shift()!;
        try {
          const base = current.current!;
          const result: ComplianceSnapshot = await mutate<ComplianceSnapshot>(
            url,
            {
              expectedRevision: base.revision,
              side: base.side,
              operation: next.operation,
            },
            "PATCH",
          );
          current.current = result;
          if (alive.current) setSnapshot(result);
          next.resolve.forEach((done) => done(true));
        } catch (e) {
          blocked.current = true;
          if (alive.current) setError(`Not saved: ${(e as Error).message}`);
          next.resolve.forEach((done) => done(false));
          pending.current
            .splice(0)
            .forEach((item) => item.resolve.forEach((done) => done(false)));
          break;
        }
      }
    } finally {
      running.current = false;
      if (alive.current) setSaving(false);
    }
  }
  function save(operation: ComplianceOperation, delay = 0): Promise<boolean> {
    if (
      blocked.current ||
      !current.current ||
      (!current.current.editable && operation.type !== "preferences")
    )
      return Promise.resolve(false);
    const result = new Promise<boolean>((resolve) => {
      const last = pending.current.at(-1);
      if (
        operation.type === "row" &&
        last?.operation.type === "row" &&
        operation.rowId === last.operation.rowId
      ) {
        last.operation = {
          ...last.operation,
          patch: { ...last.operation.patch, ...operation.patch },
        };
        last.resolve.push(resolve);
      } else pending.current.push({ operation, resolve: [resolve] });
    });
    if (timer.current) clearTimeout(timer.current);
    if (delay) timer.current = setTimeout(() => void flush(), delay);
    else void flush();
    return result;
  }
  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
      void flush();
    };
    // This component is keyed by transaction and side; old writes finish on their own transaction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matterId]);
  return { snapshot, loading, saving, error, save, flush, reload };
}
