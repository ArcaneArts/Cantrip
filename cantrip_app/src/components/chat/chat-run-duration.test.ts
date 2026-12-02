import type { ChatMessage, ChatNativeSuspension } from "@cantrip/protocol";
import { describe, expect, it } from "vitest";

import {
  formatRunningAgentDuration,
  resolveRunningAgentStartedAtMs,
} from "./chat-run-duration";

function message(
  role: ChatMessage["role"],
  createdAt: string,
  content: ChatMessage["content"],
): ChatMessage {
  return {
    id: `${role}:${createdAt}`,
    chatId: "chat-1",
    contextKind: "project",
    worktreeId: "worktree-1",
    scratchRootId: null,
    executionLaneId: null,
    sequence: 1,
    role,
    mode: "default",
    content,
    modelId: null,
    modelRouteId: null,
    providerId: null,
    providerName: null,
    providerModelName: null,
    reasoningEffort: null,
    appliedReasoningEffort: null,
    reasoningAdjusted: false,
    createdAt,
  };
}

describe("running agent duration", () => {
  it("keeps the original correlated start across accepted steering and ignores a retired suspension", () => {
    const state = {
      phase: "paused",
      active: { threadId: "thread", turnId: "turn" },
    } as ChatNativeSuspension;
    const rows = [
      message("assistant", "2026-08-23T12:00:01.000Z", [
        {
          type: "activity",
          activity: {
            type: "turnSummary",
            id: "summary",
            status: "running",
            durationMs: null,
            startedAtMs: Date.parse("2026-08-23T12:00:00.000Z"),
            startedAt: null,
            completedAt: null,
            correlation: {
              sourceMethod: "turn/started",
              diagnosticId: null,
              itemId: null,
              threadId: "thread",
              turnId: "turn",
            },
          },
        },
      ]),
      message("user", "2026-08-23T12:04:00.000Z", []),
    ];
    expect(
      resolveRunningAgentStartedAtMs(rows, "2026-08-23T12:04:01.000Z", state),
    ).toBe(Date.parse("2026-08-23T12:00:00.000Z"));
    expect(
      resolveRunningAgentStartedAtMs([], "2026-08-23T12:04:01.000Z", state),
    ).toBeNull();
    expect(
      resolveRunningAgentStartedAtMs(rows, "2026-08-23T12:04:01.000Z", {
        ...state,
        phase: "completed",
      }),
    ).toBe(Date.parse("2026-08-23T12:04:00.000Z"));
  });
  it("prefers the live turn start and accepts epoch seconds", () => {
    const startedAt = 1_787_486_400;
    expect(
      resolveRunningAgentStartedAtMs(
        [
          message("assistant", "2026-08-23T12:00:01.000Z", [
            {
              type: "activity",
              activity: {
                type: "turnSummary",
                id: "turn:1:summary",
                status: "running",
                durationMs: null,
                startedAt,
                completedAt: null,
              },
            },
          ]),
        ],
        "2026-08-23T12:00:00.000Z",
      ),
    ).toBe(startedAt * 1_000);

    const startedAtMs = startedAt * 1_000 + 250;
    expect(
      resolveRunningAgentStartedAtMs(
        [
          message("assistant", "2026-08-23T12:00:01.000Z", [
            {
              type: "activity",
              activity: {
                type: "turnSummary",
                id: "turn:2:summary",
                status: "running",
                durationMs: null,
                startedAt,
                startedAtMs,
                completedAt: null,
              },
            },
          ]),
        ],
        "2026-08-23T12:00:00.000Z",
      ),
    ).toBe(startedAtMs);
  });

  it("waits for a new start when a goal continues without another user prompt", () => {
    const startedAt = Date.parse("2026-08-23T12:00:00.000Z");
    const previousTurn = message("assistant", "2026-08-23T12:00:05.000Z", [
      {
        type: "activity",
        activity: {
          type: "turnSummary",
          id: "previous",
          status: "failed",
          durationMs: 5_000,
          startedAt: null,
          startedAtMs: startedAt,
          completedAt: null,
        },
      },
    ]);
    const rows = [
      message("user", "2026-08-23T12:00:00.000Z", []),
      previousTurn,
    ];
    expect(
      resolveRunningAgentStartedAtMs(rows, "2026-08-23T18:10:00.000Z"),
    ).toBeNull();
    const resumedAt = "2026-08-23T18:10:01.000Z";
    rows.push(
      message("assistant", resumedAt, [
        {
          type: "activity",
          activity: {
            type: "turnSummary",
            id: "resumed",
            status: "running",
            durationMs: null,
            startedAt: null,
            startedAtMs: Date.parse(resumedAt),
            completedAt: null,
          },
        },
      ]),
    );
    expect(
      resolveRunningAgentStartedAtMs(rows, "2026-08-23T18:10:02.000Z"),
    ).toBe(Date.parse(resumedAt));
  });

  it("falls back to the latest turn anchor while activity is starting", () => {
    expect(
      resolveRunningAgentStartedAtMs(
        [
          message("assistant", "2026-08-23T11:59:00.000Z", [
            {
              type: "activity",
              activity: {
                type: "turnSummary",
                id: "turn:stale:summary",
                status: "running",
                durationMs: null,
                startedAt: 1_787_486_340,
                completedAt: null,
              },
            },
          ]),
          message("user", "2026-08-23T12:00:03.000Z", []),
        ],
        "2026-08-23T12:00:04.000Z",
      ),
    ).toBe(Date.parse("2026-08-23T12:00:03.000Z"));
    expect(resolveRunningAgentStartedAtMs([], "invalid")).toBeNull();
  });

  it("formats seconds, minutes, and hours", () => {
    expect(formatRunningAgentDuration(-1)).toBe("0s");
    expect(formatRunningAgentDuration(9_999)).toBe("9s");
    expect(formatRunningAgentDuration(69_000)).toBe("1m 9s");
    expect(formatRunningAgentDuration(3_669_000)).toBe("1h 1m 9s");
  });
});
