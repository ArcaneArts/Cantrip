import {
  inferenceCommandTimingSchema,
  inferenceProviderCommandTimingSchema,
  workerInferenceStatusSchema,
} from "./inference-admission.js";
import { inferenceFailureEvidenceSchema } from "./inference-failure.js";
import { nativeTurnModelAttributionSchema } from "./native-turn-model-attribution.js";
import { z } from "zod";
import { generateLabelResultSchema } from "./labeling.js";
import {
  agentInteractionResolutionCreateSchema,
  encryptedAgentInteractionResolutionCreateSchema,
} from "./agent-interactions.js";
import { computerUseChunkEventSchema } from "./computer-use.js";
import {
  cuaApprovalRequestEventSchema,
  cuaApprovalTerminalSchema,
} from "./computer-use-preview.js";
import {
  chatPlanOpaqueStateSchema,
  chatMessageOpaqueContentSchema,
} from "./communication-content.js";
import {
  surfaceStreamOpaqueSchema,
  surfaceStreamWireRequestSchema,
} from "./surface-stream.js";
import { runConfigurationDefinitionChangeNotificationSchema } from "./run-configuration-operations.js";
import { runConfigurationRuntimeWorkerNotificationSchema } from "./run-configuration-runtime.js";
import {
  workerLinkPeerCandidateNotificationSchema,
  workerLinkPeerSignalNotificationSchema,
} from "./worker-link.js";
import { taskMessageOpaqueContentSchema } from "./tasks.js";
import { taskDispatchWorkerLeaseSchema } from "./task-scheduling.js";
import { codeGraphProjectStatusSchema } from "./worker-capabilities.js";
import { providerAuthStatusObservationSchema } from "./providers.js";
import { projectReplicaJobProgressEventSchema } from "./projects.js";
import { chatContextKindSchema } from "./chats.js";
import {
  agentMessagePhaseSchema,
  agentActivityTimestampSchema,
  agentTokenUsageSchema,
  agentActivitySchema,
} from "./agent-activity.js";
import {
  agentInteractionRuntimeRequestSchema,
  encryptedAgentInteractionRuntimeRequestSchema,
} from "./agent-interactions.js";
import { planStepSchema, pendingPlanQuestionSchema } from "./chat-runtime.js";
import {
  gitOperationObservationStateSchema,
  gitConflictSummarySchema,
} from "./git-actions.js";
import {
  worktreeInventorySchema,
  worktreeStatusResultSchema,
  worktreeObservationTargetSchema,
} from "./worker-worktrees.js";
import {
  agentTurnResultSchema,
  normalizedAgentMessageSchema,
} from "./agent-thread-sync.js";
import {
  workerLogStreamSubscriptionIdSchema,
  workerLogStreamBatchSchema,
} from "./worker-runtime-support.js";
import { workspaceRepositoryDiscoveryProgressSchema } from "./workspace-repository-discovery.js";

const protectedAgentEventTelemetrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("message"),
    phase: agentMessagePhaseSchema.nullable(),
    streaming: z.boolean().optional(),
    turnId: z.string().min(1).nullable(),
  }),
  z.object({
    kind: z.literal("activity"),
    nativeModelAttribution: nativeTurnModelAttributionSchema.optional(),
    activityType: z.string().min(1).max(100),
    reasonCode: z.string().min(1).max(100).nullable().optional(),
    turnId: z.string().min(1).nullable(),
    agentRuntime: z
      .object({
        agentThreadId: z.string().min(1).max(200),
        isRoot: z.boolean(),
        startedAtMs: agentActivityTimestampSchema.nullable(),
        completedAtMs: agentActivityTimestampSchema.nullable(),
        status: z.enum(["running", "completed", "failed"]),
      })
      .strict()
      .nullable()
      .optional(),
  }),
  z.object({
    kind: z.literal("usage"),
    nativeModelAttribution: nativeTurnModelAttributionSchema.optional(),
    usage: agentTokenUsageSchema,
    modelContextWindow: z.number().int().positive().nullable(),
    contextUsedPercent: z.number().min(0).nullable(),
    turnId: z.string().min(1).nullable(),
  }),
  z.object({
    kind: z.literal("checkpoint"),
    turnId: z.string().min(1),
  }),
]);

