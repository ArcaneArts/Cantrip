import { describe, expect, expectTypeOf, it } from "vitest";

import * as protocol from "./index.js";
import {
  workerCommandSchema,
  workerEventSchema,
  workerNotificationSchema,
} from "./index.js";
import type {
  AgentActivity,
  AgentInteractionRequest,
  BrowserSummary,
  CantripMcpBinding,
  CantripVersion,
  ChatRelocationJobSummary,
  ChatSummary,
  ChatTurnCreate,
  ChatFileReferencesResult,
  CodeTabSummary,
  CodexCustomizationInventory,
  DatabaseEngine,
  ExecutionTarget,
  ExternalChatTranscript,
  GitHistory,
  GitDiffFileSide,
  GitManagedOperationResponse,
  GithubInboxList,
  GithubAgentWorkflowContext,
  GithubPullRequestAgentContext,
  GithubPullRequestDetail,
  ProjectSummary,
  ProviderModelCatalogEntry,
  RemoteDesktopSummary,
  RemoteSurfaceCapabilities,
  SettingsBundle,
  SkillSummary,
  TerminalSummary,
  TunnelSummary,
  WorkerCommand,
  WorkerEvent,
  WorkerNotification,
  WorkerServerEnvelope,
  WorkerSummary,
  WorktreeInventory,
} from "./index.js";

function stableFingerprint(value: unknown) {
  const input = JSON.stringify(value);
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < input.length; index += 1) {
    const character = input.charCodeAt(index);
    first = Math.imul(first ^ character, 0x01000193);
    second = Math.imul(second ^ character, 0x85ebca6b);
  }
  const firstHex = (first >>> 0).toString(16).padStart(8, "0");
  const secondHex = (second >>> 0).toString(16).padStart(8, "0");
  return `${firstHex}${secondHex}:${input.length}`;
}

// Reviewed retirement of selectable workspace profiles. Preserve the unrelated
// export baseline while asserting the removed APIs stay absent.
const retiredWorkspaceProfileExports = [
  "workspaceLayoutProfilePlacement",
  "workspaceLayoutProfileSchema",
];
// Reviewed removal of the embedded workbench. Adding these names back only to
// the historical fingerprint keeps every unrelated compatibility assertion intact.
const retiredWorkbenchExports = [
  "CODE_MAX_WEBSOCKET_MESSAGE_BYTES",
  "CODE_SETTINGS_OPERATION",
  "CODE_SETTINGS_PROFILE_ID",
  "codeAgentTurnNotificationResultSchema",
  "codeAgentTurnPreparationResultSchema",
  "codeAgentTurnPreparationSessionSchema",
  "codeAttachmentCreateSchema",
  "codeAttachmentSchema",
  "codeCapabilitiesSchema",
  "codeDirtyEditorSchema",
  "codeEditorBuildSchema",
  "codeInstallVsixResultSchema",
  "codeOpenExtensionsRequestSchema",
  "codeOpenExtensionsResultSchema",
  "codeOpenFileRequestSchema",
  "codeOpenFileResultSchema",
  "codeOpenSettingsRequestSchema",
  "codeOpenSettingsResultSchema",
  "codePresentationSchema",
  "codePresentationUpdateSchema",
  "codeProbeResultSchema",
  "codeProtectedAttachmentCreateSchema",
  "codeProtectedAttachmentIntentSchema",
  "codeProtectedAttachmentWireSchema",
  "codeRuntimeStatusSchema",
  "codeSaveAllResultSchema",
  "codeSaveBeforeAgentTurnSchema",
  "codeSessionAttachmentCreateSchema",
  "codeSessionAttachmentWireSchema",
  "codeSessionListSchema",
  "codeSessionRouteBasePath",
  "codeSessionRouteGrantSchema",
  "codeSessionStatusSchema",
  "codeSessionSummarySchema",
  "codeSettingsContentContext",
  "codeSettingsInvalidationSchema",
  "codeSettingsPayloadSchema",
  "codeSettingsProfileIdSchema",
  "codeSettingsPublicStatusSchema",
  "codeSettingsReservedKeys",
  "codeSettingsResolutionSchema",
  "codeSettingsResolveRequestSchema",
  "codeSettingsRevisionConflictSchema",
  "codeSettingsScopeId",
  "codeSettingsStoredProfileSchema",
  "codeSettingsSyncStateSchema",
  "codeSettingsSynchronizeRequestSchema",
  "codeSettingsUploadSchema",
  "codeSettingsWorkbenchAttachmentCreateSchema",
  "codeSettingsWorkbenchAttachmentWireSchema",
  "codeSettingsWorkbenchOpenResultSchema",
  "codeSettingsWorkbenchSessionAttachmentCreateSchema",
  "codeSettingsWorkbenchSharedAttachmentWireSchema",
  "codeSettingsWorkerStatusSchema",
  "codeSharedAttachmentWireSchema",
  "codeSharedTransportProtocolVersionSchema",
  "codeTabStatusSchema",
  "codeThemeModeSchema",
  "codeThemeUpdateSchema",
  "codeTransportCandidateSchema",
  "codeTransportRevokeCommandSchema",
  "codeTransportRevokeResultSchema",
  "codeTransportRouteAuthorizeCommandSchema",
  "codeTransportRouteAuthorizeResultSchema",
  "codeTransportRouteRevokeCommandSchema",
  "codeTransportRouteRevokeResultSchema",
  "codeTransportSchema",
  "codeTransportWireSchema",
  "codeWorkbenchActiveEditorSchema",
  "codeWorkbenchAgentStatusSchema",
  "codeWorkbenchGitStateSchema",
  "codeWorkbenchStateSchema",
  "explorerCodeAttachmentCreateSchema",
  "explorerCodeProtectedAttachmentCreateSchema",
  "explorerCodeSessionAttachmentCreateSchema",
  "isForwardableCodeWebSocketCloseCode",
  "parseCodeSessionRoutePath",
  "protectedCodeSettingsRecordSchema",
  "unavailableCodeCapabilities",
];
// Reviewed durable suspension contracts and privacy-preserving projections.
const nativeSuspensionExports = [
  "chatNativeSuspension",
  "chatNativeSuspensionSchema",
  "isNativeSuspensionResumable",
  "nativeSuspensionActiveTurnSchema",
  "nativeSuspensionActorSchema",
  "nativeSuspensionErrorSchema",
  "nativeSuspensionEvidenceSchema",
  "nativeSuspensionExecutionAdmissionResultSchema",
  "nativeSuspensionExecutionAdmissionSchema",
  "nativeSuspensionPhaseSchema",
  "nativeSuspensionRecordSchema",
  "nativeSuspensionTargetSchema",
  "nativeTurnSuspensionSchema",
  "storedChatNativeSuspension",
];
const cuaRuntimeExports = [
  "CUA_CHUNK_BYTES",
  "CUA_CONTROL_BYTES",
  "CUA_MAX_CHUNKS",
  "CUA_REQUIRED_OPERATIONS",
  "MANAGED_CUA_MCP_NAME",
  "computerUseActionSchema",
  "computerUseActivityEventSchema",
  "computerUseChunkEventSchema",
  "computerUseHttpResultSchema",
  "computerUseOperationSchema",
  "computerUseRequestSchema",
  "computerUseResponseSchema",
  "computerUseResultContentSchema",
  "cuaAgentObservationSchema",
  "cuaAgentSourceSchema",
  "cuaAgentSourcesSchema",
  "cuaApprovalRequestEventSchema",
  "cuaApprovalTerminalSchema",
  "cuaBindingSchema",
  "cuaCapabilitiesSchema",
  "cuaControlsResultSchema",
  "cuaCursorAppearanceSchema",
  "cuaIdSchema",
  "cuaImageSchema",
  "cuaInputCommandSchema",
  "cuaInputReceiptSchema",
  "cuaInputResultSchema",
  "cuaInventorySchema",
  "cuaPointSchema",
  "cuaPreviewAuthoritySchema",
  "cuaPreviewBindingSchema",
  "cuaPreviewLeaseSchema",
  "cuaPreviewRevocationSchema",
  "cuaPreviewStopSchema",
  "cuaPreviewStoppedSchema",
  "cuaScopeSchema",
  "cuaSessionResultSchema",
  "cuaSessionSchema",
  "cuaSnapshotSchema",
  "cuaTargetReferenceSchema",
  "cuaTargetSchema",
  "workerComputerUseApprovalResponseCommandSchema",
  "workerComputerUseCommandSchema",
  "workerComputerUsePreviewOpenCommandSchema",
  "workerComputerUsePreviewRevokeCommandSchema",
  "workerComputerUsePreviewStopCommandSchema",
];

