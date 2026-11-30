import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

type Endpoints = { desktop: string | null; worker: string | null };

export function LocalInferenceEndpoints() {
  const [endpoints, setEndpoints] = useState<Endpoints | null>(null);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (!isTauri()) return;
    let mounted = true;
    const refresh = () =>
      void invoke<Endpoints | null>("desktop_inference_urls")
        .then((next) => {
          if (mounted) setEndpoints(next);
        })
        .catch(() => undefined);
    refresh();
    const interval = window.setInterval(refresh, 3000);
    return () => {
      mounted = false;
      window.clearInterval(interval);
    };
  }, []);

  if (!endpoints) return null;
  const rows = [
    ["Desktop endpoint", endpoints.desktop],
    ["Local worker endpoint", endpoints.worker],
  ] as const;
  return (
    <section aria-label="Local inference API" className="space-y-3 px-3 py-3">
      <p className="text-sm font-medium">Local inference API</p>
      {rows.map(([label, url]) => (
        <div
          key={label}
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <div className="min-w-0">
            <p className="text-xs font-medium">{label}</p>
            <p className="break-all font-mono text-xs text-muted-foreground">
              {url ?? "Unavailable"}
            </p>
          </div>
          {url ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Copy ${label.toLowerCase()} URL`}
              onClick={() => {
                void navigator.clipboard.writeText(url).then(
                  () => setFeedback(`${label} URL copied.`),
                  () => setFeedback("The URL could not be copied."),
                );
              }}
            >
              Copy base URL
            </Button>
          ) : null}
        </div>
      ))}
      <span className="sr-only" role="status">
        {feedback}
      </span>
    </section>
  );
}