const protectedChatActivityEventSchema = z.strictObject({
  type: z.literal("agent.protected-message"),
  message: chatMessageOpaqueContentSchema,
  telemetry: protectedAgentEventTelemetrySchema,
});
const protectedTaskActivityEventSchema = z.strictObject({
  type: z.literal("agent.protected-task-message"),
  message: taskMessageOpaqueContentSchema,
  telemetry: protectedAgentEventTelemetrySchema,
});

/** Request-scoped relay for a preview operation's existing protected message.
 * No target, cursor, script, image, or native error data travels in this wrapper. */
export const computerUseActivityEventSchema = z.strictObject({
  type: z.literal("computer-use.activity"),
  operationId: z.string().uuid(),
  event: z.discriminatedUnion("type", [
    protectedChatActivityEventSchema.extend({
      telemetry: z.strictObject({
        kind: z.literal("activity"),
        activityType: z.literal("computerUse"),
        turnId: z.null(),
      }),
    }),
    protectedTaskActivityEventSchema.extend({
      telemetry: z.strictObject({
        kind: z.literal("activity"),
        activityType: z.literal("computerUse"),
        turnId: z.null(),
      }),
    }),
  ]),
});
export type ComputerUseActivityEvent = z.infer<
  typeof computerUseActivityEventSchema
>;

export const inferenceProgressPhaseSchema = z.enum([
  "queued",
  "loading",
  "prefill",
  "generating",
]);

export const inferenceProgressPrecisionSchema = z.enum([
  "exact",
  "estimated",
  "indeterminate",
]);

export const inferenceProgressSourceSchema = z.enum([
  "provider-stream",
  "provider-observer",
  "provider-metrics",
  "worker-estimate",
]);

export const inferenceProgressSnapshotSchema = z
  .object({
    kind: z.literal("progress"),
    requestId: z.string().trim().min(1).max(200),
    cycle: z.number().int().positive().safe(),
    sequence: z.number().int().nonnegative().safe(),
    phase: inferenceProgressPhaseSchema,
    fractionComplete: z.number().min(0).max(1).nullable(),
    completedTokens: z.number().int().nonnegative().safe().nullable(),
    totalTokens: z.number().int().positive().safe().nullable(),
    precision: inferenceProgressPrecisionSchema,
    source: inferenceProgressSourceSchema,
    startedAt: z.iso.datetime(),
    observedAt: z.iso.datetime(),
  })
  .strict()
  .superRefine((progress, context) => {
    if (
      progress.precision === "indeterminate" &&
      progress.fractionComplete !== null
    ) {
      context.addIssue({
        code: "custom",
        message: "Indeterminate progress cannot include a completed fraction.",
        path: ["precision"],
      });
    }
    if (
      progress.precision !== "indeterminate" &&
      progress.fractionComplete === null
    ) {
      context.addIssue({
        code: "custom",
        message: "Determinate progress requires a completed fraction.",
        path: ["precision"],
      });
    }
    if (progress.totalTokens !== null && progress.completedTokens === null) {
      context.addIssue({
        code: "custom",
        message: "A total token count requires a completed token count.",
        path: ["totalTokens"],
      });
    }
    if (
      progress.completedTokens !== null &&
      progress.totalTokens !== null &&
      progress.completedTokens > progress.totalTokens
    ) {
      context.addIssue({
        code: "custom",
        message: "Completed tokens cannot exceed total tokens.",
        path: ["completedTokens"],
      });
    }
    if (Date.parse(progress.startedAt) > Date.parse(progress.observedAt)) {
      context.addIssue({
        code: "custom",
        message: "Inference progress cannot be observed before it starts.",
        path: ["startedAt"],
      });
    }
  });