// Reviewed additions since the original CUA public-surface baseline at 9c7147979.
// Keep the original baseline fingerprint: additions must not hide removed or
// renamed legacy exports. These cover effects/timelines, context compaction,
// and the managed native session, history, queue, settings and command contracts.
const managedRuntimeExports = [
  "CUA_EFFECTS",
  "CUA_EFFECT_OFF",
  "CUA_MAX_SCRIPT_BYTES",
  "CUA_MAX_TIMELINE_FRAMES",
  "CUA_MAX_TIMELINE_MS",
  "authenticatedNativeModelAttributionSchema",
  "cantripMcpContextCompactInputSchema",
  "cantripMcpContextCompactResultSchema",
  "cantripMcpContextWindowSchema",
  "classifyManagedNativeMethod",
  "cuaEffectConfigurationSchema",
  "cuaEffectIdSchema",
  "cuaEffectPreferencesSchema",
  "cuaEffectStatusSchema",
  "cuaEffectWorkerStatusSchema",
  "effectiveCuaEffects",
  "emptyNativeBehaviorAttribution",
  "encryptedQueuedPromptQueueSchema",
  "managedChatPreparationSchema",
  "managedNativeMethods",
  "managedNativeServerRequests",
  "managedQueueClaimSchema",
  "managedQueueImportAckSchema",
  "managedQueueImportRecordSchema",
  "managedQueueImportResultSchema",
  "managedQueueImportSchema",
  "managedQueueLookupResultSchema",
  "managedQueueLookupSchema",
  "managedQueueMutateSchema",
  "managedQueueMutationResultSchema",
  "managedQueueMutationSchema",
  "managedQueuePendingImportSchema",
  "managedQueueReadSchema",
  "managedQueueSnapshotSchema",
  "managedQueueStartReceiptResultSchema",
  "managedQueueStartReceiptSchema",
  "managedSessionContextSchema",
  "managedSessionSubagentDefaultsSchema",
  "mergeNativeBehaviorAttribution",
  "nativeAccountDefaultsCommandSchema",
  "nativeAccountDefaultsContextSchema",
  "nativeAccountDefaultsRequestSchema",
  "nativeAccountDefaultsResponseSchema",
  "nativeAccountDefaultsResultSchema",
  "nativeAccountDefaultsSnapshotSchema",
  "nativeAccountDefaultsValuesSchema",
  "nativeAccountDefaultsWriteSchema",
  "nativeBehaviorAttributionSchema",
  "nativeChatModelInventoryQuerySchema",
  "nativeChatModelInventorySchema",
  "nativeCommandAdmissionResultSchema",
  "nativeCommandAdmissionSchema",
  "nativeCommandContinuationSchema",
  "nativeCommandDispatchSchema",
  "nativeCommandEventSchema",
  "nativeCommandExecutionSchema",
  "nativeCommandIntentSchema",
  "nativeCommandReceiptSchema",
  "nativeCommandSessionSchema",
  "nativeCommandSettlementResultSchema",
  "nativeCommandSettlementSchema",
  "nativeHistoryArchivePageSchema",
  "nativeHistoryArchiveReadSchema",
  "nativeHistoryBatchArchivePageSchema",
  "nativeHistoryBatchArchiveReadSchema",
  "nativeHistoryBatchRejectionSchema",
  "nativeHistoryBindingOpenResultSchema",
  "nativeHistoryBindingOpenSchema",
  "nativeHistoryBindingSchema",
  "nativeHistoryCommitReceiptSchema",
  "nativeHistoryIngestSchema",
  "nativeHistoryItemEvidenceSchema",
  "nativeHistoryItemIdentitySchema",
  "nativeHistoryItemMappingSchema",
  "nativeHistoryPreparedBatchSchema",
  "nativeHistoryResolveResultSchema",
  "nativeHistoryResolveSchema",
  "nativeHistoryTurnArchivePageSchema",
  "nativeHistoryTurnArchiveReadSchema",
  "nativeHistoryTurnReadIdentitySchema",
  "nativeHistoryTurnReadRequestSchema",
  "nativeHistoryTurnReadResponseSchema",
  "nativeHistoryTurnSchema",
  "nativeHistoryUsageSchema",
  "nativeInitialTurnSettingsSchema",
  "nativeModelAttributionSchema",
  "nativeModelInventoryRequestSchema",
  "nativeModelInventorySchema",
  "nativePendingRequestSchema",
  "nativePermissionPolicyClaimSchema",
  "nativePermissionPolicySchema",
  "nativePermissionTransitionResolutionSchema",
  "nativePermissionTransitionResolveSchema",
  "nativePermissionUpdateCommandSchema",
  "nativeResponseUsageCountsSchema",
  "nativeRuntimeHandoffConfigurationRequestSchema",
  "nativeRuntimeHandoffConfigurationSchema",
  "nativeRuntimeHandoffInventorySchema",
  "nativeRuntimeHandoffPreparedSchema",
  "nativeRuntimeHandoffRequestSchema",
  "nativeRuntimeHandoffStateSchema",
  "nativeRuntimeHandoffWorkerRequestSchema",
  "nativeSettingsApplicationSchema",
  "nativeSettingsBindingSchema",
  "nativeSettingsEvidenceResultSchema",
  "nativeSettingsEvidenceSchema",
  "nativeSettingsIntentSchema",
  "nativeSettingsObservationReceiptSchema",
  "nativeSettingsObservationRequestSchema",
  "nativeSettingsPatchSchema",
  "nativeSettingsPendingSchema",
  "nativeSettingsReadScopeSchema",
  "nativeSettingsRefreshRequestSchema",
  "nativeSettingsSnapshotContextSchema",
  "nativeSettingsStateSchema",
  "nativeSettingsUpdateCommandSchema",
  "nativeSettingsUpdateContextSchema",
  "nativeSettingsUpdateReceiptSchema",
  "nativeSettingsUpdateRequestSchema",
  "nativeSettingsVersionSchema",
  "nativeThreadSettingsSchema",
  "nativeTurnModelAttributionSchema",
  "nativeTurnRecoveryObservationSchema",
  "permissionTransitionSchema",
  "protectedNativeSettingsSnapshotSchema",
  "reconcileNativeHistoryUsage",
  "resolveNativeModelSelection",
  "summarizeNativeBehaviorAttribution",
  "workerComputerUseEffectsCommandSchema",
];

const accountCreditsExports = [
  "providerCreditBalance",
  "providerCreditsSnapshotSchema",
  "shouldUseChatGptCredits",
];

const labelingExports = [
  "generateLabelCommandSchema",
  "generateLabelResultSchema",
  "labelKindSchema",
  "labelWordLimit",
  "labelingInputSchema",
  "labelingInstructions",
  "lowestLabelingEffort",
  "normalizeGeneratedLabel",
];

// Reviewed read-only Git summary for Task counters; preserve legacy exports.
const gitChangeSummaryExports = [
  "gitChangeSummaryRequestSchema",
  "gitChangeSummarySchema",
];

const browserCursorExports = [
  "browserAgentCursorSchema",
  "cantripMcpWebSessionPointerInputSchema",
  "remoteCursorSpriteSchema",
];

const taskGoalHandoffExports = [
  "TASK_FINALIZER_GOAL_PROMPT_LIMIT",
  "TASK_NATIVE_GOAL_OBJECTIVE_LIMIT",
];

// Reviewed encrypted Task conversation additions from #2001.
const taskConversationExports = [
  "encryptedConversationPromptSubmitResultSchema",
];

// Reviewed file-tree additions from #1992; preserve the legacy fingerprints.
const chatFileReferencesExports = [
  "chatFileReferencesRequestContentSchema",
  "chatFileReferencesResultContentSchema",
];

