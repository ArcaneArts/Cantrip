// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  chatSummarySchema,
  DEFAULT_ELITE_REVEAL_CONFIG,
} from "@cantrip/protocol";
import { EliteGlobalEffects } from "@/components/elite/elite-global-effects";
import { CantripApiError } from "@/lib/api-client";
import type { WorkspaceCommandClient } from "@/lib/workspace-command-client";
const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  prepare: vi.fn(),
  checkpoint: vi.fn(),
  matches: vi.fn(),
  retryReplica: vi.fn(),
}));
vi.mock("@/lib/api/conversations", () => ({
  getConversationCatalog: mocks.catalog,
  prepareConversationCreation: mocks.prepare,
}));
vi.mock("@/lib/api/project-replicas", () => ({
  retryProjectReplicaJob: mocks.retryReplica,
}));
vi.mock("@/lib/client-session", () => ({
  getClientSessionIdentitySnapshot: () => ({ userId: "owner" }),
  clientSessionIdentityMatches: mocks.matches,
}));
vi.mock("@/components/chat/chat-transfer-lifecycle", () => ({
  checkpointChatView: mocks.checkpoint,
}));
import { ProjectConversationList } from "./project-conversation-list";
import { ProjectSidebarPages } from "./project-sidebar-pages";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const chat = chatSummarySchema.parse({
  id: "agent",
  projectId: "project",
  experience: "agent",
  title: "Agent one",
  position: 0,
  status: "idle",
  activeWorkerId: null,
  activeWorktreeId: "tree",
  placementRevision: 1,
  worktreeMode: "agent-managed",
  modelId: null,
  reasoningEffort: null,
  permissionProfileId: null,
  planMode: "default",
  hasPendingPlanQuestion: false,
  hasUnreadCompletion: false,
  automationPaused: false,
  createdAt: "2026-10-30T00:00:00.000Z",
  updatedAt: "2026-10-30T00:00:00.000Z",
});
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const openConversation = vi.fn();
const onOpened = vi.fn();
const focusWindow = vi.fn();
const controller = { openConversation } as unknown as WorkspaceCommandClient;
function view(
  visible = true,
  setup: Partial<
    Pick<
      ComponentProps<typeof ProjectConversationList>,
      | "repositorySetup"
      | "repositorySetupJob"
      | "controller"
      | "connectionError"
    >
  > = {},
) {
  return (
    <QueryClientProvider client={client}>
      <ProjectSidebarPages
        page={visible ? "conversations" : "files"}
        onChange={() => {}}
        files={null}
        conversations={(actionsHost) => (
          <ProjectConversationList
            actionsHost={actionsHost}
            projectId="project"
            visible={visible}
            controller={controller}
            selectedChatId={null}
            workers={[]}
            onOpened={onOpened}
            focusWindow={focusWindow}
            {...setup}
          />
        )}
      />
    </QueryClientProvider>
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.matches.mockReturnValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["chats", "project", "conversations", "active"], {
    pages: [
      {
        state: "active",
        items: [{ ...chat, lastUsedAt: chat.createdAt }],
        total: 1,
        nextCursor: null,
      },
    ],
    pageParams: [undefined],
  });
  mocks.catalog.mockResolvedValue({
    state: "active",
    items: [{ ...chat, lastUsedAt: chat.createdAt }],
    total: 1,
    nextCursor: null,
  });
  openConversation.mockResolvedValue({ focusWindowId: null });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
});
it("replays the Elite reveal for active and archived rows when reopening Chats", async () => {
  client.setQueryDefaults(["chats", "project", "conversations"], {
    staleTime: Infinity,
  });
  client.setQueryData(["chats", "project", "conversations", "archived"], {
    pages: [
      {
        state: "archived",
        items: [
          {
            ...chat,
            id: "archived-agent",
            archivedAt: chat.createdAt,
            expiresAt: "2027-01-28T00:00:00.000Z",
            lastUsedAt: chat.createdAt,
          },
        ],
        total: 1,
        nextCursor: null,
      },
    ],
    pageParams: [undefined],
  });
  const switchTo = (chats: boolean) =>
    act(async () =>
      root.render(
        <>
          <EliteGlobalEffects config={DEFAULT_ELITE_REVEAL_CONFIG} enabled />
          {view(chats)}
        </>,
      ),
    );
  const rows = () => [
    ...host.querySelectorAll<HTMLElement>("[data-conversation-row]"),
  ];
  const isRevealing = (row: HTMLElement) =>
    row.hasAttribute("data-elite-global-state");

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await switchTo(false);
    const mountedRows = rows();
    expect(mountedRows).toHaveLength(2);
    expect(mountedRows.some(isRevealing)).toBe(false);

    await switchTo(true);
    expect(mountedRows.every(isRevealing)).toBe(true);
    await switchTo(false);
    expect(mountedRows.some(isRevealing)).toBe(false);

    await switchTo(true);
    expect(rows()).toEqual(mountedRows);
    expect(mountedRows.every(isRevealing)).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(mountedRows.some(isRevealing)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it("opens an offline Agent directly and focuses an existing window without creating a tab", async () => {
  openConversation.mockResolvedValue({ focusWindowId: "other-window" });
  await act(async () => root.render(view()));
  expect(openConversation).not.toHaveBeenCalled();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[data-conversation-id="agent"]')!
      .click(),
  );
  expect(openConversation).toHaveBeenCalledWith("agent", {
    checkpoint: mocks.checkpoint,
  });
  expect(focusWindow).toHaveBeenCalledWith("other-window");
  expect(onOpened).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(["chats", "project"])).toMatchObject([chat]);
});
it("opens a selected chat when the workspace finishes connecting", async () => {
  await act(async () => root.render(view(true, { controller: null })));
  const row = host.querySelector<HTMLButtonElement>(
    '[data-conversation-id="agent"]',
  )!;
  await act(async () => row.click());
  expect(openConversation).not.toHaveBeenCalled();
  expect(row.getAttribute("aria-busy")).toBe("true");

  await act(async () => root.render(view()));
  expect(openConversation).toHaveBeenCalledExactlyOnceWith("agent", {
    checkpoint: mocks.checkpoint,
  });
  expect(onOpened).toHaveBeenCalledOnce();
  expect(row.getAttribute("aria-busy")).toBe("false");
});

it("does not replay a pending open after the account changes", async () => {
  await act(async () => root.render(view(true, { controller: null })));
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[data-conversation-id="agent"]')!
      .click(),
  );
  mocks.matches.mockReturnValue(false);
  await act(async () => root.render(view()));
  expect(openConversation).not.toHaveBeenCalled();
  expect(onOpened).not.toHaveBeenCalled();
});