export const inferenceProgressUpdateSchema = z.discriminatedUnion("kind", [
  inferenceProgressSnapshotSchema,
  z
    .object({
      kind: z.literal("clear"),
      requestId: z.string().trim().min(1).max(200),
      cycle: z.number().int().positive().safe(),
      sequence: z.number().int().nonnegative().safe(),
      observedAt: z.iso.datetime(),
    })
    .strict(),
]);

export const workerEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("agent.council-provider-quota"),
    threadId: z.string().min(1).max(500),
    turnId: z.string().min(1).max(500),
    runtimeGeneration: z.string().min(1).max(200),
  }),
  z
    .object({
      type: z.literal("agent.task-resumed"),
      controlId: z.uuid(),
      inputOperationId: z.uuid(),
      threadId: z.string().min(1).max(500),
      turnId: z.string().min(1).max(500),
    })
    .strict(),
  z
    .object({
      type: z.literal("inference.command-state"),
      sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      state: z.enum(["waiting", "preparing", "running"]),
      /** The correlated operation is durably owned by worker admission. */
      admitted: z.literal(true).optional(),
      timing: inferenceCommandTimingSchema.optional(),
      providerTimings: z
        .array(inferenceProviderCommandTimingSchema)
        .max(10_000)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.automatic-label"),
      chatId: z.string().min(1),
      claimId: z.string().uuid(),
      result: generateLabelResultSchema.nullable(),
    })
    .strict(),
  cuaApprovalRequestEventSchema,
  cuaApprovalTerminalSchema,
  computerUseChunkEventSchema,
  z
    .object({
      type: z.literal("workspace.repositories.discovery-progress"),
      jobId: z.string().uuid(),
      attempt: z.number().int().positive(),
      progress: workspaceRepositoryDiscoveryProgressSchema,
    })
    .strict(),
  z.object({
    type: z.literal("project.replica.progress"),
    jobId: z.string().uuid(),
    attempt: z.number().int().positive(),
    progress: projectReplicaJobProgressEventSchema,
  }),
  z.object({
    type: z.literal("agent.activity"),
    activity: agentActivitySchema,
  }),
  z.object({
    type: z.literal("agent.message"),
    message: normalizedAgentMessageSchema,
  }),
  z
    .object({
      type: z.literal("agent.inference-progress"),
      progress: inferenceProgressUpdateSchema,
    })
    .strict(),
  protectedChatActivityEventSchema,
  protectedTaskActivityEventSchema,
  computerUseActivityEventSchema,
  z.object({ type: z.literal("terminal.ready") }),
  z.object({
    type: z.literal("agent.checkpoint"),
    turnId: z.string().min(1),
    text: z.string(),
  }),
  z.object({
    type: z.literal("agent.plan.updated"),
    turnId: z.string().min(1),
    explanation: z.string().nullable(),
    steps: z.array(planStepSchema),
  }),
  z.object({
    type: z.literal("agent.plan.question"),
    question: pendingPlanQuestionSchema,
  }),
  z.object({
    type: z.literal("agent.plan.question-resolved"),
    questionId: z.string().min(1),
  }),
  z
    .object({
      type: z.literal("agent.plan.protected"),
      turnId: z.string().min(1).nullable(),
      state: chatPlanOpaqueStateSchema,
    })
    .strict(),
  z.object({
    type: z.literal("agent.interaction.requested"),
    request: agentInteractionRuntimeRequestSchema,
  }),
  z.object({
    type: z.literal("agent.interaction.requested.protected"),
    request: encryptedAgentInteractionRuntimeRequestSchema,
  }),
  z.object({
    type: z.literal("agent.interaction.cleared"),
    requestKey: z.string().min(1).max(200),
    resolution: z
      .union([
        agentInteractionResolutionCreateSchema,
        encryptedAgentInteractionResolutionCreateSchema,
      ])
      .optional(),
  }),
  z.object({
    type: z.literal("agent.interaction.expired"),
    requestKey: z.string().min(1).max(200),
  }),
  z
    .object({
      type: z.literal("terminal.output"),
      operationId: surfaceStreamWireRequestSchema.shape.operationId,
      sequence: surfaceStreamWireRequestSchema.shape.sequence,
      protectedData: surfaceStreamOpaqueSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("inference.api.head"),
      stream: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("inference.api.chunk"),
      bytes: z.base64().min(4).max(43_692),
    })
    .strict(),
]);