const managedWorkerCommands = [
  "chat.account-defaults",
  "chat.automation.resume",
  "chat.goal.recover",
  "chat.native-control",
  "chat.native-logical.cancel",
  "chat.native-logical.complete",
  "chat.permissions.update",
  "chat.queue.changed",
  "chat.queue.execute",
  "chat.queue.prepare",
  "chat.runtime.handoff",
  "chat.settings.read",
  "chat.settings.update",
  "computer-use.effects.sync",
  "task.message.protect",
  "terminal.prepare-state",
];
const editorBindingExports = [
  "explorerFileBindingSchema",
  "explorerOperationWireRequestSchema",
  "standaloneChatFileBindingSchema",
];
const taskRecoveryExports = ["taskRecoveryStartSchema"];
// Reviewed additive traffic constants from #2204, omitted from its export list.
const liveTrafficExports = [
  "ACCOUNT_LIVE_TRAFFIC_MAX_SAMPLES",
  "ACCOUNT_LIVE_TRAFFIC_SAMPLE_INTERVAL_SECONDS",
  "ACCOUNT_LIVE_TRAFFIC_WINDOW_SECONDS",
];
const workspaceOwnershipExports = [
  "WorkspaceCommandError",
  "applyWorkspaceCommand",
  "seedWorkspaceOwnership",
  "workspaceActionSchema",
  "workspaceCommandSchema",
  "workspaceOwnershipSchema",
  "workspacePaneSchema",
  "workspaceReceiptSchema",
  "workspaceSeedRequestSchema",
  "workspaceTabSchema",
  "workspaceWindowSchema",
];
const taskAutomaticRetryExports = [
  "taskAutomaticRetrySchema",
  "taskFailureKindForError",
  "taskFailureKindSchema",
];
const fileDocumentExports = [
  "fileDocumentCreateSchema",
  "fileDocumentPrivateStateOpaqueSchema",
  "fileDocumentPrivateStateProtectedContentSchema",
  "fileDocumentWireListSchema",
  "fileDocumentWireSummarySchema",
];
const conversationViewExports = [
  "migrateWorkspaceConversationViews",
  "projectPaneViews",
  "workspaceContentSelectionSchema",
  "workspaceConversationViewSchema",
  "workspacePaneViews",
  "workspaceSelectedViewId",
];
const conversationCatalogExports = [
  "archivedConversationWireSummarySchema",
  "conversationCatalogQuerySchema",
  "conversationCatalogWirePageSchema",
  "conversationCursorSchema",
  "conversationRestoreSchema",
  "conversationUsageResultSchema",
  "conversationUsageSchema",
  "conversationWireSummarySchema",
];
const legacyFileImportExports = [
  "importWorkspaceLegacyFiles",
  "workspaceLegacyFileImportReceiptSchema",
  "workspaceLegacyFileImportRequestSchema",
  "workspaceLegacyFileImportSchema",
];
const logTailExports = [
  "LOG_TAIL_PAGE_BYTES",
  "explorerLogTailSchema",
  "logTailCursorSchema",
];
const textPreviewExports = [
  "TEXT_PREVIEW_BYTES_LIMIT",
  "TEXT_PREVIEW_PAGE_BYTES",
  "TEXT_PREVIEW_PAGE_LINES",
  "explorerTextPreviewPageSchema",
];
const binaryFileExports = [
  "BINARY_FILE_PAGE_BYTES",
  "explorerBinaryPageSchema",
  "explorerBinaryReadSchema",
];
const explorerFileImportExports = ["EXPLORER_FILE_IMPORT_CHUNK_BYTES"];
const binaryWriteExports = [
  "BINARY_WRITE_CHUNK_BYTES",
  "binaryWriteAbortSchema",
  "binaryWriteBeginSchema",
  "binaryWriteChunkSchema",
  "binaryWriteCommitSchema",
  "binaryWriteReceiptSchema",
  "binaryWriteStatusSchema",
  "binaryWriteVersionSchema",
];

const alertExports = [
  "agentAlertMutationWireSchema",
  "cantripMcpAlertRaiseInputSchema",
  "cantripMcpAlertResolveInputSchema",
  "projectGoalSnapshotSchema",
  "projectGoalObservationSchema",
  "projectGoalObservationResultSchema",
  "projectAlertChangeSchema",
  "projectAlertCountsSchema",
  "projectAlertDetailSchema",
  "projectAlertKindSchema",
  "projectAlertPageSchema",
  "projectAlertProjectionSchema",
  "projectAlertProtectedDetailSchema",
  "projectAlertQuerySchema",
  "projectAlertSchema",
  "projectAlertSourceSchema",
  "projectAlertTargetSchema",
].sort();

const agentChatExports = [
  "agentChatReadWireSchema",
  "agentChatRuntimeText",
  "agentChatSendWireSchema",
  "agentChatWireDescriptorSchema",
  "cantripMcpChatListInputSchema",
  "cantripMcpChatReadInputSchema",
  "cantripMcpChatSendInputSchema",
  "cantripMcpChatWaitInputSchema",
  "chatCommunicationSchema",
  "uniqueChatCommunicationMessages",
].sort();

