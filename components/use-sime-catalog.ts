"use client";
import { useEffect, useRef, useState } from "react";
import type { SimeCatalogFilters } from "@/lib/sime-catalog";
import type { Publication } from "@/lib/types";
type Page = { items: Publication[]; nextCursor: string | null };
type State = Page & { key: string; loading: boolean; error: string };
const empty: State = { key: "", items: [], nextCursor: null, loading: false, error: "" };
async function fetchPage(filters: SimeCatalogFilters, cursor: string, signal: AbortSignal) {
  const params = new URLSearchParams({ ...filters, cursor });
  const response = await fetch(`/api/sime?${params}`, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
  if (!response.ok) throw new Error("No pudimos consultar SIME.");
  return await response.json() as Page;
}
export function useSimeCatalog(filters: SimeCatalogFilters, enabled: boolean) {
  const key = enabled ? JSON.stringify(filters) : "";
  const [state, setState] = useState<State>(empty), [retry, setRetry] = useState(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    controller.current?.abort();
    if (!enabled) { queueMicrotask(() => setState(empty)); return; }
    const request = new AbortController(); controller.current = request;
    queueMicrotask(() => setState({ ...empty, key, loading: true }));
    const timer = setTimeout(() => {
      void fetchPage(JSON.parse(key) as SimeCatalogFilters, "", request.signal).then(page => { if (!request.signal.aborted) setState({ ...page, key, loading: false, error: "" }); })
        .catch(() => { if (!request.signal.aborted) setState({ ...empty, key, loading: false, error: "No pudimos consultar SIME. Intentá nuevamente." }); });
    }, 350);
    return () => { clearTimeout(timer); request.abort(); };
  }, [enabled, key, retry]);
  const current = state.key === key ? state : { ...empty, loading: enabled };
  const loadMore = async () => {
    if (!current.nextCursor || current.loading || !controller.current) return;
    const request = controller.current; setState(previous => ({ ...previous, loading: true, error: "" }));
    try {
      const page = await fetchPage(filters, current.nextCursor, request.signal);
      if (!request.signal.aborted) setState(previous => previous.key === key ? { ...page, items: [...new Map([...previous.items, ...page.items].map(item => [item.id, item])).values()], key, loading: false, error: "" } : previous);
    } catch { if (!request.signal.aborted) setState(previous => ({ ...previous, loading: false, error: "No pudimos cargar más publicaciones de SIME." })); }
  };
  return { ...current, loadMore, retry: () => setRetry(value => value + 1) };
}