export const workerEventEnvelopeSchema = z.object({
  kind: z.literal("event"),
  requestId: z.string().min(1),
  event: workerEventSchema,
});

export const workerChatTurnOutcomeNotificationSchema = z
  .object({
    type: z.literal("chat.turn.outcome"),
    nativeLogicalRoot: z
      .object({
        operationId: z.string().min(1),
        operationGeneration: z.string().min(1),
      })
      .strict()
      .optional(),
    chatId: z.string().min(1),
    clientMessageId: z.string().min(1),
    executionLaneId: z.string().min(1),
    contextKind: chatContextKindSchema.default("project"),
    worktreeId: z.string().min(1).nullable(),
    scratchRootId: z.string().min(1).nullable().default(null),
    taskInferenceInputOperationId: z.uuid().optional(),
    taskDispatchFence: taskDispatchWorkerLeaseSchema
      .omit({ leaseExpiresAt: true })
      .optional(),
    outcome: z.discriminatedUnion("ok", [
      z.object({
        ok: z.literal(true),
        result: agentTurnResultSchema,
      }),
      z.object({
        ok: z.literal(false),
        error: z.string().min(1),
        inference: inferenceFailureEvidenceSchema.optional(),
      }),
    ]),
  })
  .superRefine((notification, context) => {
    if (
      (notification.contextKind === "project" &&
        notification.worktreeId !== null &&
        notification.scratchRootId === null) ||
      (notification.contextKind === "standalone" &&
        notification.worktreeId === null &&
        notification.scratchRootId !== null)
    ) {
      return;
    }
    context.addIssue({
      code: "custom",
      message: "Chat turn outcome execution root is invalid.",
      path: ["contextKind"],
    });
  });