it("reports an actual connection failure for a waiting chat", async () => {
  await act(async () => root.render(view(true, { controller: null })));
  const row = host.querySelector<HTMLButtonElement>(
    '[data-conversation-id="agent"]',
  )!;
  await act(async () => row.click());

  await act(async () =>
    root.render(
      view(true, {
        controller: null,
        connectionError: new Error("The workspace connection was rejected."),
      }),
    ),
  );
  expect(openConversation).not.toHaveBeenCalled();
  expect(row.getAttribute("aria-busy")).toBe("false");
  expect(host.textContent).toContain("The workspace connection was rejected.");
});

it("keeps a newly created chat ready to open while workspace ownership connects", async () => {
  const create = vi.fn().mockResolvedValue(chat);
  mocks.prepare.mockResolvedValue(create);
  await act(async () => root.render(view(true, { controller: null })));
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="New agent chat"]')!
      .click(),
  );
  expect(create).toHaveBeenCalledOnce();
  expect(openConversation).not.toHaveBeenCalled();

  await act(async () => root.render(view()));
  expect(openConversation).toHaveBeenCalledExactlyOnceWith("agent", {
    checkpoint: mocks.checkpoint,
  });
  expect(create).toHaveBeenCalledOnce();
});

it("reuses a prepared creation after an uncertain reply and suppresses double clicks", async () => {
  const run = vi
    .fn()
    .mockRejectedValueOnce(new Error("Response lost"))
    .mockResolvedValue(chat);
  mocks.prepare.mockResolvedValue(run);
  await act(async () => root.render(view()));
  const trigger = host.querySelector<HTMLButtonElement>(
    '[aria-label="New agent chat"]',
  )!;
  const tabs = host.querySelector('[role="tablist"]')!;
  expect(tabs.parentElement?.contains(trigger)).toBe(true);
  expect(tabs.contains(trigger)).toBe(false);
  expect(host.textContent).not.toContain("1 Chats");
  const create = () => trigger.click();
  await act(async () => {
    create();
    create();
  });
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(1);
  await act(async () => create());
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(2);
  expect(openConversation).toHaveBeenCalledTimes(1);
});
it("recovers a failed repository setup and creates the first Agent chat", async () => {
  const setupJob = {
    id: "provision",
    projectId: "project",
    stateRevision: 6,
    state: "failed",
    error: { code: "worker-error", retryable: true },
  } as const;
  const run = vi
    .fn()
    .mockRejectedValueOnce(
      new CantripApiError(
        "No online worker has a compatible chat placement for this project.",
        409,
        "no-compatible-placement",
      ),
    )
    .mockResolvedValue(chat);
  mocks.prepare.mockResolvedValue(run);
  mocks.retryReplica.mockResolvedValue({ state: "queued" });
  await act(async () =>
    root.render(
      view(true, {
        repositorySetup: { setupStatus: "failed", setupError: "worker-error" },
        repositorySetupJob: setupJob,
      }),
    ),
  );
  const trigger = host.querySelector<HTMLButtonElement>(
    '[aria-label="New agent chat"]',
  )!;
  await act(async () => trigger.click());
  expect(run).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Repository setup failed.");
  expect(host.textContent).not.toContain("No online worker");

  const retry = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry repository setup",
  )!;
  await act(async () => retry.click());
  expect(mocks.retryReplica).toHaveBeenCalledExactlyOnceWith("provision", {
    stateRevision: 6,
  });
  await act(async () =>
    root.render(
      view(true, {
        repositorySetup: { setupStatus: "cloning", setupError: null },
      }),
    ),
  );
  expect(host.textContent).toContain("Preparing repository for chats…");
  await act(async () =>
    root.render(
      view(true, {
        repositorySetup: { setupStatus: "ready", setupError: null },
      }),
    ),
  );
  expect(host.textContent).not.toContain("No online worker");
  expect(host.textContent).not.toContain("Retry repository setup");
  await act(async () => trigger.click());
  expect(run).toHaveBeenCalledTimes(2);
  expect(openConversation).toHaveBeenCalledExactlyOnceWith("agent", {
    checkpoint: mocks.checkpoint,
  });
});
it("does not open or focus after a pending request outlives its sidebar", async () => {
  let resolve!: (value: typeof chat) => void;
  const pending = new Promise<typeof chat>((done) => {
    resolve = done;
  });
  mocks.prepare.mockResolvedValue(() => pending);
  await act(async () => root.render(view()));
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="New agent chat"]')!
      .click(),
  );
  await act(async () => root.unmount());
  await act(async () => resolve(chat));
  expect(openConversation).not.toHaveBeenCalled();
  expect(onOpened).not.toHaveBeenCalled();
});
it("does not query the catalog while its page is hidden", async () => {
  await act(async () => root.render(view(false)));
  expect(mocks.catalog).not.toHaveBeenCalled();
});
