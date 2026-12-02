import type { ChatMessage } from "@cantrip/protocol";
import { describe, expect, it } from "vitest";

import { mergeAgentCardsIntoTimeline } from "./agent-turn-projection";
import {
  buildChatTimeline,
  findLatestLiveActivityGroupKey,
  formatElapsedTime,
  formatTurnMetadata,
} from "./timeline";

function message(
  id: string,
  role: ChatMessage["role"],
  createdAt: string,
  content: ChatMessage["content"],
): ChatMessage {
  return {
    id,
    chatId: "chat-1",
    contextKind: "project",
    worktreeId: "worktree-primary",
    scratchRootId: null,
    executionLaneId: null,
    sequence: 1,
    role,
    mode: "default",
    createdAt,
    content,
    modelId: null,
    modelRouteId: null,
    providerId: null,
    providerName: null,
    providerModelName: null,
    reasoningEffort: null,
    appliedReasoningEffort: null,
    reasoningAdjusted: false,
  };
}

function turnCorrelation(turnId: string) {
  return {
    diagnosticId: null,
    itemId: null,
    sourceMethod: "item/completed",
    threadId: "thread",
    turnId,
  };
}

function commandMessage(
  id: string,
  createdAt: string,
  turnId: string,
  status: "completed" | "running" = "completed",
): ChatMessage {
  return message(id, "assistant", createdAt, [
    {
      type: "activity",
      activity: {
        type: "command",
        id,
        command: "git status",
        cwd: ".",
        status,
        exitCode: status === "completed" ? 0 : null,
        output: null,
        correlation: turnCorrelation(turnId),
      },
    },
  ]);
}

