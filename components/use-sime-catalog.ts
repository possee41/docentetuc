"use client";

import { useEffect, useRef, useState } from "react";
import type { SimeCatalogFilters } from "@/lib/sime-catalog";
import type { Publication } from "@/lib/types";

type Page = { items: Publication[]; nextCursor: string | null; scanned: number };
type State = Page & { key: string; loading: boolean; error: string };
const empty: State = { key: "", items: [], nextCursor: null, scanned: 0, loading: false, error: "" };

async function fetchChunk(filters: SimeCatalogFilters, cursor: string, signal: AbortSignal) {
  const items: Publication[] = [];
  let scanned = 0, nextCursor: string | null = cursor;
  for (let step = 0; step < 4 && nextCursor !== null; step++) {
    const response = await fetch(`/api/sime?${new URLSearchParams({ ...filters, cursor: nextCursor })}`, { cache: "no-store", signal });
    if (!response.ok) throw new Error("No pudimos consultar SIME.");
    const page = await response.json() as Page;
    items.push(...page.items);
    scanned += page.scanned;
    nextCursor = page.nextCursor;
    if (items.length >= 20) break;
  }
  return { items, scanned, nextCursor };
}

export function useSimeCatalog(filters: SimeCatalogFilters, enabled: boolean) {
  const key = enabled ? JSON.stringify(filters) : "";
  const [state, setState] = useState<State>(empty);
  const [retry, setRetry] = useState(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    controller.current?.abort();
    if (!enabled) { queueMicrotask(() => setState(empty)); return; }
    const request = new AbortController();
    controller.current = request;
    queueMicrotask(() => setState({ ...empty, key, loading: true }));
    void fetchChunk(JSON.parse(key) as SimeCatalogFilters, "", request.signal).then(page => {
      if (!request.signal.aborted) setState({ ...page, key, loading: false, error: "" });
    }).catch(() => { if (!request.signal.aborted) setState({ ...empty, key, error: "No pudimos consultar SIME." }); });
    return () => request.abort();
  }, [key, enabled, retry]);

  const current = state.key === key ? state : { ...empty, loading: enabled };
  const loadMore = async () => {
    if (!current.nextCursor || current.loading || !controller.current) return;
    const request = controller.current;
    setState(previous => ({ ...previous, loading: true, error: "" }));
    try {
      const page = await fetchChunk(filters, current.nextCursor, request.signal);
      if (!request.signal.aborted) setState(previous => previous.key === key ? { ...page, items: [...new Map([...previous.items, ...page.items].map(item => [item.id, item])).values()], scanned: previous.scanned + page.scanned, key, loading: false, error: "" } : previous);
    } catch { if (!request.signal.aborted) setState(previous => ({ ...previous, loading: false, error: "No pudimos cargar más publicaciones de SIME." })); }
  };
  return { ...current, loadMore, retry: () => setRetry(value => value + 1) };
}
