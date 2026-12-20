"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Publication } from "@/lib/types";

const CLIENT_TTL_MS = 60_000;

export function useTrainingCatalog(active: boolean) {
  const [items, setItems] = useState<Publication[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [reloadSequence, setReloadSequence] = useState(0);
  const lastLoadedAt = useRef(0);

  useEffect(() => {
    if (!active || reloadSequence === 0 && lastLoadedAt.current && Date.now() - lastLoadedAt.current < CLIENT_TTL_MS) return;
    const controller = new AbortController();
    let current = true;
    setLoading(true);
    setError(false);
    void fetch("/api/public-app/trainings", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("TRAINING_CATALOG_UNAVAILABLE");
        const result = await response.json() as { items?: unknown };
        if (!Array.isArray(result.items) || result.items.some(item =>
          !item || typeof item !== "object" || (item as Publication).kind !== "capacitacion"))
          throw new Error("TRAINING_CATALOG_INVALID");
        return result.items as Publication[];
      })
      .then(result => {
        if (!current) return;
        lastLoadedAt.current = Date.now();
        setItems(result);
        setLoaded(true);
      })
      .catch(error => {
        if (!current || error instanceof DOMException && error.name === "AbortError") return;
        setError(true);
        setLoaded(true);
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; controller.abort(); };
  }, [active, reloadSequence]);

  const retry = useCallback(() => {
    lastLoadedAt.current = 0;
    setReloadSequence(value => value + 1);
  }, []);

  return { items, loaded, loading, error, retry };
}