describe("chat activity timeline", () => {
  it.each([false, true])(
    "shows the root failure reason outside collapsed work (child error: %s)",
    (includeChild) => {
      const correlation = {
        sourceMethod: "turn/completed",
        diagnosticId: null,
        threadId: "thread",
        turnId: "turn",
        itemId: null,
      };
      const rootError = {
        type: "notice" as const,
        id: "quota",
        status: "failed" as const,
        level: "error" as const,
        message: "You've hit your usage limit.",
        details: "Try again at Nov 4th, 2026 12:27 PM.",
        willRetry: false,
        reasonCode: "usageLimitExceeded",
        correlation,
      };
      const childScope = {
        rootThreadId: "thread",
        agentThreadId: "child",
        parentThreadId: "thread",
        rootTurnId: "turn",
        depth: 1,
        agentPath: ["child"],
        isRoot: false,
        nickname: null,
        role: null,
      };
      const timeline = buildChatTimeline([
        message("user", "user", "2026-10-30T11:16:00Z", [
          { type: "text", text: "Hello" },
        ]),
        message("error", "assistant", "2026-10-30T11:16:01Z", [
          { type: "activity", activity: rootError },
        ]),
        ...(includeChild
          ? [
              message("child-error", "assistant", "2026-10-30T11:16:02Z", [
                {
                  type: "activity",
                  activity: {
                    ...rootError,
                    id: "child-error",
                    message: "Unrelated child failure",
                    agentScope: childScope,
                  },
                },
              ]),
            ]
          : []),
        message("summary", "assistant", "2026-10-30T11:16:03Z", [
          {
            type: "activity",
            activity: {
              type: "turnSummary",
              id: "summary",
              status: "failed",
              startedAt: 1,
              completedAt: 4,
              durationMs: 3000,
              correlation,
            },
          },
        ]),
      ]);
      expect(timeline.at(-1)).toMatchObject({
        type: "message",
        message: {
          content: [
            {
              type: "activity",
              activity: {
                type: "notice",
                message: "Turn failed",
                details:
                  "You've hit your usage limit.\n\nTry again at Nov 4th, 2026 12:27 PM.",
                reasonCode: "usageLimitExceeded",
                willRetry: false,
              },
            },
          ],
        },
      });
    },
  );

  it("keeps a failed goal cycle in history while the next cycle stays live", () => {
    const correlation = (turnId: string) => ({
      turnId,
      threadId: "thread",
      itemId: null,
      diagnosticId: null,
      sourceMethod: "turn/completed",
    });
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Goal", correlation: correlation("first") },
      ]),
      message("old-command", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "old-command",
            command: "old",
            cwd: ".",
            status: "running",
            exitCode: null,
            output: null,
            correlation: correlation("first"),
          },
        },
      ]),
      message("summary", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "turnSummary",
            id: "summary",
            status: "failed",
            startedAt: 1_786_104_000,
            completedAt: 1_786_104_002,
            durationMs: 2000,
            correlation: correlation("first"),
          },
        },
      ]),
      message("new-command", "assistant", "2026-08-07T12:00:03.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "new-command",
            command: "new",
            cwd: ".",
            status: "running",
            exitCode: null,
            output: null,
            correlation: correlation("second"),
          },
        },
      ]),
    ]);
    expect(timeline).toHaveLength(4);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      turnId: "first",
      messages: [{ content: [{ activity: { status: "failed" } }] }],
    });
    expect(timeline[2]).toMatchObject({
      type: "message",
      message: {
        content: [{ activity: { type: "notice", message: "Turn failed" } }],
      },
    });
    expect(timeline[3]).toMatchObject({
      type: "activityGroup",
      endedAt: null,
      turnId: "second",
      messages: [{ content: [{ activity: { status: "running" } }] }],
    });
    expect(findLatestLiveActivityGroupKey(timeline)).toBe(
      timeline[3]?.type === "activityGroup" ? timeline[3].key : null,
    );
  });

  it.each([true, false])(
    "starts a resumed goal turn after the idle gap (native start available: %s)",
    (hasNativeStart) => {
      const startedAt = "2026-08-07T13:00:00.000Z";
      const endedAt = "2026-08-07T13:02:30.000Z";
      const timeline = buildChatTimeline([
        message("user", "user", "2026-08-07T12:00:00.000Z", [
          {
            type: "text",
            text: "Goal",
            correlation: turnCorrelation("initial"),
          },
        ]),
        message("command", "assistant", startedAt, [
          {
            type: "activity",
            activity: {
              type: "command",
              id: "command",
              command: "pwd",
              cwd: ".",
              status: "completed",
              exitCode: 0,
              output: null,
              correlation: turnCorrelation("resumed"),
            },
          },
        ]),
        message("summary", "assistant", endedAt, [
          {
            type: "activity",
            activity: {
              type: "turnSummary",
              id: "summary",
              status: "failed",
              startedAt: hasNativeStart ? Date.parse(startedAt) / 1_000 : null,
              completedAt: Date.parse(endedAt) / 1_000,
              durationMs: 150_000,
              correlation: turnCorrelation("resumed"),
            },
          },
        ]),
      ]);

      expect(timeline[1]).toMatchObject({
        type: "activityGroup",
        kind: "turn",
        turnId: "resumed",
        startedAt,
        endedAt,
      });
    },
  );

  it("does not revive an unfinished old command after a newer prompt", () => {
    const timeline = buildChatTimeline([
      message("old-command", "assistant", "2026-08-07T12:00:00.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "old-command",
            command: "old",
            cwd: ".",
            status: "running",
            exitCode: null,
            output: null,
          },
        },
      ]),
      message("user", "user", "2026-08-07T12:00:01.000Z", [
        { type: "text", text: "Continue" },
      ]),
    ]);
    expect(findLatestLiveActivityGroupKey(timeline)).toBeNull();
  });

  it("does not shimmer old commands while a new autonomous turn emits commentary", () => {
    const timeline = buildChatTimeline([
      message("old-command", "assistant", "2026-08-07T12:00:00.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "old-command",
            command: "old",
            cwd: ".",
            status: "running",
            correlation: {
              turnId: "old",
              threadId: "thread",
              diagnosticId: null,
              itemId: null,
              sourceMethod: "item/started",
            },
            exitCode: null,
            output: null,
          },
        },
      ]),
      message("next", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "text",
          text: "Continuing",
          phase: "commentary",
          correlation: {
            turnId: "new",
            threadId: "thread",
            diagnosticId: null,
            itemId: null,
            sourceMethod: "item/started",
          },
        },
      ]),
    ]);
    expect(findLatestLiveActivityGroupKey(timeline)).toBeNull();
  });

  it("groups a completed turn and measures user-to-response time", () => {
    const messages = [
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Do the work" },
      ]),
      message("command", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "pnpm check",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: null,
          },
        },
      ]),
      message("files", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "fileChange",
            id: "files-1",
            status: "completed",
            changes: [{ path: "src/App.tsx", kind: "update" }],
          },
        },
      ]),
      message("answer", "assistant", "2026-08-07T12:01:44.000Z", [
        { type: "text", text: "Finished." },
      ]),
    ];

    const timeline = buildChatTimeline(messages);
    expect(timeline).toHaveLength(3);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      messages: [
        { content: [{ activity: { id: "command-1" } }] },
        { content: [{ activity: { id: "files-1" } }] },
      ],
      startedAt: "2026-08-07T12:00:00.000Z",
      endedAt: "2026-08-07T12:01:44.000Z",
    });
    expect(
      formatElapsedTime("2026-08-07T12:00:00.000Z", "2026-08-07T12:01:44.000Z"),
    ).toBe("1m 44s");
  });

  it.each([true, false])(
    "keeps commands received after the final answer in its completed work (existing work: %s)",
    (existingWork) => {
      const orderedMessages = [
        message("user", "user", "2026-08-07T12:00:00.000Z", [
          { type: "text", text: "Inspect the checkout" },
        ]),
        ...(existingWork
          ? [
              commandMessage(
                "earlier-command",
                "2026-08-07T12:00:01.000Z",
                "turn",
              ),
            ]
          : []),
        message("answer", "assistant", "2026-08-07T12:00:32.000Z", [
          {
            type: "text",
            text: "Done.",
            phase: "final_answer",
            correlation: turnCorrelation("turn"),
          },
        ]),
        commandMessage("late-command", "2026-08-07T12:00:33.000Z", "turn"),
      ].map((item, index) => ({ ...item, sequence: index + 1 }));
      const timeline = buildChatTimeline(orderedMessages);

      expect(timeline).toHaveLength(3);
      expect(timeline[1]).toMatchObject({
        type: "activityGroup",
        kind: "turn",
        turnKey: "runtime:turn",
        startedAt: "2026-08-07T12:00:00.000Z",
        endedAt: "2026-08-07T12:00:32.000Z",
        messages: [
          ...(existingWork ? [{ id: "earlier-command" }] : []),
          { id: "late-command" },
        ],
      });
      expect(timeline[2]).toMatchObject({
        type: "message",
        message: { id: "answer" },
      });
      expect(mergeAgentCardsIntoTimeline(timeline, [])).toEqual(
        timeline.map((entry) => ({ type: "timeline", entry })),
      );
    },
  );

  it("leaves work from a following autonomous turn in its own live group", () => {
    const timeline = buildChatTimeline([
      commandMessage("earlier", "2026-08-07T12:00:01.000Z", "first"),
      message("answer", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "text",
          text: "Done.",
          phase: "final_answer",
          correlation: turnCorrelation("first"),
        },
      ]),
      commandMessage("late", "2026-08-07T12:00:03.000Z", "first"),
      commandMessage("new", "2026-08-07T12:00:04.000Z", "second", "running"),
    ]);

    expect(timeline).toHaveLength(3);
    expect(timeline[0]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      turnId: "first",
      messages: [{ id: "earlier" }, { id: "late" }],
    });
    expect(timeline[2]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      turnId: "second",
      endedAt: null,
      messages: [{ id: "new" }],
    });
    expect(findLatestLiveActivityGroupKey(timeline)).toBe("activities:new:0");
  });

  it("shows a native turn failure outside the completed work group", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect the checkout" },
      ]),
      commandMessage("command", "2026-08-07T12:00:01.000Z", "turn", "running"),
      message("failure", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "notice",
            id: "turn:turn:failure",
            status: "failed",
            level: "error",
            message: "Model context limit exceeded",
            details:
              "The request needed 45899 tokens, but the model allows 32768.",
            willRetry: false,
            correlation: {
              ...turnCorrelation("turn"),
              sourceMethod: "native-turn-failure",
            },
          },
        },
      ]),
    ]);

    expect(timeline).toHaveLength(3);
    expect(timeline[1]).toMatchObject({
      kind: "turn",
      messages: [{ content: [{ activity: { status: "failed" } }] }],
    });
    expect(timeline[2]).toMatchObject({
      type: "message",
      message: { id: "failure" },
    });
    expect(findLatestLiveActivityGroupKey(timeline)).toBeNull();
  });

  it("keeps an active turn expanded by leaving its end open", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Do the work" },
      ]),
      message("command", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "pnpm check",
            cwd: ".",
            status: "running",
            exitCode: null,
            output: null,
          },
        },
      ]),
    ]);

    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      endedAt: null,
    });
    expect(findLatestLiveActivityGroupKey(timeline)).toBe(
      timeline[1]?.type === "activityGroup" ? timeline[1].key : null,
    );
  });

  it("keeps the latest completed tool visible while the turn continues", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect the project" },
      ]),
      message("tool", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "mcpToolCall",
            id: "tool-1",
            status: "completed",
            server: "cantrip",
            tool: "context_get",
            error: null,
            durationMs: 120,
          },
        },
      ]),
    ]);

    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      endedAt: null,
    });
    expect(findLatestLiveActivityGroupKey(timeline)).toBe(
      timeline[1]?.type === "activityGroup" ? timeline[1].key : null,
    );
  });

  it("breaks active context compaction out into its own inline row", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Do the work" },
      ]),
      message("command", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "rg --files",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: null,
          },
        },
      ]),
      message("compaction", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "contextCompaction",
            id: "compaction-1",
            status: "running",
          },
        },
      ]),
    ]);

    expect(timeline).toHaveLength(3);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      endedAt: "2026-08-07T12:00:02.000Z",
    });
    expect(timeline[2]).toMatchObject({
      type: "activityGroup",
      kind: "compaction",
      endedAt: null,
      messages: [
        { content: [{ activity: { id: "compaction-1", status: "running" } }] },
      ],
    });
    expect(findLatestLiveActivityGroupKey(timeline)).toBe(
      timeline[2]?.type === "activityGroup" ? timeline[2].key : null,
    );
  });

  it("does not complete a turn from assistant text that is still streaming", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect the repository" },
      ]),
      message("command", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "rg --files",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: "README.md",
          },
        },
      ]),
      message("stream", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "text",
          text: "I’ll inspect one more file.",
          phase: "final_answer",
          streaming: true,
        },
      ]),
    ]);

    expect(timeline).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "activityGroup", kind: "turn" }),
      ]),
    );
    expect(timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "message",
          message: expect.objectContaining({ id: "stream" }),
        }),
      ]),
    );
  });

  it("does not keep completed trailing plan and file changes live", () => {
    const planTimeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Make a plan" },
      ]),
      message("answer", "assistant", "2026-08-07T12:00:01.000Z", [
        { type: "text", text: "The plan is ready.", phase: "final_answer" },
      ]),
      message("plan", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "plan",
            id: "plan-1",
            status: "completed",
            text: "Implement the change",
            explanation: null,
            steps: [],
          },
        },
      ]),
    ]);
    const fileTimeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Edit the file" },
      ]),
      message("answer", "assistant", "2026-08-07T12:00:01.000Z", [
        { type: "text", text: "The edit is complete.", phase: "final_answer" },
      ]),
      message("files", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "fileChange",
            id: "files-1",
            status: "completed",
            changes: [{ path: "src/App.tsx", kind: "update" }],
          },
        },
      ]),
    ]);

    expect(planTimeline.at(-1)).toMatchObject({
      type: "activityGroup",
      endedAt: null,
    });
    expect(fileTimeline.at(-1)).toMatchObject({
      type: "activityGroup",
      endedAt: null,
    });
    expect(findLatestLiveActivityGroupKey(planTimeline)).toBeNull();
    expect(findLatestLiveActivityGroupKey(fileTimeline)).toBeNull();
  });

  it("settles stale running tools after a terminal response", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect the graph" },
      ]),
      message("codegraph", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "mcpToolCall",
            id: "codegraph-1",
            status: "running",
            server: "codegraph",
            tool: "codegraph_explore",
            query: "project architecture",
            resultText: null,
            error: null,
            durationMs: null,
          },
        },
      ]),
      message("answer", "assistant", "2026-08-07T12:00:02.000Z", [
        { type: "text", text: "Done", phase: "final_answer" },
      ]),
    ]);

    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      messages: [
        {
          content: [{ activity: { id: "codegraph-1", status: "completed" } }],
        },
      ],
    });
  });

  it("uses correlated turn identities and stable legacy fallbacks", () => {
    const correlated = buildChatTimeline([
      message("user-correlated", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect the turn" },
      ]),
      message("command-correlated", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-correlated",
            command: "git status",
            cwd: ".",
            status: "running",
            exitCode: null,
            output: null,
            correlation: {
              sourceMethod: "item/started",
              diagnosticId: null,
              threadId: "thread-1",
              turnId: "turn-runtime",
              itemId: "command-correlated",
            },
          },
        },
      ]),
    ]);
    expect(correlated[1]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      turnId: "turn-runtime",
      turnKey: "runtime:turn-runtime",
    });

    const legacyMessages = [
      message("user-legacy", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect the legacy turn" },
      ]),
      message("command-legacy", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-legacy",
            command: "git status",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: null,
          },
        },
      ]),
    ];
    const activeLegacy = buildChatTimeline(legacyMessages);
    const completedLegacy = buildChatTimeline([
      ...legacyMessages,
      message("answer-legacy", "assistant", "2026-08-07T12:00:02.000Z", [
        { type: "text", text: "Done", phase: "final_answer" },
      ]),
    ]);
    expect(activeLegacy[1]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      turnId: null,
      turnKey: "legacy:user-legacy",
    });
    expect(completedLegacy[1]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      turnId: null,
      turnKey: "legacy:user-legacy",
    });
  });

  it("collapses recovered commentary and reasoning after a turn summary", () => {
    const timeline = buildChatTimeline([
      message("commentary", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "text",
          text: "I’m inspecting the runtime schema.",
          phase: "commentary",
        },
      ]),
      message("reasoning", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "reasoning",
            id: "reasoning-1",
            status: "completed",
            summary: ["Compared the event unions."],
          },
        },
      ]),
      message("summary", "assistant", "2026-08-07T12:00:03.000Z", [
        {
          type: "activity",
          activity: {
            type: "turnSummary",
            id: "turn:turn-1:summary",
            status: "completed",
            durationMs: 3_000,
            startedAt: 1_786_104_000,
            completedAt: 1_786_104_003,
          },
        },
      ]),
    ]);

    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      messages: [
        { id: "commentary", content: [{ phase: "commentary" }] },
        { id: "reasoning", content: [{ activity: { id: "reasoning-1" } }] },
      ],
    });
  });

  it("collapses commentary and tool groups together when work finishes", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect this project" },
      ]),
      message("commentary-1", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "text",
          text: "I’ll inspect the project structure first.",
          phase: "commentary",
        },
      ]),
      message("command-1", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "ls -la",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: null,
          },
        },
      ]),
      message("commentary-2", "assistant", "2026-08-07T12:00:03.000Z", [
        {
          type: "text",
          text: "The checkout is empty, so I’ll inspect Git next.",
          phase: "commentary",
        },
      ]),
      message("command-2", "assistant", "2026-08-07T12:00:04.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-2",
            command: "git status",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: null,
          },
        },
      ]),
      message("answer", "assistant", "2026-08-07T12:00:37.000Z", [
        { type: "text", text: "The project is empty.", phase: "final_answer" },
      ]),
    ]);

    expect(timeline).toHaveLength(3);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      messages: [
        { id: "commentary-1" },
        { id: "command-1" },
        { id: "commentary-2" },
        { id: "command-2" },
      ],
      startedAt: "2026-08-07T12:00:00.000Z",
      endedAt: "2026-08-07T12:00:37.000Z",
    });
    expect(timeline[2]).toMatchObject({
      type: "message",
      message: { id: "answer" },
    });
  });

  it("uses reasoning activity as a tool-group boundary", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect this project" },
      ]),
      message("command-1", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "rg --files",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: null,
          },
        },
      ]),
      message("reasoning", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "reasoning",
            id: "reasoning-1",
            status: "completed",
            summary: ["The app has a dedicated chat timeline."],
          },
        },
      ]),
      message("command-2", "assistant", "2026-08-07T12:00:03.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-2",
            command: "pnpm test",
            cwd: ".",
            status: "running",
            exitCode: null,
            output: null,
          },
        },
      ]),
    ]);

    expect(timeline).toHaveLength(4);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      messages: [{ id: "command-1" }],
      endedAt: "2026-08-07T12:00:02.000Z",
    });
    expect(timeline[2]).toMatchObject({
      type: "message",
      message: { id: "reasoning" },
    });
    expect(timeline[3]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      messages: [{ id: "command-2" }],
      endedAt: null,
    });
  });

  it("does not reserve transcript rows for empty reasoning boundaries", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect this project" },
      ]),
      message("command-1", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "rg --files",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: null,
          },
        },
      ]),
      message("reasoning", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "reasoning",
            id: "reasoning-1",
            status: "running",
            summary: [],
          },
        },
      ]),
      message("command-2", "assistant", "2026-08-07T12:00:03.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-2",
            command: "pnpm test",
            cwd: ".",
            status: "running",
            exitCode: null,
            output: null,
          },
        },
      ]),
    ]);

    expect(timeline).toHaveLength(2);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      messages: [{ id: "command-1" }, { id: "command-2" }],
      endedAt: null,
    });
  });

  it("keeps notices visible instead of burying them in a tool summary", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect this project" },
      ]),
      message("command", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "pnpm test",
            cwd: ".",
            status: "failed",
            exitCode: 1,
            output: "Tests failed",
          },
        },
      ]),
      message("notice", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "notice",
            id: "notice-1",
            status: "failed",
            level: "error",
            message: "The command failed.",
            details: "Tests failed",
            willRetry: false,
          },
        },
      ]),
    ]);

    expect(timeline).toHaveLength(3);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "tool",
      messages: [{ id: "command" }],
      endedAt: "2026-08-07T12:00:02.000Z",
    });
    expect(timeline[2]).toMatchObject({
      type: "message",
      message: { id: "notice" },
    });
  });

  it("attaches trailing turn metrics to the final answer", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Inspect the runtime" },
      ]),
      message("command", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "command",
            id: "command-1",
            command: "codex --version",
            cwd: ".",
            status: "completed",
            exitCode: 0,
            output: "codex-cli 0.146.1",
          },
        },
      ]),
      message("answer", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "text",
          text: "The runtime is compatible.",
          phase: "final_answer",
        },
      ]),
      message("summary", "assistant", "2026-08-07T12:00:03.000Z", [
        {
          type: "activity",
          activity: {
            type: "turnSummary",
            id: "turn:turn-1:summary",
            status: "completed",
            durationMs: 2_000,
            startedAt: 1_786_104_000,
            completedAt: 1_786_104_002,
          },
        },
      ]),
      message("usage", "assistant", "2026-08-07T12:00:04.000Z", [
        {
          type: "activity",
          activity: {
            type: "usage",
            id: "turn:turn-1:usage",
            status: "completed",
            total: {
              totalTokens: 12_345,
              inputTokens: 10_000,
              cachedInputTokens: 2_000,
              cacheWriteInputTokens: 0,
              outputTokens: 2_345,
              reasoningOutputTokens: 1_000,
            },
            last: {
              totalTokens: 12_345,
              inputTokens: 10_000,
              cachedInputTokens: 2_000,
              cacheWriteInputTokens: 0,
              outputTokens: 2_345,
              reasoningOutputTokens: 1_000,
            },
            modelContextWindow: 100_000,
            contextUsedPercent: 12.3,
          },
        },
      ]),
    ]);

    expect(timeline).toHaveLength(3);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      messages: [{ content: [{ activity: { type: "command" } }] }],
    });
    expect(timeline[2]).toMatchObject({
      type: "message",
      message: { id: "answer" },
      turnMetadata: { durationMs: 2_000, totalTokens: 12_345 },
    });

    const simpleTimeline = buildChatTimeline([
      message("simple-user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Say hello" },
      ]),
      message("simple-answer", "assistant", "2026-08-07T12:00:02.000Z", [
        { type: "text", text: "Hello", phase: "final_answer" },
      ]),
      message("simple-summary", "assistant", "2026-08-07T12:00:03.000Z", [
        {
          type: "activity",
          activity: {
            type: "turnSummary",
            id: "turn:simple:summary",
            status: "completed",
            durationMs: 2_000,
            startedAt: 1_786_104_000,
            completedAt: 1_786_104_002,
          },
        },
      ]),
    ]);
    expect(simpleTimeline.map((entry) => entry.type)).toEqual([
      "message",
      "message",
    ]);
    expect(simpleTimeline[1]).toMatchObject({
      type: "message",
      message: { id: "simple-answer" },
      turnMetadata: { durationMs: 2_000, totalTokens: null },
    });
  });

  it("formats compact final-answer metadata", () => {
    expect(
      formatTurnMetadata({ durationMs: 12_345, totalTokens: 12_345 }),
    ).toBe("12,345tok · 12.3s");
    expect(formatTurnMetadata({ durationMs: 62_000, totalTokens: null })).toBe(
      "1m 2s",
    );
    expect(formatTurnMetadata(null)).toBeNull();
    expect(
      formatTurnMetadata({
        durationMs: 20_000,
        totalTokens: 21_000,
        tokenPerformance: {
          durationMs: 20_000,
          totalTokens: 21_000,
          outputTokens: 1_000,
          outputDurationMs: 10_000,
        },
      }),
    ).toBe("21,000tok · 20s · 50 tok/s real");
    expect(
      formatTurnMetadata({
        durationMs: 0,
        totalTokens: 21_000,
        tokenPerformance: {
          durationMs: 0,
          totalTokens: 21_000,
          outputTokens: 1_000,
          outputDurationMs: null,
        },
      }),
    ).toBe("21,000tok · 0ms");
  });

  it("does not show rate-limit telemetry in the chat timeline", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Run pwd" },
      ]),
      message("commentary", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "text",
          text: "I’ll run only pwd.",
          phase: "commentary",
        },
      ]),
      message("rate-limit", "assistant", "2026-08-07T12:00:02.000Z", [
        {
          type: "activity",
          activity: {
            type: "rateLimit",
            id: "turn:turn-1:rate-limit",
            status: "completed",
            limitId: "codex",
            limitName: null,
            planType: "pro",
            reachedType: null,
            primary: {
              usedPercent: 61,
              windowDurationMins: 300,
              resetsAt: null,
            },
            secondary: null,
          },
        },
      ]),
      message("answer", "assistant", "2026-08-07T12:00:03.000Z", [
        { type: "text", text: "Done.", phase: "final_answer" },
      ]),
    ]);

    expect(timeline).toHaveLength(3);
    expect(timeline[1]).toMatchObject({
      type: "activityGroup",
      kind: "turn",
      messages: [{ id: "commentary" }],
    });
    expect(JSON.stringify(timeline)).not.toContain("rateLimit");
  });

  it("carries metrics emitted before the final answer onto that answer", () => {
    const timeline = buildChatTimeline([
      message("user", "user", "2026-08-07T12:00:00.000Z", [
        { type: "text", text: "Say hello" },
      ]),
      message("summary", "assistant", "2026-08-07T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "turnSummary",
            id: "turn:early:summary",
            status: "completed",
            durationMs: 1_000,
            startedAt: 1_786_104_000,
            completedAt: 1_786_104_001,
          },
        },
      ]),
      message("answer", "assistant", "2026-08-07T12:00:02.000Z", [
        { type: "text", text: "Hello", phase: "final_answer" },
      ]),
    ]);

    expect(timeline).toHaveLength(2);
    expect(timeline[1]).toMatchObject({
      type: "message",
      message: { id: "answer" },
      turnMetadata: { durationMs: 1_000, totalTokens: null },
    });
  });
});