const cantripOsExports = [
  "cantripOsSystemCreateSchema",
  "cantripOsSystemControlSchema",
  "cantripOsSystemTargetSummarySchema",
  "cantripOsSystemStatusSchema",
  "cantripOsSystemSummarySchema",
  "cantripOsSystemListQuerySchema",
  "cantripOsSystemPageSchema",
  "CANTRIP_OS_SYSTEM_RESULT_BYTES",
  "cantripOsSystemScopeSchema",
  "cantripOsSystemTargetSchema",
  "cantripOsSystemReferenceSchema",
  "cantripOsSystemBaseImageSchema",
  "cantripOsSystemSourceSchema",
  "cantripOsSystemOperationCommandSchema",
  "cantripOsSystemWorkerCommandSchema",
  "workerCantripOsSystemCommandSchemas",
  "cantripOsSystemStatusResultSchema",
  "cantripOsSystemOperationContextSchema",
  "cantripOsSystemProtectedOperationResultSchema",
  "cantripOsSystemRootReceiptSchema",
  "cantripOsSystemOperationResultSchema",
  "cantripOsSystemPrivateOperationResultSchema",
  "cantripOsPackageTargetSummarySchema",
  "cantripOsPackageStatusSchema",
  "cantripOsPackageCreateSchema",
  "cantripOsPackageControlSchema",
  "cantripOsPackageSummarySchema",
  "cantripOsPackageListQuerySchema",
  "cantripOsPackagePageSchema",
  "CANTRIP_OS_PACKAGE_PRIVATE_BYTES",
  "cantripOsGuestPackageRecordSchema",
  "cantripOsGuestPackageRequestSchema",
  "cantripOsPackageArtifactSchema",
  "cantripOsPackageArtifactsSchema",
  "cantripOsPackageCatalogResultSchema",
  "cantripOsPackageCryptoContextSchema",
  "cantripOsPackageExpectedSchema",
  "cantripOsPackageInstalledSchema",
  "cantripOsPackageManifestSchema",
  "cantripOsPackageNameSchema",
  "cantripOsPackageOperationCommandSchema",
  "cantripOsPackageOperationResultSchema",
  "cantripOsPackagePrivateResultSchema",
  "cantripOsPackageProbeSchema",
  "cantripOsPackageProtectedResultSchema",
  "cantripOsPackageScopeSchema",
  "cantripOsPackageShaSchema",
  "cantripOsPackageTargetSchema",
  "cantripOsPackageWorkerCommandSchema",
  "workerCantripOsPackageCommandSchemas",

  "cantripOsDesktopActionSchema",
  "cantripOsGuestDesktopTargetSchema",
  "cantripOsDesktopScopeSchema",
  "cantripOsGuestDesktopRequestSchema",
  "cantripOsGuestDesktopReceiptSchema",
  "cantripOsGuestDesktopResultSchema",
  "workerCantripOsDesktopCommandSchemas",
  "cantripOsDesktopWorkerCommandSchema",
  "cantripOsDesktopReceiptSchema",
  "cantripOsDesktopOperationResultSchema",
  "cantripOsDesktopCreateSchema",
  "cantripOsDesktopTargetSummarySchema",
  "cantripOsDesktopStatusSchema",
  "cantripOsDesktopSummarySchema",
  "cantripOsDesktopListQuerySchema",
  "cantripOsDesktopPageSchema",
  "cantripOsWorkspaceOperationSummarySchema",
  "cantripOsWorkspaceOperationListQuerySchema",
  "cantripOsWorkspaceOperationPageSchema",

  "cantripOsDockerCarrierSchema",
  "cantripOsPowerActionSchema",
  "cantripOsPowerEvidenceSchema",
  "cantripOsPowerObservationSchema",
  "cantripOsPowerTargetSchema",
  "workerCantripOsPowerCommandSchemas",
  "cantripOsPowerWorkerCommandSchema",
  "cantripOsPowerReceiptSchema",
  "cantripOsPowerOperationResultSchema",
  "cantripOsPowerCreateSchema",
  "cantripOsPowerTargetSummarySchema",
  "cantripOsPowerStatusSchema",
  "cantripOsPowerSummarySchema",
  "cantripOsPowerListQuerySchema",
  "cantripOsPowerPageSchema",

  "CANTRIP_OS_BACKUP_CHUNK_BYTES",
  "CANTRIP_OS_BACKUP_METADATA_BYTES",
  "CANTRIP_OS_BACKUP_END_BYTES",
  "cantripOsBackupAdmissionSchema",
  "cantripOsBackupCaptureCommandSchema",
  "cantripOsBackupListQuerySchema",
  "cantripOsBackupObserveCommandSchema",
  "cantripOsBackupOperationResultSchema",
  "cantripOsBackupPageSchema",
  "cantripOsBackupPhaseSchema",
  "cantripOsBackupPrivateRequestSchema",
  "cantripOsBackupPrivateResultSchema",
  "cantripOsBackupRecoverySchema",
  "cantripOsBackupRequestEnvelopeSchema",
  "cantripOsBackupRequestSequence",
  "cantripOsBackupResetCommandSchema",
  "cantripOsBackupResponseEnvelopeSchema",
  "cantripOsBackupResponseSequence",
  "cantripOsBackupRestoreCommandSchema",
  "cantripOsBackupRollbackCommandSchema",
  "cantripOsBackupSourceSchema",
  "cantripOsBackupSummarySchema",
  "cantripOsBackupWorkerCommandSchema",
  "cantripOsBackupWorkspaceSchema",
  "cantripOsResetPathsSchema",
  "workerCantripOsBackupCommandSchemas",
  "cantripOsBackupCryptoContextSchema",
  "cantripOsBackupFrameSchema",
  "cantripOsBackupFileHeaderSchema",
  "cantripOsBackupArchiveMetadataSchema",
  "cantripOsBackupEndSchema",
  "cantripOsRecoveryRequestSchema",
  "cantripOsRecoveryResultSchema",
  "tunnelOsPrepareResultSchema",
  "cantripOsDesktopPlacement",
  "cantripOsDesktopPlacementSchema",
  "cantripOsRunDefinitionRequestSchema",
  "cantripOsRunDefinitionWorkerCommandSchema",
  "cantripOsRunDefinitionApiSchema",
  "cantripOsRunDefinitionResponseSchema",
  "cantripOsRunPrimarySchema",
  "cantripOsRunRootsSchema",
  "cantripOsRunLaunchSchema",
  "cantripOsRunCaptureSchema",
  "cantripOsRunSelectionSchema",
  "cantripOsRunSourceSchema",
  "workerCantripOsRunCommandSchemas",
  "cantripOsDispatchScopeSchema",
  "cantripOsSourceDispatchScopeSchema",
  "cantripOsExecutionSchema",
  "cantripOsExecutionScopeSchema",
  "cantripOsProvisionIntentSchema",
  "cantripOsProvisionRequestContentSchema",
  "cantripOsObservedInstanceSchema",
  "cantripOsSourceReceiptSchema",
  "cantripOsOperationResultSchema",
  "workerCantripOsCommandSchemas",
  "cantripOsInspectSchema",
  "cantripOsWorkspaceCreateSchema",
  "cantripOsBindingCreateSchema",
  "cantripOsExistingSourceCreateSchema",
  "cantripOsProvisionSchema",
  "cantripOsAttachSchema",
  "cantripOsDependencyOverlaySchema",
  "cantripOsDependencyOverlaysSchema",
  "cantripOsGuestPathSchema",
  "cantripOsInstanceSummarySchema",
  "cantripOsProjectSourceSummarySchema",
  "cantripOsProjectWorktreeSummarySchema",
  "cantripOsSourceBindingSummarySchema",
  "cantripOsTransportSchema",
  "cantripOsWorkspaceObservationSchema",
  "cantripOsWorkspaceSummarySchema",
  "projectSourceLocationSchema",
].sort();

const agentTaskExports = [
  "agentTaskCreateWireSchema",
  "agentTaskStatusWireSchema",
  "agentTaskWireDescriptorSchema",
  "cantripMcpTaskCreateInputSchema",
  "cantripMcpTaskListInputSchema",
  "cantripMcpTaskStatusInputSchema",
  "cantripMcpTaskWaitInputSchema",
].sort();

const inferenceAdmissionExports = [
  "DEFAULT_MAX_CONCURRENT_INFERENCE",
  "inferenceOperationStatusSchema",
  "inferencePoolStatusSchema",
  "inferenceTicketStateSchema",
  "providerInferenceConfigurationSchema",
  "providerInferenceCatalogSchema",
  "providerInferenceLimitSchema",
  "providerInferenceRevisionSchema",
  "workerInferenceStatusSchema",
].sort();

// Reviewed provider setup exports and the claimed initial-label command.
const providerSetupAndLabelExports = [
  "initialLabelCommandSchema",
  "isAccountProviderKind",
  "modelProviderKinds",
  "providerDefinitions",
  "providerSetupDefinition",
].sort();

// Reviewed additive endpoint discovery surface; legacy assertions stay intact.
const endpointProviderExports = [
  "endpointModelInventoryItemSchema",
  "endpointModelInventorySchema",
  "endpointProviderKinds",
  "isWorkerEndpointProviderKind",
  "nativeEndpointProviderKinds",
  "providerUsesChatCompletions",
].sort();

// Reviewed native recovery identities/results and additive timing metadata.
const inferenceRecoveryExports = [
  "nativeGoalRecoveryAdmissionSchema",
  "nativeGoalRecoveryFenceResultSchema",
  "nativeGoalRecoveryFenceSchema",
  "nativeGoalRecoveryReceiptSchema",
  "nativeGoalRecoverySchema",
  "nativeGoalRecoverySourceSchema",
  "nativeGoalRecoveryWithdrawalSchema",
  "TASK_GOAL_OUTCOME_MAX_BYTES",
  "inferenceNativeExecutionSchema",
  "taskGoalOutcomeCommitSchema",
  "taskGoalOutcomeDeliverySchema",
  "inferenceFailureEvidenceSchema",
  "inferenceJournalIdentitySchema",
  "inferenceJournalRecordSchema",
  "inferenceNeverStarted",
  "inferenceRecoveryIdentitySchema",
  "inferenceTimingSchema",
  "nativeInferenceRecoveryResultSchema",
  "nativeInferenceRecoverySchema",
  "taskInferenceInputDispatchResultSchema",
  "taskInferenceInputDispatchSchema",
  "taskInferenceInputReceiptSchema",
].sort();

const taskSuspensionExports = [
  "nativeSuspensionTaskGoalCycleSchema",
  "nativeSuspensionTaskRoundSchema",
  "taskGoalCycleSuspensionSourceSchema",
  "taskPauseRuntimeStateSchema",
  "taskTurnResumptionSchema",
  "taskTurnStopResultSchema",
  "taskTurnStopSchema",
];

const desktopIoExports = [
  "CUA_MAX_CLIPBOARD_BYTES",
  "cuaClipboardResultSchema",
  "remoteDesktopOsSourceSchema",
].sort();

