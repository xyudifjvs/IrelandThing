"use client";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useLiveData } from "../../../../_components/useLiveData";
import type { TodoPage } from "../../../../../../../packages/matters/src/private-notes/todo-model";
export type {
  Todo,
  TodoPage,
  TodoLink,
} from "../../../../../../../packages/matters/src/private-notes/todo-model";
const FileTodos = createContext<{
  matterId: string;
  query: ReturnType<typeof useLiveData<TodoPage>>;
  highlight: string;
  focus: (id: string) => void;
} | null>(null);
export function FileTodosProvider({
  matterId,
  children,
}: {
  matterId: string;
  children: ReactNode;
}) {
  const query = useLiveData<TodoPage>(
      `/api/v1/private-notes/todos?matterId=${encodeURIComponent(matterId)}&view=file`,
      undefined,
      true,
    ),
    [highlight, setHighlight] = useState("");
  function focus(id: string) {
    setHighlight(id);
    document
      .getElementById("todo-" + id)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("todo");
    if (id) setHighlight(id);
  }, [matterId]);
  useEffect(() => {
    if (highlight)
      document
        .getElementById("todo-" + highlight)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlight, !!query.data]);
  return (
    <FileTodos.Provider value={{ matterId, query, highlight, focus }}>
      {children}
    </FileTodos.Provider>
  );
}
export const useFileTodos = () => useContext(FileTodos);
