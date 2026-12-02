// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { request } from "@/lib/api-client";
import { SubscriptionInferenceSettings } from "./subscription-inference-settings";

vi.mock("@/lib/api-client", () => ({ request: vi.fn() }));

it("requires independent confirmation before exposing subscriptions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const identity = {
    accountId: null,
    connectionId: null,
    generation: 1,
    incarnationId: "instance",
    serverId: "server",
    serverUrl: null,
    userId: "owner",
  };
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  client.setQueryData(
    ["inference-subscriptions", "server", "owner", "instance"],
    { chatgpt: false, claudeCode: false },
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const changed = vi.fn();
  const save = vi.mocked(request);
  function inputAt(index: number) {
    const input = container.querySelectorAll("input")[index];
    if (!input) throw new Error("Subscription checkbox is missing.");
    return input;
  }
  async function checkbox(index: number) {
    await act(async () => inputAt(index).click());
  }
  async function dialogButton(label: string) {
    const button = [...document.querySelectorAll("button")].find(
      (node) => node.textContent === label,
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <SubscriptionInferenceSettings
              identity={identity}
              onChanged={changed}
            />
          </TooltipProvider>
        </QueryClientProvider>,
      ),
    );
    await checkbox(0);
    expect(
      document.querySelector('[role="dialog"] a')?.getAttribute("href"),
    ).toBe("https://openai.com/policies/terms-of-use/");
    expect(save).not.toHaveBeenCalled();
    await dialogButton("Cancel");
    await checkbox(1);
    expect(
      document.querySelector('[role="dialog"] a')?.getAttribute("href"),
    ).toBe("https://www.anthropic.com/legal/consumer-terms");
    save.mockResolvedValueOnce({ chatgpt: false, claudeCode: true });
    await dialogButton("Confirm and enable");
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledExactlyOnceWith(
      "/api/settings/inference-subscriptions",
      {
        method: "PATCH",
        body: JSON.stringify({
          provider: "claude-code",
          enabled: true,
          confirmed: true,
        }),
      },
      { expectedIdentity: identity },
    );
    await vi.waitFor(() => expect(inputAt(1).checked).toBe(true));
    expect(inputAt(0).checked).toBe(false);
    save.mockResolvedValueOnce({ chatgpt: false, claudeCode: false });
    await checkbox(1);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith(
      "/api/settings/inference-subscriptions",
      {
        method: "PATCH",
        body: JSON.stringify({
          provider: "claude-code",
          enabled: false,
          confirmed: false,
        }),
      },
      { expectedIdentity: identity },
    );
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});