// Reviewed canonical-resource authorization, physical outcome facts, timing and
// captured OS tunnel source helpers. Preserve every unrelated export baseline.
const councilExports = [
  "COUNCIL_MEMORY_BYTE_LIMIT",
  "councilAgentCreateSchema",
  "councilAgentLink",
  "councilAgentTurnContextSchema",
  "councilAgentUpdateSchema",
  "councilAgentWireListSchema",
  "councilAgentWireSummarySchema",
  "councilAutomationCreateInputSchema",
  "councilAutomationCreateWireSchema",
  "councilAutomationListInputSchema",
  "councilAutomationListOutputSchema",
  "councilAutomationMutationOutputSchema",
  "councilAutomationMutationReceiptSchema",
  "councilAutomationReadInputSchema",
  "councilAutomationReadOutputSchema",
  "councilAutomationUpdateInputSchema",
  "councilAutomationUpdateWireSchema",
  "councilConversationWireSchema",
  "councilCreateToolInputSchema",
  "councilCreateToolOutputSchema",
  "councilHistoryHeadSchema",
  "councilHistoryReadInputSchema",
  "councilHistoryReadResultSchema",
  "councilHistoryReadToolOutputSchema",
  "councilHistorySearchCommandSchema",
  "councilHistorySearchExchangeSchema",
  "councilHistorySearchInputSchema",
  "councilHistorySearchReplySchema",
  "councilHistorySearchResultSchema",
  "councilHistorySearchToolOutputSchema",
  "councilHistorySourceChangesSchema",
  "councilHistorySourcePageSchema",
  "councilHistorySourceRangeSchema",
  "councilHistorySourceRequestSchema",
  "councilHistoryWorkerSourceSchema",
  "councilInventoryInputSchema",
  "councilInventoryResultSchema",
  "councilInventoryToolOutputSchema",
  "councilInventoryWireSchema",
  "councilLinkedWorkLink",
  "councilLinkedWorkWireListSchema",
  "councilListToolInputSchema",
  "councilListToolOutputSchema",
  "councilMcpSetupInputSchema",
  "councilMcpSetupToolOutputSchema",
  "councilMcpSetupWireSchema",
  "councilMemoryReadToolInputSchema",
  "councilMemoryReadToolOutputSchema",
  "councilMemoryUpdateSchema",
  "councilMemoryWireSchema",
  "councilMemoryWriteToolInputSchema",
  "councilMemoryWriteToolOutputSchema",
  "councilMessagePostInputSchema",
  "councilMessagePostOutputSchema",
  "councilMessagePostWireSchema",
  "councilNotificationClaimSchema",
  "councilOriginSchema",
  "councilOriginWireSchema",
  "councilPeerMessageSourceSchema",
  "councilPeerPageQuerySchema",
  "councilPeerPageSchema",
  "councilPeerSendExchangeSchema",
  "councilPeerSendInputSchema",
  "councilPeerSendOutputSchema",
  "councilPeerTargetWireSchema",
  "councilPendingNotificationsSchema",
  "councilProjectChatCreateInputSchema",
  "councilProjectChatCreateOutputSchema",
  "councilProjectChatCreateWireSchema",
  "councilProjectChatTargetWireSchema",
  "councilProjectInterruptInputSchema",
  "councilProjectInterruptOutputSchema",
  "councilProjectRequestLink",
  "councilProjectRequestPrepareCommandSchema",
  "councilProjectRequestSourceSchema",
  "councilProjectResultLink",
  "councilProjectResultPrepareCommandSchema",
  "councilProjectResultSourceSchema",
  "councilProjectSendExchangeSchema",
  "councilProjectSendInputSchema",
  "councilProjectSendToolOutputSchema",
  "councilProjectTaskCreateInputSchema",
  "councilProjectTaskCreateOutputSchema",
  "councilProjectTaskCreateWireSchema",
  "councilProjectTaskStartInputSchema",
  "councilProjectTaskStartOutputSchema",
  "councilProviderRecoverySourceSchema",
];
const nativeResourceAndTimingExports = [
  "inferenceCommandTimingSchema",
  "inferenceProviderCommandTimingSchema",
  "nativeAutonomousAttemptSchema",
  "nativeInferenceResourceAuthorizationResultSchema",
  "nativeInferenceResourceAuthorizationSchema",
  "nativeRuntimeHandoffQueuedSourceSchema",
  "taskInferenceRouteChangeRequestSchema",
  "taskInferenceRouteChangeSchema",
  "taskInferenceRouteSettlementSchema",
  "taskInferenceRouteViewSchema",
  "tunnelContentOsSource",
  "workerChatTurnOutcomeNotificationSchema",
].sort();

// Reviewed model-operation, catalog and Task Goal additions. Keep the legacy
// export fingerprints unchanged and assert these additive names explicitly.
const modelAndGoalExports = [
  "MODEL_CATALOG_BYTES_LIMIT",
  "MODEL_CATALOG_MODEL_LIMIT",
  "MODEL_CATALOG_PAGE_BYTES",
  "MODEL_CATALOG_PAGE_ITEMS",
  "MODEL_OPERATION_CONTENT_BYTES_LIMIT",
  "MODEL_OPERATION_USAGE_METRICS",
  "MODEL_OPERATION_WIRE_BYTES_LIMIT",
  "decisionAnswerSchema",
  "decisionInputSchema",
  "decisionOutcomeSchema",
  "decisionQuestionSchema",
  "decisionResultSchema",
  "discoveredModelOperations",
  "embeddingInputSchema",
  "embeddingItemSchema",
  "embeddingOutcomeSchema",
  "embeddingResultSchema",
  "embeddingSpaceIdentitySchema",
  "endpointOperationMetadata",
  "isLanguageModelProfile",
  "modelAdapterSupportsOperation",
  "modelCatalogPageRequestSchema",
  "modelCatalogPageSchema",
  "modelCatalogSnapshotSchema",
  "modelDecisionCommandSchema",
  "modelEmbeddingCommandSchema",
  "modelInputPartSchema",
  "modelOperationAdapterSchema",
  "modelOperationCancelCommandSchema",
  "modelOperationCancelResultSchema",
  "modelOperationCancelSchema",
  "modelOperationCapabilitiesSchema",
  "modelOperationContentContext",
  "modelOperationFailureSchema",
  "modelOperationOptionsSchema",
  "modelOperationRouteSchema",
  "modelOperationSchema",
  "modelOperationScopeSchema",
  "modelOperationUsageConsistent",
  "modelOperationUsageCoverage",
  "modelOperationUsageCoverageSchema",
  "modelOperationUsageEvidenceSchema",
  "modelOperationUsageFitsIdentity",
  "modelOperationUsageIdentitySchema",
  "modelOperationUsageIncomplete",
  "modelOperationUsageSchema",
  "modelProfileOperation",
  "nativeGoalClaimRecoveryReceiptSchema",
  "nativeGoalClaimRecoverySchema",
  "nativeRuntimeHandoffTaskContextSchema",
  "observedModelTokenTotal",
  "operationProviderFamily",
  "protectedDecisionRequestSchema",
  "protectedDecisionResponseSchema",
  "protectedEmbeddingRequestSchema",
  "protectedEmbeddingResponseSchema",
  "providerOperationDocumentation",
  "providerOperationRegistryVersion",
  "providerOperationSupport",
  "registeredModelOperations",
  "taskGoalCycleCaptureSchema",
  "taskGoalCycleDispatchPublicationResultSchema",
  "taskGoalCycleDispatchResultSchema",
  "taskGoalCycleDispatchSchema",
  "taskGoalCycleIdentitySchema",
  "taskGoalCycleRecoveryBinding",
  "taskGoalCycleRecoveryReceiptSchema",
  "taskGoalCycleRecoverySchema",
  "taskGoalCycleSourceRecordSchema",
  "taskGoalHandoffCaptureSchema",
  "taskGoalHandoffCycle",
  "taskGoalInputCaptureSchema",
  "taskGoalInputSourceRecordSchema",
  "taskGoalInputTransferContextSchema",
  "taskPauseIntentSchema",
  "taskPauseScopeSchema",
  "usesWorkerModelCatalog",
].sort();

const nativeWorkerExports = [
  "codexExternalImportStatusRequestSchema",
  "computerUseNativePreviewActionSchema",
  "computerUseNativePreviewResultSchema",
  "githubToolsStatusSchema",
  "managedQueueNativeActionSchema",
  "managedQueueNativeInputSchema",
  "nativeQueueUserInputSchema",
  "osRunCommandSchema",
  "osRunPlanInputSchema",
  "osRunPlanResponseSchema",
];

const claudeCodeAccountExports = [
  "claudeCodeAccountUsageSchema",
  "claudeCodeModelListSchema",
];

