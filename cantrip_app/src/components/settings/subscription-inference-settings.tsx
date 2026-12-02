import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { request } from "@/lib/api-client";
import type { ClientSessionIdentitySnapshot } from "@/lib/client-session";
import { openExternalUrl } from "@/lib/external-url";

const route = "/api/settings/inference-subscriptions";
const subscriptions = [
  {
    key: "chatgpt",
    provider: "chatgpt",
    name: "OpenAI",
    label: "Include models from ChatGPT subscriptions",
    terms: "https://openai.com/policies/terms-of-use/",
  },
  {
    key: "claudeCode",
    provider: "claude-code",
    name: "Anthropic",
    label: "Include models from Claude subscriptions",
    terms: "https://www.anthropic.com/legal/consumer-terms",
  },
] as const;
type Subscription = (typeof subscriptions)[number];
type Settings = Record<Subscription["key"], boolean>;

type Change =
  | { provider: Subscription["provider"]; enabled: false; confirmed: false }
  | { provider: Subscription["provider"]; enabled: true; confirmed: true };

async function load(
  identity: ClientSessionIdentitySnapshot,
  change?: Change,
): Promise<Settings> {
  const result: unknown = await request(
    route,
    change ? { method: "PATCH", body: JSON.stringify(change) } : undefined,
    { expectedIdentity: identity },
  );
  if (
    typeof result !== "object" ||
    result === null ||
    !("chatgpt" in result) ||
    typeof result.chatgpt !== "boolean" ||
    !("claudeCode" in result) ||
    typeof result.claudeCode !== "boolean"
  ) {
    throw new Error("Subscription inference settings are unavailable.");
  }
  return { chatgpt: result.chatgpt, claudeCode: result.claudeCode };
}

export function SubscriptionInferenceSettings({
  identity,
  onChanged,
}: {
  identity: ClientSessionIdentitySnapshot;
  onChanged(): void;
}) {
  const queryClient = useQueryClient();
  const queryKey = [
    "inference-subscriptions",
    identity.serverId,
    identity.userId,
    identity.incarnationId,
  ];
  const settings = useQuery({
    queryKey,
    queryFn: () => load(identity),
    retry: false,
  });
  const [confirmation, setConfirmation] = useState<Subscription | null>(null);
  const change = useMutation({
    mutationFn: (change: Change) => load(identity, change),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey, saved);
      setConfirmation(null);
      onChanged();
    },
  });
  return (
    <div className="space-y-2 text-xs">
      {subscriptions.map((entry) => (
        <label key={entry.key} className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-3.5 accent-primary"
            checked={settings.data?.[entry.key] ?? false}
            disabled={!settings.data || change.isPending}
            onChange={({ target }) => {
              change.reset();
              if (target.checked) setConfirmation(entry);
              else
                change.mutate({
                  provider: entry.provider,
                  enabled: false,
                  confirmed: false,
                });
            }}
          />
          {entry.label}
        </label>
      ))}
      <p className="text-muted-foreground">
        Applies to external tools using this Cantrip server’s models, including
        through the desktop and worker endpoints.
      </p>
      {settings.isError || (change.isError && !confirmation) ? (
        <p role="alert" className="text-destructive">
          {settings.isError
            ? "Subscription inference settings could not be loaded."
            : "The setting could not be saved. Try again."}
        </p>
      ) : null}
      {confirmation ? (
        <ConfirmDialog
          open
          title={confirmation.label}
          description={
            <>
              The provider’s terms may restrict using your subscription through
              external tools. Review{" "}
              <a
                href={confirmation.terms}
                onClick={(event) => {
                  event.preventDefault();
                  void openExternalUrl(confirmation.terms).catch(() => {
                    window.open(
                      confirmation.terms,
                      "_blank",
                      "noopener,noreferrer",
                    );
                  });
                }}
                className="underline underline-offset-2"
              >
                {confirmation.name}’s terms
              </a>{" "}
              before continuing. You’re responsible for how you use your
              subscription. Requests through this endpoint can use your plan’s
              allowance.
            </>
          }
          confirmVariant="default"
          confirmLabel="Confirm and enable"
          confirmPendingLabel="Enabling…"
          pending={change.isPending}
          error={
            change.isError ? "The setting could not be saved. Try again." : null
          }
          onOpenChange={(open) => {
            if (!open) setConfirmation(null);
          }}
          onConfirm={() =>
            change.mutate({
              provider: confirmation.provider,
              enabled: true,
              confirmed: true,
            })
          }
        />
      ) : null}
    </div>
  );
}