export const workerNotificationSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("inference.task-settled"),
      serverId: z.string().min(1).max(200),
      ownerId: z.string().min(1).max(200),
      workerId: z.string().min(1).max(200),
      workerGeneration: z.uuid(),
      inputOperationId: z.uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("inference.status"),
      status: workerInferenceStatusSchema,
    })
    .strict(),
  cuaApprovalTerminalSchema,
  workerLinkPeerSignalNotificationSchema,
  workerLinkPeerCandidateNotificationSchema,
  workerChatTurnOutcomeNotificationSchema,
  z
    .object({
      type: z.literal("chat.thread.changed"),
      threadId: z.string().min(1).max(200),
      revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      changes: z
        .array(z.enum(["turn", "goal", "queue", "plan"]))
        .min(1)
        .max(4),
    })
    .strict(),
  z
    .object({
      type: z.literal("terminal.runtime.observed"),
      managedPreparationGeneration: z.string().uuid().optional(),
      terminalId: z.string().min(1).max(200),
      workerProcessGeneration: z.string().min(1).max(200),
      status: z.literal("exited"),
      executionOutcome: z.enum(["exited", "interrupted", "unknown"]).optional(),
      exitCode: z.number().int(),
      signal: z.number().int().nullable(),
    })
    .strict(),
  workerLogStreamBatchSchema
    .extend({
      type: z.literal("diagnostics.logs.observed"),
      subscriptionId: workerLogStreamSubscriptionIdSchema,
    })
    .strict(),
  z.object({
    type: z.literal("worktree.inventory.observed"),
    projectId: worktreeObservationTargetSchema.shape.projectId,
    sourcePath: worktreeObservationTargetSchema.shape.sourcePath,
    inventory: worktreeInventorySchema,
  }),
  z.object({
    type: z.literal("worktree.status.observed"),
    projectId: worktreeObservationTargetSchema.shape.projectId,
    worktreeId: worktreeObservationTargetSchema.shape.worktreeId,
    sourcePath: worktreeObservationTargetSchema.shape.sourcePath,
    worktreePath: worktreeObservationTargetSchema.shape.worktreePath,
    result: worktreeStatusResultSchema,
  }),
  z
    .object({
      type: z.literal("worktree.filesystem.changed"),
      projectId: worktreeObservationTargetSchema.shape.projectId,
      worktreeId: worktreeObservationTargetSchema.shape.worktreeId,
      sourcePath: worktreeObservationTargetSchema.shape.sourcePath,
      worktreePath: worktreeObservationTargetSchema.shape.worktreePath,
      // Sent over the encrypted filesystem observation stream. Optional for
      // compatibility with workers that only invalidate directory listings.
      changes: z
        .array(
          z
            .object({
              path: z.string().min(1).max(8_192),
              kind: z.enum(["added", "modified", "deleted"]),
            })
            .strict(),
        )
        .max(2_000)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("git.operation.observed"),
      projectId: z.string().uuid(),
      worktreeId: z.string().min(1).max(200),
      operationId: z.string().uuid(),
      sourcePath: worktreeObservationTargetSchema.shape.sourcePath,
      worktreePath: worktreeObservationTargetSchema.shape.worktreePath,
      fingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
      observedAt: z.string().datetime({ offset: true }),
      state: gitOperationObservationStateSchema,
      conflicts: z
        .object({
          files: z.array(gitConflictSummarySchema).max(2_000),
          truncated: z.boolean(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("codegraph.status.observed"),
      status: codeGraphProjectStatusSchema,
    })
    .strict(),
  runConfigurationRuntimeWorkerNotificationSchema,
  runConfigurationDefinitionChangeNotificationSchema,
  providerAuthStatusObservationSchema,
]);

const directWorkerEventTypes = new Set<WorkerEvent["type"]>([
  "agent.activity",
  "agent.inference-progress",
  "agent.message",
  "agent.protected-message",
  "agent.protected-task-message",
]);

export const directWorkerNotificationTopics = new Map<
  WorkerNotification["type"],
  "filesystem" | "runtime" | "worktree"
>([
  ["worktree.filesystem.changed", "filesystem"],
  ["worktree.inventory.observed", "worktree"],
  ["worktree.status.observed", "worktree"],
  ["git.operation.observed", "worktree"],
  ["terminal.runtime.observed", "runtime"],
  ["codegraph.status.observed", "runtime"],
  ["project.run-configuration-runtime.observed", "runtime"],
  ["project.run-configuration-definitions.changed", "runtime"],
]);

export function workerEventIsProvisional(event: WorkerEvent): boolean {
  if (!directWorkerEventTypes.has(event.type)) return false;
  if (event.type === "agent.message") {
    return (
      event.message.streaming === true || event.message.phase === "commentary"
    );
  }
  if (
    event.type === "agent.protected-message" ||
    event.type === "agent.protected-task-message"
  ) {
    return (
      event.telemetry.kind === "activity" ||
      event.telemetry.kind === "usage" ||
      (event.telemetry.kind === "message" &&
        (event.telemetry.streaming === true ||
          event.telemetry.phase === "commentary"))
    );
  }
  return true;
}

export type WorkerEvent = z.infer<typeof workerEventSchema>;
export type InferenceProgressPhase = z.infer<
  typeof inferenceProgressPhaseSchema
>;
export type InferenceProgressPrecision = z.infer<
  typeof inferenceProgressPrecisionSchema
>;
export type InferenceProgressSource = z.infer<
  typeof inferenceProgressSourceSchema
>;
export type InferenceProgressSnapshot = z.infer<
  typeof inferenceProgressSnapshotSchema
>;
export type InferenceProgressUpdate = z.infer<
  typeof inferenceProgressUpdateSchema
>;
export type WorkerEventEnvelope = z.infer<typeof workerEventEnvelopeSchema>;
export type WorkerNotification = z.infer<typeof workerNotificationSchema>;