describe("protocol public surface compatibility", () => {
  it("advertises Task continuation contracts independently of legacy snapshots", () => {
    expect(
      Object.keys(protocol)
        .filter((name) => taskSuspensionExports.includes(name))
        .sort(),
    ).toEqual(taskSuspensionExports);
    expect(
      workerEventSchema.options
        .map((option) => option.shape.type.value)
        .filter((type) => type === "agent.task-resumed"),
    ).toEqual(["agent.task-resumed"]);
  });

  it("advertises the reviewed CantripOS additions independently of legacy snapshots", () => {
    expect(
      Object.keys(protocol)
        .filter((name) => cantripOsExports.includes(name))
        .sort(),
    ).toEqual(cantripOsExports);
  });

  it("preserves the root runtime export baseline with reviewed CUA and managed-session additions", () => {
    const currentExportNames = Object.keys(protocol).sort();
    expect(
      currentExportNames.filter((name) => desktopIoExports.includes(name)),
    ).toEqual(desktopIoExports);
    expect(
      currentExportNames.filter((name) =>
        endpointProviderExports.includes(name),
      ),
    ).toEqual(endpointProviderExports);
    expect(
      currentExportNames.filter((name) => modelAndGoalExports.includes(name)),
    ).toEqual(modelAndGoalExports);
    expect(
      currentExportNames.filter((name) => nativeWorkerExports.includes(name)),
    ).toEqual(nativeWorkerExports);
    expect(
      currentExportNames.filter((name) => councilExports.includes(name)),
    ).toEqual(councilExports);
    expect(
      currentExportNames.filter((name) =>
        claudeCodeAccountExports.includes(name),
      ),
    ).toEqual(claudeCodeAccountExports);
    const allExportNames = currentExportNames.filter(
      (name) =>
        !councilExports.includes(name) &&
        !modelAndGoalExports.includes(name) &&
        !endpointProviderExports.includes(name) &&
        !desktopIoExports.includes(name) &&
        !taskSuspensionExports.includes(name) &&
        !nativeWorkerExports.includes(name) &&
        !claudeCodeAccountExports.includes(name),
    );
    expect(currentExportNames).toHaveLength(
      allExportNames.length +
        councilExports.length +
        modelAndGoalExports.length +
        endpointProviderExports.length +
        desktopIoExports.length +
        taskSuspensionExports.length +
        nativeWorkerExports.length +
        claudeCodeAccountExports.length,
    );
    expect(
      allExportNames.filter((name) => agentTaskExports.includes(name)),
    ).toEqual(agentTaskExports);
    expect(
      allExportNames.filter((name) => inferenceAdmissionExports.includes(name)),
    ).toEqual(inferenceAdmissionExports);
    expect(
      allExportNames.filter((name) =>
        providerSetupAndLabelExports.includes(name),
      ),
    ).toEqual(providerSetupAndLabelExports);
    expect(
      allExportNames.filter((name) => inferenceRecoveryExports.includes(name)),
    ).toEqual(inferenceRecoveryExports);
    expect(
      allExportNames.filter((name) =>
        nativeResourceAndTimingExports.includes(name),
      ),
    ).toEqual(nativeResourceAndTimingExports);
    expect(allExportNames).toHaveLength(
      2158 +
        nativeSuspensionExports.length +
        cantripOsExports.length +
        inferenceAdmissionExports.length +
        providerSetupAndLabelExports.length +
        inferenceRecoveryExports.length +
        nativeResourceAndTimingExports.length,
    );
    // Retain every existing 2,151-export assertion and baseline fingerprint;
    // the reviewed Task schemas are checked explicitly above.
    const exportNames = allExportNames.filter(
      (name) =>
        !agentTaskExports.includes(name) &&
        !inferenceAdmissionExports.includes(name) &&
        !inferenceRecoveryExports.includes(name) &&
        !nativeResourceAndTimingExports.includes(name) &&
        !providerSetupAndLabelExports.includes(name),
    );
    const baselineNames = [
      ...retiredWorkbenchExports,
      ...retiredWorkspaceProfileExports,
      ...exportNames.filter(
        (name) =>
          !cuaRuntimeExports.includes(name) &&
          !nativeSuspensionExports.includes(name) &&
          !managedRuntimeExports.includes(name) &&
          !accountCreditsExports.includes(name) &&
          !browserCursorExports.includes(name) &&
          !taskGoalHandoffExports.includes(name) &&
          !taskRecoveryExports.includes(name) &&
          !liveTrafficExports.includes(name) &&
          !workspaceOwnershipExports.includes(name) &&
          !fileDocumentExports.includes(name) &&
          !legacyFileImportExports.includes(name) &&
          !explorerFileImportExports.includes(name) &&
          !textPreviewExports.includes(name) &&
          !logTailExports.includes(name) &&
          !binaryFileExports.includes(name) &&
          !binaryWriteExports.includes(name) &&
          !conversationCatalogExports.includes(name) &&
          !conversationViewExports.includes(name) &&
          !taskAutomaticRetryExports.includes(name) &&
          !taskConversationExports.includes(name) &&
          !chatFileReferencesExports.includes(name) &&
          !editorBindingExports.includes(name) &&
          !labelingExports.includes(name) &&
          !gitChangeSummaryExports.includes(name) &&
          !agentChatExports.includes(name) &&
          !alertExports.includes(name) &&
          !cantripOsExports.includes(name),
      ),
    ].sort();

    expect(
      exportNames.filter((name) => retiredWorkbenchExports.includes(name)),
    ).toEqual([]);
    expect(
      exportNames.filter((name) =>
        retiredWorkspaceProfileExports.includes(name),
      ),
    ).toEqual([]);
    expect(exportNames).toHaveLength(
      2151 + cantripOsExports.length + nativeSuspensionExports.length,
    );
    expect(
      exportNames.filter((name) => nativeSuspensionExports.includes(name)),
    ).toEqual(nativeSuspensionExports);
    expect(
      exportNames.filter((name) => cantripOsExports.includes(name)),
    ).toEqual(cantripOsExports);
    expect(exportNames.filter((name) => alertExports.includes(name))).toEqual(
      alertExports,
    );
    expect(
      exportNames.filter((name) => agentChatExports.includes(name)),
    ).toEqual(agentChatExports);
    expect(
      exportNames.filter((name) => binaryWriteExports.includes(name)),
    ).toEqual(binaryWriteExports);
    expect(
      exportNames.filter((name) => binaryFileExports.includes(name)),
    ).toEqual(binaryFileExports);
    expect(exportNames.filter((name) => logTailExports.includes(name))).toEqual(
      logTailExports,
    );
    expect(
      exportNames.filter((name) => textPreviewExports.includes(name)),
    ).toEqual(textPreviewExports);
    expect(
      exportNames.filter((name) => explorerFileImportExports.includes(name)),
    ).toEqual(explorerFileImportExports);
    expect(
      exportNames.filter((name) => conversationViewExports.includes(name)),
    ).toEqual(conversationViewExports);
    expect(
      exportNames.filter((name) => conversationCatalogExports.includes(name)),
    ).toEqual(conversationCatalogExports);
    expect(
      exportNames.filter((name) => legacyFileImportExports.includes(name)),
    ).toEqual(legacyFileImportExports);
    expect(
      exportNames.filter((name) => fileDocumentExports.includes(name)),
    ).toEqual(fileDocumentExports);
    expect(
      exportNames.filter((name) => liveTrafficExports.includes(name)),
    ).toEqual(liveTrafficExports);
    expect(
      exportNames.filter((name) => workspaceOwnershipExports.includes(name)),
    ).toEqual(workspaceOwnershipExports);
    expect(
      exportNames.filter((name) => taskAutomaticRetryExports.includes(name)),
    ).toEqual(taskAutomaticRetryExports);
    expect(
      exportNames.filter((name) => gitChangeSummaryExports.includes(name)),
    ).toEqual(gitChangeSummaryExports);
    expect(
      exportNames.filter((name) => taskRecoveryExports.includes(name)),
    ).toEqual(taskRecoveryExports);
    expect(
      exportNames.filter((name) => editorBindingExports.includes(name)),
    ).toEqual(editorBindingExports);
    expect(
      exportNames.filter((name) => taskConversationExports.includes(name)),
    ).toEqual(taskConversationExports);
    expect(
      exportNames.filter((name) => chatFileReferencesExports.includes(name)),
    ).toEqual(chatFileReferencesExports);
    expect(
      exportNames.filter((name) => taskGoalHandoffExports.includes(name)),
    ).toEqual(taskGoalHandoffExports);
    expect(
      exportNames.filter((name) => labelingExports.includes(name)),
    ).toEqual(labelingExports);
    expect(
      exportNames.filter((name) => accountCreditsExports.includes(name)),
    ).toEqual(accountCreditsExports);
    expect(
      exportNames.filter((name) => browserCursorExports.includes(name)),
    ).toEqual(browserCursorExports);
    expect(
      exportNames.filter((name) => managedRuntimeExports.includes(name)),
    ).toEqual(managedRuntimeExports);
    expect(
      exportNames.filter((name) => cuaRuntimeExports.includes(name)),
    ).toEqual(cuaRuntimeExports);
    expect(baselineNames).toHaveLength(1_946);
    expect(stableFingerprint(baselineNames)).toBe("abf3ec23c24613e7:63806");
  });

  it("keeps worker discriminators stable and ordered", () => {
    const currentAdvertisedCommandTypes = workerCommandSchema.options.map(
      (option) => option.shape.type.value,
    );
    const modelAndGoalCommands = [
      "model.embedding",
      "model.decision",
      "model.operation.cancel",
      "task.goal.source",
      "chat.suspension.stop",
      "chat.goal.claim-recover",
      "task.goal.recover",
    ];
    expect(
      currentAdvertisedCommandTypes.filter((type) =>
        modelAndGoalCommands.includes(type),
      ),
    ).toEqual(modelAndGoalCommands);
    const councilCommands = [
      "council.history.search",
      "council.project-result.prepare",
      "council.project-request.prepare",
      "council.provider-continuation.prepare",
    ];
    expect(
      currentAdvertisedCommandTypes.filter((type) =>
        type.startsWith("council."),
      ),
    ).toEqual(councilCommands);
    const claudeCodeAccountCommands = [
      "terminal.claude-code.open",
      "claude-code.auth.status",
      "claude-code.account.inspect",
      "claude-code.auth.remove",
    ];
    expect(
      currentAdvertisedCommandTypes.filter((type) =>
        claudeCodeAccountCommands.includes(type),
      ),
    ).toEqual(claudeCodeAccountCommands);
    const inferenceApiCommands = ["inference.api.run", "inference.api.cancel"];
    expect(
      currentAdvertisedCommandTypes.filter((type) =>
        type.startsWith("inference.api."),
      ),
    ).toEqual(inferenceApiCommands);
    const advertisedCommandTypes = currentAdvertisedCommandTypes.filter(
      (type) =>
        !modelAndGoalCommands.includes(type) &&
        !councilCommands.includes(type) &&
        !claudeCodeAccountCommands.includes(type) &&
        !inferenceApiCommands.includes(type),
    );
    // Reviewed explicit cold recovery preserves every previous discriminator.
    expect(
      advertisedCommandTypes.filter(
        (type) => type === "chat.suspension.resume",
      ),
    ).toEqual(["chat.suspension.resume"]);
    // Retained carrier operations are additive; keep every legacy fingerprint intact.
    expect(
      advertisedCommandTypes.filter((type) =>
        type.startsWith("cantrip-os.power."),
      ),
    ).toEqual(["cantrip-os.power.status", "cantrip-os.power.operation"]);
    expect(
      advertisedCommandTypes.filter((type) =>
        type.startsWith("cantrip-os.desktop."),
      ),
    ).toEqual(["cantrip-os.desktop.status", "cantrip-os.desktop.operation"]);
    expect(
      advertisedCommandTypes.filter((type) =>
        type.startsWith("cantrip-os.packages."),
      ),
    ).toEqual(["cantrip-os.packages.status", "cantrip-os.packages.operation"]);
    expect(
      advertisedCommandTypes.filter((type) =>
        type.startsWith("cantrip-os.system."),
      ),
    ).toEqual([
      "cantrip-os.system.status",
      "cantrip-os.system.capture",
      "cantrip-os.system.replace",
      "cantrip-os.system.rollback",
    ]);
    expect(
      advertisedCommandTypes.filter((type) =>
        type.startsWith("cantrip-os.backup."),
      ),
    ).toEqual([
      "cantrip-os.backup.capture",
      "cantrip-os.backup.reset",
      "cantrip-os.backup.restore",
      "cantrip-os.backup.rollback",
      "cantrip-os.backup.observe",
    ]);
    // Reviewed additive OS preparation leaves every legacy order/fingerprint intact.
    expect(
      advertisedCommandTypes.filter(
        (type) =>
          type === "surface.desktop.os-prepare" ||
          type === "surface.tunnel.os-prepare",
      ),
    ).toEqual(["surface.tunnel.os-prepare", "surface.desktop.os-prepare"]);
    expect(
      advertisedCommandTypes.filter((type) => type === "inference.revoke"),
    ).toEqual(["inference.revoke"]);
    expect(
      advertisedCommandTypes.filter((type) => type === "inference.task-revoke"),
    ).toEqual(["inference.task-revoke"]);
    expect(advertisedCommandTypes[7]).toBe("inference.task-revoke");
    expect(advertisedCommandTypes[8]).toBe("inference.revoke");
    expect(
      advertisedCommandTypes.filter((type) => type === "chat.goal.recover"),
    ).toEqual(["chat.goal.recover"]);
    expect(advertisedCommandTypes.indexOf("chat.goal.recover")).toBe(
      advertisedCommandTypes.indexOf("chat.automation.resume") + 1,
    );
    expect(
      advertisedCommandTypes.filter(
        (type) => type === "chat.council-provider-retire",
      ),
    ).toEqual(["chat.council-provider-retire"]);
    const inferenceStatusCommandTypes = advertisedCommandTypes.filter(
      (type) =>
        type !== "surface.desktop.os-prepare" &&
        type !== "surface.tunnel.os-prepare" &&
        type !== "inference.revoke" &&
        type !== "inference.task-revoke" &&
        type !== "chat.suspension.resume" &&
        type !== "chat.council-provider-retire" &&
        !type.startsWith("cantrip-os.power.") &&
        !type.startsWith("cantrip-os.packages.") &&
        !type.startsWith("cantrip-os.system.") &&
        !type.startsWith("cantrip-os.backup.") &&
        !type.startsWith("cantrip-os.desktop."),
    );
    expect(inferenceStatusCommandTypes).toHaveLength(296);
    expect(inferenceStatusCommandTypes[6]).toBe("inference.status");
    expect(
      inferenceStatusCommandTypes.filter((type) => type === "inference.status"),
    ).toEqual(["inference.status"]);
    const currentCommandTypes = inferenceStatusCommandTypes.filter(
      (type) => type !== "inference.status",
    );
    const advertisedEventTypes = workerEventSchema.options.map(
      (option) => option.shape.type.value,
    );
    expect(
      advertisedEventTypes.filter((type) => type.startsWith("inference.api.")),
    ).toEqual(["inference.api.head", "inference.api.chunk"]);
    expect(advertisedEventTypes[0]).toBe("agent.council-provider-quota");
    const allEventTypes = advertisedEventTypes.filter(
      (type) =>
        type !== "agent.task-resumed" &&
        type !== "agent.council-provider-quota" &&
        !type.startsWith("inference.api."),
    );
    const advertisedNotificationTypes = workerNotificationSchema.options.map(
      (option) => option.shape.type.value,
    );
    expect(advertisedNotificationTypes[0]).toBe("inference.task-settled");
    expect(
      advertisedNotificationTypes.filter(
        (type) => type === "inference.task-settled",
      ),
    ).toEqual(["inference.task-settled"]);
    const inferenceStatusNotificationTypes = advertisedNotificationTypes.filter(
      (type) => type !== "inference.task-settled",
    );
    expect(inferenceStatusNotificationTypes).toHaveLength(16);
    expect(inferenceStatusNotificationTypes[0]).toBe("inference.status");
    const notificationTypes = inferenceStatusNotificationTypes.filter(
      (type) => type !== "inference.status",
    );

    expect(currentCommandTypes).toHaveLength(295);
    expect(
      currentCommandTypes.filter((type) => type === "model.endpoint.catalog"),
    ).toEqual(["model.endpoint.catalog"]);
    expect(currentCommandTypes.indexOf("model.endpoint.catalog")).toBe(
      currentCommandTypes.indexOf("model.ollama.catalog") + 1,
    );
    const allCommandTypes = currentCommandTypes.filter(
      (type) => type !== "model.endpoint.catalog",
    );

    expect(allCommandTypes).toHaveLength(294);
    expect(allCommandTypes[6]).toBe("inference.configure");
    expect(
      allCommandTypes.filter((type) => type === "inference.configure"),
    ).toEqual(["inference.configure"]);
    const commandTypes = allCommandTypes.filter(
      (type) => type !== "inference.configure",
    );
    expect(allEventTypes).toHaveLength(24);
    expect(allEventTypes.slice(0, 2)).toEqual([
      "inference.command-state",
      "agent.automatic-label",
    ]);
    const eventTypes = allEventTypes.filter(
      (type) =>
        type !== "inference.command-state" && type !== "agent.automatic-label",
    );

    expect(commandTypes).toHaveLength(293);
    expect(
      commandTypes.filter((type) => type.startsWith("cantrip-os.")),
    ).toEqual([
      "cantrip-os.inspect",
      "cantrip-os.attach",
      "cantrip-os.workspaces.list",
      "cantrip-os.workspaces.create",
      "cantrip-os.source.provision",
      "cantrip-os.source.inspect",
      "cantrip-os.operation.inspect",
      "cantrip-os.run-definition",
      "cantrip-os.run-runtime.start",
      "cantrip-os.run-runtime.restart",
      "cantrip-os.run-runtime.stop",
      "cantrip-os.run-runtime.status",
      "cantrip-os.run-runtime.output",
      "cantrip-os.run-runtime.reconcile",
    ]);
    expect(
      commandTypes.filter((type) => type === "file-document.operation"),
    ).toHaveLength(1);
    expect(
      commandTypes.filter((type) => type === "git.change-summary"),
    ).toHaveLength(1);
    expect(commandTypes.some((type) => type.startsWith("code."))).toBe(false);
    expect(
      commandTypes.filter((type) => type === "chat.files.references"),
    ).toHaveLength(1);
    expect(
      commandTypes.filter((type) => type === "label.generate"),
    ).toHaveLength(1);
    expect(
      commandTypes
        .filter((type) => managedWorkerCommands.includes(type))
        .sort(),
    ).toEqual(managedWorkerCommands);
    const baselineCommands = commandTypes.filter(
      (type) =>
        !managedWorkerCommands.includes(type) &&
        !type.startsWith("cantrip-os.") &&
        type !== "chat.files.references" &&
        type !== "label.generate" &&
        type !== "file-document.operation" &&
        type !== "git.change-summary",
    );
    expect(baselineCommands).toHaveLength(259);
    expect(baselineCommands[0]).toBe("computer-use.operation");
    expect(baselineCommands[1]).toBe("computer-use.approval.respond");
    expect(baselineCommands.slice(2, 5)).toEqual([
      "computer-use.preview.open",
      "computer-use.preview.stop",
      "computer-use.preview.revoke",
    ]);
    expect(stableFingerprint(baselineCommands.slice(5))).toBe(
      "ee8ee6fa79872956:6594",
    );
    expect(eventTypes).toHaveLength(22);
    expect(
      eventTypes.filter((type) => type === "computer-use.activity"),
    ).toHaveLength(1);
    expect(eventTypes.slice(0, 3)).toEqual([
      "computer-use.approval.request",
      "computer-use.approval.terminal",
      "computer-use.snapshot.chunk",
    ]);
    expect(
      stableFingerprint(
        eventTypes.slice(3).filter((type) => type !== "computer-use.activity"),
      ),
    ).toBe("1d616530daf5093c:466");
    expect(notificationTypes).toHaveLength(15);
    expect(notificationTypes[0]).toBe("computer-use.approval.terminal");
    expect(stableFingerprint(notificationTypes.slice(1))).toBe(
      "6768707e4d303352:420",
    );
  });

  it("validates the reviewed file-reference schemas from the public root", () => {
    const request = {
      type: "chat.files.references",
      references: ["src/file.ts", "x".repeat(8_192)],
    };
    expect(
      protocol.chatFileReferencesRequestContentSchema.parse(request),
    ).toEqual(request);
    for (const reference of ["", "x".repeat(8_193)]) {
      expect(
        protocol.chatFileReferencesRequestContentSchema.safeParse({
          ...request,
          references: [reference],
        }).success,
      ).toBe(false);
    }
    const result = {
      root: "/repository",
      entries: [
        { reference: "src/file.ts", path: "src/file.ts", kind: "file" },
      ],
    };
    expect(
      protocol.chatFileReferencesResultContentSchema.parse(result),
    ).toEqual(result);
    expect(
      protocol.chatFileReferencesResultContentSchema.safeParse({
        ...result,
        entries: [{ ...result.entries[0], kind: "unknown" }],
      }).success,
    ).toBe(false);
  });

  it("validates the reviewed Task message protection command", () => {
    const command = {
      type: "task.message.protect",
      message: {
        id: "c8381010-e259-49e9-8035-e14ffaf97a79",
        classification: { role: "user", mode: "default", attachmentIds: [] },
        protectedContent: {
          formatVersion: 1,
          keyRevision: 1,
          envelope: {
            version: 1,
            algorithm: "AES-256-GCM",
            keyRevision: 1,
            nonce: "A".repeat(16),
            ciphertext: "A".repeat(22),
          },
        },
        reasoningEffort: null,
        idempotencyKey: "x".repeat(200),
      },
    };
    expect(workerCommandSchema.parse(command)).toEqual(command);
    for (const idempotencyKey of ["", "x".repeat(201)]) {
      expect(
        workerCommandSchema.safeParse({
          ...command,
          message: { ...command.message, idempotencyKey },
        }).success,
      ).toBe(false);
    }
    expect(
      workerCommandSchema.safeParse({ ...command, message: undefined }).success,
    ).toBe(false);
  });

  it("keeps representative type-only exports available from the root", () => {
    expectTypeOf<ChatFileReferencesResult>().not.toBeNever();
    expectTypeOf<DatabaseEngine>().not.toBeNever();
    expectTypeOf<RemoteSurfaceCapabilities>().not.toBeNever();
    expectTypeOf<CantripVersion>().not.toBeNever();
    expectTypeOf<WorkerSummary>().not.toBeNever();
    expectTypeOf<SkillSummary>().not.toBeNever();
    expectTypeOf<ProviderModelCatalogEntry>().not.toBeNever();
    expectTypeOf<SettingsBundle>().not.toBeNever();
    expectTypeOf<ProjectSummary>().not.toBeNever();
    expectTypeOf<ExecutionTarget>().not.toBeNever();
    expectTypeOf<TunnelSummary>().not.toBeNever();
    expectTypeOf<GithubPullRequestDetail>().not.toBeNever();
    expectTypeOf<GithubAgentWorkflowContext>().not.toBeNever();
    expectTypeOf<GithubPullRequestAgentContext>().not.toBeNever();
    expectTypeOf<GithubInboxList>().not.toBeNever();
    expectTypeOf<GitHistory>().not.toBeNever();
    expectTypeOf<GitDiffFileSide>().not.toBeNever();
    expectTypeOf<GitManagedOperationResponse>().not.toBeNever();
    expectTypeOf<WorktreeInventory>().not.toBeNever();
    expectTypeOf<ChatSummary>().not.toBeNever();
    expectTypeOf<ChatRelocationJobSummary>().not.toBeNever();
    expectTypeOf<TerminalSummary>().not.toBeNever();
    expectTypeOf<CodeTabSummary>().not.toBeNever();
    expectTypeOf<BrowserSummary>().not.toBeNever();
    expectTypeOf<RemoteDesktopSummary>().not.toBeNever();
    expectTypeOf<AgentActivity>().not.toBeNever();
    expectTypeOf<AgentInteractionRequest>().not.toBeNever();
    expectTypeOf<CantripMcpBinding>().not.toBeNever();
    expectTypeOf<ChatTurnCreate>().not.toBeNever();
    expectTypeOf<ExternalChatTranscript>().not.toBeNever();
    expectTypeOf<CodexCustomizationInventory>().not.toBeNever();
    expectTypeOf<WorkerCommand>().not.toBeNever();
    expectTypeOf<WorkerEvent>().not.toBeNever();
    expectTypeOf<WorkerNotification>().not.toBeNever();
    expectTypeOf<WorkerServerEnvelope>().not.toBeNever();
  });
});
