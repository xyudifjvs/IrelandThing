"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@weatherly/ui";
export { api };
export type Task = {
  id: string;
  title: string;
  status: string;
  dueAt?: string | null;
  dueDate?: string | null;
  matterId?: string;
  private?: boolean;
  description?: string;
  revision?: number;
  visibility?: string;
  kind?: string;
  position?: number;
  note?: string;
  appointmentAt?: string | null;
};
export type Person = {
  id: string;
  name?: string;
  userId?: string;
  email?: string;
  role?: string;
};
export type Document = {
  id: string;
  name?: string;
  filename?: string;
  status?: string;
  createdAt?: string;
};
export type Matter = {
  business?: string;
  id: string;
  title?: string;
  name?: string;
  address?: string;
  propertyAddress?: string;
  status?: string;
  stage?: string;
  side?: string;
  serviceLevel?: string;
  packageCode?: string;
  agentId?: string | null;
  revision?: number;
  details?: Record<string, unknown>;
  closingDate?: string | null;
  actualClosingDate?: string | null;
  closeAt?: string | null;
  purchasePrice?: number;
  cash?: boolean;
  tasks?: Task[];
  participants?: Person[];
  documents?: Document[];
  notes?: {
    id: string;
    content?: string;
    text?: string;
    body?: string;
    createdAt: string;
  }[];
  createdAt?: string;
  clientContactAllowed?: boolean;
  deadlines?: {
    id: string;
    label: string;
    date: string | null;
    status: string;
    revision?: number;
    sourceDocumentId?: string;
    visibility?: string;
    linkedToTask?: boolean;
    inheritedVisibility?: string;
  }[];
};
export type Session = {
  user?: { id: string; name: string; email: string; role?: string };
  id?: string;
  name?: string;
  email?: string;
  role?: string;
};
export function rows<T>(
  value:
    | T[]
    | { items?: T[]; matters?: T[]; tasks?: T[]; documents?: T[] }
    | null
    | undefined,
): T[] {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  return value.items || value.matters || value.tasks || value.documents || [];
}
export function useData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [resolvedPath, setResolvedPath] = useState<string | null>(null);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const token = ++request.current;
    if (!path) {
      setData(null);
      setResolvedPath(null);
      setLoading(false);
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const next = await api<T>(path);
      if (token === request.current) {
        setData(next);
        setResolvedPath(path);
      }
    } catch (e) {
      if (token === request.current) {
        setData(null);
        setError(
          e instanceof Error ? e.message : "Unable to load. Please try again.",
        );
        setResolvedPath(path);
      }
    } finally {
      if (token === request.current) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void refresh();
    return () => {
      request.current++;
    };
  }, [refresh]);
  return {
    data: resolvedPath === path ? data : null,
    loading: !!path && (loading || resolvedPath !== path),
    error: resolvedPath === path ? error : "",
    refresh,
  };
}
export function address(m: Matter) {
  return (
    m.propertyAddress ||
    m.address ||
    m.title ||
    m.name ||
    "Untitled transaction"
  );
}
export function parseDate(value: string) {
  return new Date(value.length === 10 ? value + "T12:00:00" : value);
}
export function date(value?: string | null) {
  if (!value) return "Not scheduled";
  const d = parseDate(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
export function label(value?: string) {
  return (value || "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
export function progress(m: Matter) {
  const tasks = m.tasks || [];
  return tasks.length
    ? Math.round(
        (tasks.filter((t) =>
          ["completed", "signed", "not_applicable"].includes(t.status),
        ).length /
          tasks.length) *
          100,
      )
    : 0;
}
export async function mutate<T>(path: string, body: unknown, method = "POST") {
  return api<T>(path, {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** Load every authorized page before showing a complete calendar or portal list. */
export function useAllMatters(enabled = true) {
  const [data, setData] = useState<Matter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);
  const refresh = useCallback(async () => {
    if (!enabled) {
      setData([]);
      setLoading(false);
      setError("");
      return;
    }
    const token = ++request.current;
    setLoading(true);
    setError("");
    const all: Matter[] = [];
    const visited = new Set<string>();
    const seen = new Set<string>();
    try {
      let cursor = "";
      while (true) {
        const params = new URLSearchParams({ limit: "200" });
        if (cursor) params.set("cursor", cursor);
        const page = await api<Matter[]>(`/api/v1/matters?${params}`);
        if (token !== request.current) return;
        for (const matter of page)
          if (!seen.has(matter.id)) {
            seen.add(matter.id);
            all.push(matter);
          }
        if (page.length < 200) break;
        const next = page.at(-1)!.id;
        if (visited.has(next))
          throw new Error(
            "The transaction list could not be completed. Please reload.",
          );
        visited.add(next);
        cursor = next;
      }
      if (token === request.current) setData(all);
    } catch (e) {
      if (token === request.current) {
        setData([]);
        setError((e as Error).message);
      }
    } finally {
      if (token === request.current) setLoading(false);
    }
  }, [enabled]);
  useEffect(() => {
    void refresh();
    return () => {
      request.current++;
    };
  }, [refresh]);
  return { data, loading, error, refresh };
}

export function serviceName(m: Matter) {
  if (m.business === "hto") return "";
  if (m.business === "weatherly") return "Contract to Close + Compliance";
  const snapshot = m.details?.serviceSnapshot;
  return snapshot &&
    typeof snapshot === "object" &&
    "name" in snapshot &&
    typeof snapshot.name === "string"
    ? snapshot.name
    : {
        essentials: "Contract to Close",
        complete: "Contract to Close + Compliance",
        full_listing: "Full Listing",
      }[m.packageCode || ""] || label(m.packageCode);
}

export function appointment(value: string | null | undefined) {
  return value
    ? new Date(value).toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      })
    : "";
}
