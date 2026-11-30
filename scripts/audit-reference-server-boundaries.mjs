import { readClientApiSourceText } from "./client-api-source-corpus.mjs";
import {
  nativeTableClassifications,
  nativeRouteContentClassification,
  nativeWorkerCommandContentClassification,
} from "./native-content-classifications.mjs";
import { readWorkerCommandTypes } from "./worker-command-inventory.mjs";
import { readStaticServerRoutes } from "./server-route-parser.mjs";
import { guestDesktopAdmissionFieldRanges } from "./surface-private-state-fields.mjs";
import { readServerSchemaSourceCorpus } from "./server-schema-source-corpus.mjs";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";

import {
  combineApplicationSources,
  normalizeSourcePath,
  readApplicationSourceCorpus,
} from "./application-source-corpus.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverSourcePath = resolve(
  repositoryRoot,
  "tests/reference-node-server/src",
);
const schemaPath = resolve(serverSourcePath, "db/schema.ts");
const protocolPath = resolve(repositoryRoot, "packages/protocol/src/index.ts");
const endpointContentProtocolPath = resolve(
  repositoryRoot,
  "packages/protocol/src/endpoint-content.ts",
);
const liveProtocolPath = resolve(
  repositoryRoot,
  "packages/protocol/src/live.ts",
);
const tunnelDataPlaneProtocolPath = resolve(
  repositoryRoot,
  "packages/protocol/src/tunnel-data-plane.ts",
);
const surfaceStreamProtocolPath = resolve(
  repositoryRoot,
  "packages/protocol/src/surface-stream.ts",
);
const repositoryOperationProtocolPath = resolve(
  repositoryRoot,
  "packages/protocol/src/repository-operation.ts",
);
const automationProtocolPath = resolve(
  repositoryRoot,
  "packages/protocol/src/automations.ts",
);
const clientAutomationEncryptionPath = resolve(
  repositoryRoot,
  "cantrip_app/src/lib/project-automation-encryption.ts",
);
const clientAutomationSettingsPath = resolve(
  repositoryRoot,
  "cantrip_app/src/components/projects/project-automations-settings.tsx",
);
const workerPath = resolve(
  repositoryRoot,
  "tests/reference-node-worker/src/index.ts",
);
const workerAutomationEncryptionPath = resolve(
  repositoryRoot,
  "tests/reference-node-worker/src/automation-encryption.ts",
);
const workerRoutingPath = resolve(
  repositoryRoot,
  "tests/reference-node-worker/src/routing-registry.ts",
);
const remoteSurfaceStreamProtocolPath = resolve(
  repositoryRoot,
  "packages/protocol/src/remote-surface-stream.ts",
);
const remoteSurfaceTransportPath = resolve(
  repositoryRoot,
  "cantrip_app/src/lib/remote-surface-worker-link.ts",
);
const remoteSurfaceManagerPath = resolve(
  repositoryRoot,
  "tests/reference-node-worker/src/remote-surface-manager.ts",
);
const remoteSurfaceRelayPath = resolve(
  repositoryRoot,
  "tests/reference-node-server/src/remote-surfaces/relay.ts",
);
const repositoryFiles = [
  "encryption-registry.ts",
  "project-automations.ts",
  "repository.ts",
  "repository-facade-identity-model.ts",
  "repository-facade-project-execution.ts",
  "tab-layouts.ts",
].map((file) =>
  resolve(repositoryRoot, "tests/reference-node-server/src/db", file),
);
const inventoryPath = resolve(
  repositoryRoot,
  "docs/security/server-route-inventory.json",
);
const encryptionPlanPath = resolve(repositoryRoot, "docs/ENCRYPTION.md");

const CONTENT_CLASSIFICATIONS = new Set([
  "endpoint-protected",
  "hashed-validator",
  "minimized-operational-metadata",
  "intentionally-public-control-plane",
  "worker-local",
  "tracked-rollout-gap",
]);

// These digests deliberately freeze the reviewed set of server-bound
// contracts. Adding a route, worker command, live resource, or CLI command
// requires reviewing its content classification and updating the matching
// digest; regenerating the inventory alone cannot silently accept it.
const REVIEWED_CONTRACT_DIGESTS = {
  agentOperations:
    "dbb17409639e7a1a84a7fd0c24c1c15dcf9aa51df6f2e0b677a7c983300d7b8d",
  applicationRoutes:
    "7f79fe780180625d9f56319ce8702d280a4263786aba54143897468dc7ae749f",
  clientControlCommands:
    "cd4cad8f39d936184828bcdfac69382c639c9eb2b52b5427b811a6c068739269",
  cliCommands:
    "eda5c53bda92870bd738663b686243a6183683a8d04af6af5f1bd43e02893f57",
  liveResources:
    "08ae093282f7451cc3b9ff34413133d5a8fc51ad8a91b9b2f20463aba8747477",
  workerCommands:
    "894888b35ddfedf8175c0f6469fba8df6540851b29f0ffe2af1c9f4c29403bb7",
  tunnelFrameKinds:
    "27d422d79d199318f4c3d662192f7b35dc1b878bc4f13c7dd5c58a5f2e7edae8",
};

const DURABLE_TABLE_CLASSIFICATIONS = {
  ...nativeTableClassifications,
  // Owner-scoped CantripOS admissions retain authority, generations and
  // lifecycle facts. Private backup/provision intent and detailed package/system
  // results stay encrypted; explicit placement paths are control metadata.
  cantripOsBackupOperations: "endpoint-protected",
  cantripOsDesktopTargets: "intentionally-public-control-plane",
  cantripOsDesktopOperations: "intentionally-public-control-plane",
  cantripOsPackageTargets: "intentionally-public-control-plane",
  cantripOsPackageOperations: "endpoint-protected",
  cantripOsPowerTargets: "intentionally-public-control-plane",
  cantripOsPowerOperations: "intentionally-public-control-plane",
  cantripOsSystemTargets: "intentionally-public-control-plane",
  cantripOsSystemOperations: "endpoint-protected",
  cantripOsWorkspaceOperations: "intentionally-public-control-plane",
  projectSourceIdentities: "intentionally-public-control-plane",
  cantripOsInstances: "intentionally-public-control-plane",
  cantripOsWorkspaces: "intentionally-public-control-plane",
  cantripOsProjectSources: "intentionally-public-control-plane",
  cantripOsSourceBindings: "intentionally-public-control-plane",
  cantripOsExistingSourceAdmissions: "intentionally-public-control-plane",
  cantripOsProvisionAdmissions: "endpoint-protected",
  cantripOsChatPlacements: "intentionally-public-control-plane",
  inferenceResourceRevocations: "minimized-operational-metadata",
  systemState: "intentionally-public-control-plane",
  users: "intentionally-public-control-plane",
  accountLicenseWhitelist: "intentionally-public-control-plane",
  userSessions: "hashed-validator",
  mobileSignInGrants: "hashed-validator",
  auditEvents: "minimized-operational-metadata",
  workerEnrollmentCodes: "hashed-validator",
  modelProviders: "endpoint-protected",
  modelProviderAccounts: "endpoint-protected",
  modelProviderAccountWorkers: "intentionally-public-control-plane",
  // Owner key and nonnegative revision only: canonical catalog fencing.
  providerInferenceCatalogs: "minimized-operational-metadata",
  providerQuotaObservations: "minimized-operational-metadata",
  providerModels: "intentionally-public-control-plane",
  providerModelCatalogSnapshots: "minimized-operational-metadata",
  providerModelAvailability: "minimized-operational-metadata",
  providerCatalogSyncStates: "minimized-operational-metadata",
  providerModelSuppressions: "intentionally-public-control-plane",
  modelProfiles: "intentionally-public-control-plane",
  modelRoutes: "intentionally-public-control-plane",
  userSettings: "intentionally-public-control-plane",
  policyOwnerStates: "intentionally-public-control-plane",
  policies: "endpoint-protected",
  workers: "intentionally-public-control-plane",
  workerCredentials: "hashed-validator",
  skillAudiences: "minimized-operational-metadata",
  accountEncryptionProfiles: "endpoint-protected",
  encryptionPrincipals: "endpoint-protected",
  encryptionKeyGrants: "endpoint-protected",
  projects: "endpoint-protected",
  projectAlerts: "endpoint-protected",
  chatGoalObservations: "endpoint-protected",
  tunnels: "endpoint-protected",
  tunnelAttachments: "minimized-operational-metadata",
  tunnelAttachmentDirectLeases: "minimized-operational-metadata",
  mcpServers: "endpoint-protected",
  projectWorkspaces: "endpoint-protected",
  projectWorkspaceStorageProfiles: "endpoint-protected",
  projectWorkspaceMemberships: "intentionally-public-control-plane",
  projectPolicyAssignments: "intentionally-public-control-plane",
  workspacePolicyAssignments: "intentionally-public-control-plane",
  tabGroups: "endpoint-protected",
  // Workspace snapshots and exact-command receipts contain resource/placement
  // identities plus opaque display-label envelopes, never document contents.
  workspaceLayouts: "endpoint-protected",
  workspaceCommandReceipts: "endpoint-protected",
  tabGroupMembers: "intentionally-public-control-plane",
  projectSources: "endpoint-protected",
  projectWorktrees: "endpoint-protected",
  projectFolderSetupJobs: "minimized-operational-metadata",
  projectGithubConversionJobs: "minimized-operational-metadata",
  projectReplicaJobs: "minimized-operational-metadata",
  workspaceRepositoryDiscoveryJobs: "minimized-operational-metadata",
  workspaceRepositoryCandidates: "endpoint-protected",
  gitOperations: "endpoint-protected",
  // New Run configuration persistence is deliberately limited to stable
  // identities, revisions, generations, lifecycle state, timestamps, and a
  // bounded redacted failure shape. Commands, environment values, secrets,
  // output, scrollback, and materialized environment deltas stay worker-local.
  runConfigurationRuntimes: "minimized-operational-metadata",
  runConfigurationRuntimeOperations: "minimized-operational-metadata",
  // Secret values are endpoint-encrypted before they cross the app boundary.
  // The companion operation ledger stores only identity, revision, and an
  // idempotency digest of the already protected envelope.
  runConfigurationSecrets: "endpoint-protected",
  runConfigurationSecretOperations: "minimized-operational-metadata",
  chats: "endpoint-protected",
  conversationUsageClients: "minimized-operational-metadata",
  conversationUsageReceipts: "minimized-operational-metadata",
  conversationCreationRequests: "endpoint-protected",
  standaloneChatRootJobs: "minimized-operational-metadata",
  standaloneChatRoots: "endpoint-protected",
  tasks: "endpoint-protected",
  // Task Worker definitions contain only owner-scoped scheduling controls and
  // model/profile references; task content remains endpoint-protected.
  taskWorkers: "intentionally-public-control-plane",
  taskPlanningRounds: "endpoint-protected",
  // Dispatch cycles are a bounded scheduler ledger: identities, selected
  // routes, lease/fencing state, lifecycle timestamps, and safe reason codes.
  taskDispatchCycles: "minimized-operational-metadata",
  terminals: "endpoint-protected",
  explorers: "endpoint-protected",
  fileDocuments: "endpoint-protected",
  codeTabs: "endpoint-protected",
  browsers: "endpoint-protected",
  remoteSurfaces: "endpoint-protected",
  projectViews: "endpoint-protected",
  // Built-in surface state and launcher preferences store only project-scoped
  // definition ids, placement-adjacent UI choices, and worktree references.
  projectBuiltInSurfaceStates: "intentionally-public-control-plane",
  projectSurfaceLauncherPreferences: "intentionally-public-control-plane",
  projectDockPresentationPreferences: "intentionally-public-control-plane",
  chatRuntimeSessions: "intentionally-public-control-plane",
  chatExecutionLanes: "intentionally-public-control-plane",
  agentInteractionRequests: "endpoint-protected",
  chatMessages: "endpoint-protected",
  tokenUsageRecords: "minimized-operational-metadata",
  modelBehaviorObservations: "minimized-operational-metadata",
  chatAttachments: "endpoint-protected",
  chatAttachmentReplicas: "intentionally-public-control-plane",
  chatRelocationJobs: "minimized-operational-metadata",
  chatImportJobs: "minimized-operational-metadata",
  chatRelocationSnapshots: "endpoint-protected",
  queuedPrompts: "endpoint-protected",
  projectAutomations: "endpoint-protected",
  projectAutomationRuns: "endpoint-protected",
  projectBranchLeases: "minimized-operational-metadata",
  accountStorageUsageCurrent: "minimized-operational-metadata",
  accountStorageUsageSnapshots: "minimized-operational-metadata",
  accountStorageReconciliationLeases: "minimized-operational-metadata",
  accountBandwidthUsageBuckets: "minimized-operational-metadata",
  accountBandwidthFlushes: "minimized-operational-metadata",
};

const prohibitedTaskProtocolSymbols = new Set([
  "TaskContinuationStart",
  "TaskDetail",
  "TaskDraftUpdate",
  "TaskFinalizerResult",
  "TaskGoalObjectiveProtectedContent",
  "TaskGoalSnapshot",
  "TaskImplementationDashboard",
  "TaskMessageProtectedContent",
  "TaskPlanUpdate",
  "TaskPlannerResult",
  "TaskPlanningRound",
  "TaskPlanningRoundProtectedContent",
  "TaskProtectedContent",
  "TaskQuestion",
  "TaskQuestionAnswer",
  "taskContinuationStartSchema",
  "taskDetailSchema",
  "taskDraftUpdateSchema",
  "taskFinalizerOutputJsonSchema",
  "taskFinalizerResultSchema",
  "taskGoalObjectiveProtectedContentSchema",
  "taskGoalSnapshotSchema",
  "taskImplementationDashboardSchema",
  "taskLastErrorSchema",
  "taskMessageProtectedContentSchema",
  "taskPlanUpdateSchema",
  "taskPlannerOutputJsonSchema",
  "taskPlannerResultSchema",
  "taskPlanningRoundListSchema",
  "taskPlanningRoundProtectedContentSchema",
  "taskPlanningRoundSchema",
  "taskProtectedContentSchema",
  "taskQuestionAnswerListSchema",
  "taskQuestionAnswerSchema",
  "taskQuestionListSchema",
  "taskQuestionOptionSchema",
  "taskQuestionSchema",
]);

const prohibitedPolicyProtocolSymbols = new Set([
  "AgentPolicyContext",
  "EffectivePolicyList",
  "EffectivePolicySummary",
  "PolicyAssignmentList",
  "PolicyCliListResult",
  "PolicyCliReadResult",
  "PolicyCreate",
  "PolicyDetail",
  "PolicyList",
  "PolicyProtectedBodyContent",
  "PolicyProtectedSummaryContent",
  "PolicySummary",
  "PolicyUpdate",
  "agentPolicyContextSchema",
  "effectivePolicyListSchema",
  "effectivePolicySummarySchema",
  "policyAssignmentListSchema",
  "policyCliListResultSchema",
  "policyCliReadResultSchema",
  "policyCreateSchema",
  "policyDetailSchema",
  "policyListSchema",
  "policyProtectedBodyContentSchema",
  "policyProtectedSummaryContentSchema",
  "policySummarySchema",
  "policyUpdateSchema",
]);

const prohibitedPrivateDisplayLabelProtocolSymbols = new Set([
  "BrowserCreate",
  "BrowserSummary",
  "BrowserUpdate",
  "ChatCreate",
  "ChatFork",
  "ChatSummary",
  "ChatUpdate",
  "CodeTabCreate",
  "CodeTabSummary",
  "CodeTabUpdate",
  "ExplorerCreate",
  "ExplorerSummary",
  "ExplorerUpdate",
  "ProjectSummary",
  "ProjectTabLayoutSummary",
  "ProjectViewCreate",
  "ProjectViewSummary",
  "ProjectViewUpdate",
  "RemoteDesktopCreate",
  "RemoteDesktopSummary",
  "RemoteSurfaceCreate",
  "RemoteSurfaceSummary",
  "RemoteSurfaceUpdate",
  "TabGroupSummary",
  "TabGroupUpdate",
  "TerminalCreate",
  "TerminalSummary",
  "TerminalUpdate",
  "browserCreateSchema",
  "browserListSchema",
  "browserSummarySchema",
  "browserUpdateSchema",
  "chatCreateSchema",
  "chatForkSchema",
  "chatListSchema",
  "chatSummarySchema",
  "chatUpdateSchema",
  "codeTabCreateSchema",
  "codeTabListSchema",
  "codeTabSummarySchema",
  "codeTabUpdateSchema",
  "explorerCreateSchema",
  "explorerListSchema",
  "explorerSummarySchema",
  "explorerUpdateSchema",
  "projectListSchema",
  "projectSummarySchema",
  "projectTabLayoutSummarySchema",
  "projectViewCreateSchema",
  "projectViewListSchema",
  "projectViewSummarySchema",
  "projectViewUpdateSchema",
  "remoteDesktopCreateSchema",
  "remoteDesktopListSchema",
  "remoteDesktopSummarySchema",
  "remoteSurfaceCreateSchema",
  "remoteSurfaceListSchema",
  "remoteSurfaceSummarySchema",
  "remoteSurfaceUpdateSchema",
  "tabGroupSummarySchema",
  "tabGroupUpdateSchema",
  "terminalCreateSchema",
  "terminalListSchema",
  "terminalSummarySchema",
  "terminalUpdateSchema",
]);

const prohibitedSurfacePrivateStateProtocolSymbols = new Set([
  "BrowserCreate",
  "BrowserSummary",
  "BrowserUpdate",
  "ExplorerSummary",
  "ExplorerViewStateUpdate",
  "RemoteDesktopFleet",
  "RemoteDesktopFleetWorker",
  "RemoteDesktopSummary",
  "RemoteDesktopTarget",
  "RemoteDesktopTargetInventory",
  "RemoteSurfaceSummary",
  "TerminalCreate",
  "TerminalServiceConfiguration",
  "TerminalSummary",
  "browserCreateSchema",
  "browserListSchema",
  "browserSummarySchema",
  "browserUpdateSchema",
  "explorerListSchema",
  "explorerSummarySchema",
  "explorerViewStateUpdateSchema",
  "remoteBrowserClientMessageSchema",
  "remoteBrowserServerMessageSchema",
  "remoteDesktopFleetSchema",
  "remoteDesktopFleetWorkerSchema",
  "remoteDesktopListSchema",
  "remoteDesktopServerMessageSchema",
  "remoteDesktopSummarySchema",
  "remoteDesktopTargetInventorySchema",
  "remoteDesktopTargetSchema",
  "remoteSurfaceListSchema",
  "remoteSurfaceSummarySchema",
  "terminalCreateSchema",
  "terminalListSchema",
  "terminalServiceConfigurationSchema",
  "terminalSummarySchema",
]);

const prohibitedSurfacePrivateStateContentSymbols = new Set([
  "BrowserPrivateStateProtectedContent",
  "ExplorerPrivateStateProtectedContent",
  "RemoteDesktopPrivateInventoryProtectedContent",
  "RemoteDesktopPrivateStateProtectedContent",
  "SurfacePrivateStateProtectedContent",
  "TerminalPrivateStateProtectedContent",
  "browserPrivateStateProtectedContentSchema",
  "explorerPrivateStateProtectedContentSchema",
  "remoteDesktopPrivateInventoryProtectedContentSchema",
  "remoteDesktopPrivateStateProtectedContentSchema",
  "surfacePrivateStateProtectedContentSchema",
  "terminalPrivateStateProtectedContentSchema",
]);

const prohibitedSurfaceStreamContentSymbols = new Set([
  "ExplorerOperationRequestContent",
  "ExplorerOperationResultContent",
  "SurfaceOperationOutcomeContent",
  "explorerOperationRequestContentSchema",
  "explorerOperationResultContentSchema",
  "surfaceOperationOutcomeContentSchema",
  "terminalInputContentSchema",
  "terminalOutputContentSchema",
  "terminalSnapshotContentSchema",
  "terminalSnapshotRequestContentSchema",
]);

const prohibitedRepositoryOperationContentSymbols = new Set([
  "RepositoryOperationOutcomeContent",
  "RepositoryOperationRequestContent",
  "RepositoryOperationType",
  "repositoryOperationContextSchema",
  "repositoryOperationOutcomeContentSchema",
  "repositoryOperationRequestContentSchema",
  "repositoryOperationTypeSchema",
]);

const prohibitedSurfacePrivateStateFields = [
  "directoryPath",
  "serviceCommand",
  "selectedPath",
  "initialUrl",
  "currentUrl",
  "navigatedUrl",
  "desktopTarget",
  "targetInventory",
  "launchingApplication",
];

const privateDisplayLabelTables = [
  ["projects", "name"],
  ["chats", "title"],
  ["terminals", "title"],
  ["explorers", "title"],
  ["codeTabs", "title"],
  ["browsers", "title"],
  ["remoteSurfaces", "title"],
  ["projectViews", "title"],
  ["tabGroups", "title"],
];

const surfacePrivateStateTables = [
  ["terminals", ["directoryPath", "serviceCommand"]],
  ["explorers", ["selectedPath"]],
  ["browsers", ["url"]],
  ["remoteSurfaces", []],
];

async function typescriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) return typescriptFiles(path);
      return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
    }),
  );
  return nested.flat().sort();
}

let applicationSourceCorpusPromise;

async function applicationSourceCorpus() {
  applicationSourceCorpusPromise ??=
    readApplicationSourceCorpus(repositoryRoot);
  return applicationSourceCorpusPromise;
}

async function readApplicationSourceText() {
  return combineApplicationSources(await applicationSourceCorpus());
}

function lineForOffset(text, offset) {
  return text.slice(0, offset).split("\n").length;
}

function namedImportsFrom(sourceText, moduleName) {
  const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const expression = new RegExp(
    `import\\s+(?:type\\s+)?\\{([\\s\\S]*?)\\}\\s+from\\s+["']${escaped}["']`,
    "gu",
  );
  return [...sourceText.matchAll(expression)].flatMap((match) =>
    match[1]
      .split(",")
      .map((entry) =>
        entry
          .trim()
          .replace(/^type\s+/u, "")
          .split(/\s+as\s+/u, 1)[0]
          ?.trim(),
      )
      .filter(Boolean),
  );
}

async function taskProductionDependencyAudit() {
  const files = await typescriptFiles(serverSourcePath);
  const failures = [];
  const taskProtocolSources = [];
  for (const file of files) {
    const sourceText = await readFile(file, "utf8");
    const relativeFile = normalizeSourcePath(
      file.slice(repositoryRoot.length + 1),
    );
    const taskImports = namedImportsFrom(sourceText, "@cantrip/protocol/tasks");
    if (taskImports.length > 0) taskProtocolSources.push(relativeFile);
    for (const symbol of taskImports) {
      if (prohibitedTaskProtocolSymbols.has(symbol)) {
        failures.push(
          `${relativeFile}: prohibited trusted Task symbol ${symbol}`,
        );
      }
    }
    for (const match of sourceText.matchAll(
      /(?:from\s*|import\s*\(\s*)["']([^"']+)["']/gu,
    )) {
      const target = match[1];
      if (
        target === "@cantrip/crypto" ||
        target.startsWith("@cantrip/crypto/") ||
        /(?:^|\/)packages\/crypto(?:\/|$)/u.test(target) ||
        /(?:^|\/)cantrip_(?:app|worker)\/src\/.*(?:encryption|task-operation)/u.test(
          target,
        )
      ) {
        failures.push(
          `${relativeFile}:${lineForOffset(sourceText, match.index)} imports trusted endpoint code (${target})`,
        );
      }
    }
    for (const match of sourceText.matchAll(
      /\bdecryptTask[A-Z][A-Za-z0-9_]*/gu,
    )) {
      failures.push(
        `${relativeFile}:${lineForOffset(sourceText, match.index)} references ${match[0]}`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Cantrip Server crossed the Task E2EE boundary:\n${failures.join("\n")}`,
    );
  }
  return {
    productionCryptoImports: 0,
    prohibitedTrustedTaskImports: 0,
    taskProtocolSources: [...new Set(taskProtocolSources)].sort(),
  };
}

async function policyProductionDependencyAudit() {
  const files = await typescriptFiles(serverSourcePath);
  const failures = [];
  const opaqueProtocolSources = [];
  for (const file of files) {
    const sourceText = await readFile(file, "utf8");
    const relativeFile = normalizeSourcePath(
      file.slice(repositoryRoot.length + 1),
    );
    const policyImports = namedImportsFrom(
      sourceText,
      "@cantrip/protocol/policies",
    );
    if (
      policyImports.some((symbol) =>
        /(?:Encrypted|Opaque|Wire).*(?:Policy)|Policy.*(?:Encrypted|Opaque|Wire)/u.test(
          symbol,
        ),
      )
    ) {
      opaqueProtocolSources.push(relativeFile);
    }
    if (!relativeFile.endsWith("/policies/templates.ts")) {
      for (const symbol of policyImports) {
        if (prohibitedPolicyProtocolSymbols.has(symbol)) {
          failures.push(
            `${relativeFile}: prohibited trusted policy symbol ${symbol}`,
          );
        }
      }
    }
    for (const match of sourceText.matchAll(
      /\b(?:buildAgentPolicyContext|buildEncryptedAgentPolicyContext|decryptPolicy(?:Body|Summary)Content|openPolicy(?:Cli|Wire))[A-Za-z0-9_]*/gu,
    )) {
      failures.push(
        `${relativeFile}:${lineForOffset(sourceText, match.index)} references trusted policy code (${match[0]})`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Cantrip Server crossed the policy E2EE boundary:\n${failures.join("\n")}`,
    );
  }
  return {
    prohibitedTrustedPolicyImports: 0,
    opaqueProtocolSources: [...new Set(opaqueProtocolSources)].sort(),
  };
}

async function privateDisplayLabelProductionDependencyAudit() {
  const files = await typescriptFiles(serverSourcePath);
  const failures = [];
  const opaqueProtocolSources = [];
  for (const file of files) {
    const sourceText = await readFile(file, "utf8");
    const relativeFile = normalizeSourcePath(
      file.slice(repositoryRoot.length + 1),
    );
    const protocolImports = namedImportsFrom(sourceText, "@cantrip/protocol");
    if (
      protocolImports.some(
        (symbol) =>
          /(?:Wire|Encrypted|Opaque)/u.test(symbol) &&
          /(?:Browser|Chat|CodeTab|Explorer|Project|Remote|TabGroup|Terminal)/u.test(
            symbol,
          ),
      )
    ) {
      opaqueProtocolSources.push(relativeFile);
    }
    for (const symbol of protocolImports) {
      if (prohibitedPrivateDisplayLabelProtocolSymbols.has(symbol)) {
        failures.push(
          `${relativeFile}: prohibited trusted private-label symbol ${symbol}`,
        );
      }
    }
    for (const match of sourceText.matchAll(
      /\b(?:decodePrivateDisplayLabelForClient|decryptPrivateDisplayLabel|encodePrivateDisplayLabelForClient)\b/gu,
    )) {
      failures.push(
        `${relativeFile}:${lineForOffset(sourceText, match.index)} references trusted private-label code (${match[0]})`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Cantrip Server crossed the private-display-label E2EE boundary:\n${failures.join("\n")}`,
    );
  }
  return {
    productionCryptoImports: 0,
    prohibitedTrustedLabelImports: 0,
    opaqueProtocolSources: [...new Set(opaqueProtocolSources)].sort(),
  };
}

async function surfacePrivateStateProductionDependencyAudit() {
  const files = await typescriptFiles(serverSourcePath);
  const failures = [];
  const opaqueProtocolSources = [];
  for (const file of files) {
    const sourceText = await readFile(file, "utf8");
    const relativeFile = normalizeSourcePath(
      file.slice(repositoryRoot.length + 1),
    );
    const protocolImports = namedImportsFrom(sourceText, "@cantrip/protocol");
    const contentImports = namedImportsFrom(
      sourceText,
      "@cantrip/protocol/surface-private-state",
    );
    if (
      [...protocolImports, ...contentImports].some((symbol) =>
        /(?:Encrypted|Opaque|Wire).*(?:Browser|Explorer|Remote|Surface|Terminal)|SurfacePrivateStateOpaque/u.test(
          symbol,
        ),
      )
    ) {
      opaqueProtocolSources.push(relativeFile);
    }
    for (const symbol of protocolImports) {
      if (prohibitedSurfacePrivateStateProtocolSymbols.has(symbol)) {
        failures.push(
          `${relativeFile}: prohibited trusted surface-state symbol ${symbol}`,
        );
      }
    }
    for (const symbol of contentImports) {
      if (prohibitedSurfacePrivateStateContentSymbols.has(symbol)) {
        failures.push(
          `${relativeFile}: prohibited protected surface-state content symbol ${symbol}`,
        );
      }
    }
    for (const match of sourceText.matchAll(
      /(?:from\s*|import\s*\(\s*)["']([^"']+)["']/gu,
    )) {
      const target = match[1];
      if (
        target === "@cantrip/crypto" ||
        target.startsWith("@cantrip/crypto/") ||
        /(?:^|\/)packages\/crypto(?:\/|$)/u.test(target) ||
        /(?:^|\/)cantrip_(?:app|worker)\/src\/.*(?:surface-private-state|browser-private-state|desktop-private-state|terminal-private-state)/u.test(
          target,
        )
      ) {
        failures.push(
          `${relativeFile}:${lineForOffset(sourceText, match.index)} imports trusted surface-state endpoint code (${target})`,
        );
      }
    }
    const guestAdmissionFields = guestDesktopAdmissionFieldRanges(sourceText);
    for (const field of prohibitedSurfacePrivateStateFields) {
      const expression = new RegExp(`\\b${field}\\b`, "gu");
      for (const match of sourceText.matchAll(expression)) {
        if (
          field === "desktopTarget" &&
          guestAdmissionFields.some(
            ([start, end]) => match.index >= start && match.index < end,
          )
        )
          continue;
        failures.push(
          `${relativeFile}:${lineForOffset(sourceText, match.index)} references protected surface-state field ${field}`,
        );
      }
    }
    for (const match of sourceText.matchAll(
      /\b(?:decodeSurfacePrivateStateForClient|decodeSurfacePrivateStateForWorker|decryptSurfacePrivateState|encodeSurfacePrivateStateForClient|encodeSurfacePrivateStateForWorker|encryptSurfacePrivateState|openBrowserPersistentPrivateState|openRemoteDesktopPersistentPrivateState|openTerminalPrivateState)\b/gu,
    )) {
      failures.push(
        `${relativeFile}:${lineForOffset(sourceText, match.index)} references trusted surface-state endpoint code (${match[0]})`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Cantrip Server crossed the surface-private-state E2EE boundary:\n${failures.join("\n")}`,
    );
  }
  return {
    productionCryptoImports: 0,
    prohibitedTrustedSurfaceStateImports: 0,
    opaqueProtocolSources: [...new Set(opaqueProtocolSources)].sort(),
  };
}

async function surfaceStreamProductionDependencyAudit() {
  const files = await typescriptFiles(serverSourcePath);
  const failures = [];
  const opaqueProtocolSources = [];
  for (const file of files) {
    const sourceText = await readFile(file, "utf8");
    const relativeFile = normalizeSourcePath(
      file.slice(repositoryRoot.length + 1),
    );
    const imports = namedImportsFrom(
      sourceText,
      "@cantrip/protocol/surface-stream",
    );
    if (imports.length > 0) opaqueProtocolSources.push(relativeFile);
    for (const symbol of imports) {
      if (prohibitedSurfaceStreamContentSymbols.has(symbol)) {
        failures.push(
          `${relativeFile}: prohibited trusted surface-stream content symbol ${symbol}`,
        );
      }
    }
    for (const match of sourceText.matchAll(
      /\b(?:decryptSurfaceStreamPayload|encryptSurfaceStreamPayload|open(?:Client|Worker)SurfaceStreamContent|protect(?:Client|Worker)SurfaceStreamContent)\b/gu,
    )) {
      failures.push(
        `${relativeFile}:${lineForOffset(sourceText, match.index)} references trusted surface-stream endpoint code (${match[0]})`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Cantrip Server crossed the surface-stream E2EE boundary:\n${failures.join("\n")}`,
    );
  }
  return {
    prohibitedTrustedSurfaceStreamImports: 0,
    opaqueProtocolSources: [...new Set(opaqueProtocolSources)].sort(),
  };
}

async function repositoryOperationProductionDependencyAudit() {
  const files = await typescriptFiles(serverSourcePath);
  const failures = [];
  const opaqueProtocolSources = [];
  for (const file of files) {
    const sourceText = await readFile(file, "utf8");
    const relativeFile = normalizeSourcePath(
      file.slice(repositoryRoot.length + 1),
    );
    const imports = namedImportsFrom(
      sourceText,
      "@cantrip/protocol/repository-operation",
    );
    if (imports.length > 0) opaqueProtocolSources.push(relativeFile);
    for (const symbol of imports) {
      if (prohibitedRepositoryOperationContentSymbols.has(symbol)) {
        failures.push(
          `${relativeFile}: prohibited trusted repository-operation symbol ${symbol}`,
        );
      }
    }
    for (const match of sourceText.matchAll(
      /\b(?:open|protect)(?:Worker)?RepositoryOperationContent\b/gu,
    )) {
      failures.push(
        `${relativeFile}:${lineForOffset(sourceText, match.index)} references trusted repository-operation endpoint code (${match[0]})`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Cantrip Server crossed the repository-operation E2EE boundary:\n${failures.join("\n")}`,
    );
  }
  return {
    prohibitedTrustedRepositoryOperationImports: 0,
    opaqueProtocolSources: [...new Set(opaqueProtocolSources)].sort(),
  };
}

async function remoteSurfaceStreamProductionDependencyAudit() {
  const files = await typescriptFiles(serverSourcePath);
  const failures = [];
  for (const file of files) {
    const sourceText = await readFile(file, "utf8");
    const relativeFile = normalizeSourcePath(
      file.slice(repositoryRoot.length + 1),
    );
    for (const match of sourceText.matchAll(
      /(?:from\s*|import\s*\(\s*)["']([^"']+)["']/gu,
    )) {
      const target = match[1];
      if (
        target === "@cantrip/protocol/remote-surface-stream" ||
        /(?:^|\/)packages\/protocol\/src\/remote-surface-stream(?:\.js|\.ts)?$/u.test(
          target,
        ) ||
        /(?:^|\/)cantrip_(?:app|worker)\/src\/remote-surface-stream-encryption/u.test(
          target,
        )
      ) {
        failures.push(
          `${relativeFile}:${lineForOffset(sourceText, match.index)} imports trusted Remote Surface stream code (${target})`,
        );
      }
    }
    for (const match of sourceText.matchAll(
      /\b(?:decodeRemoteSurfaceProtectedPayload|decryptRemoteSurfaceStreamPayload|encodeRemoteSurfaceProtectedPayload|encryptRemoteSurfaceStreamPayload|openRemoteSurfaceStreamPayload|openWorkerRemoteSurfaceStreamPayload|protectRemoteSurfaceStreamPayload|protectWorkerRemoteSurfaceStreamPayload|remoteSurfaceStreamAssociatedData)\b/gu,
    )) {
      failures.push(
        `${relativeFile}:${lineForOffset(sourceText, match.index)} references trusted Remote Surface stream code (${match[0]})`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Cantrip Server crossed the Remote Surface stream E2EE boundary:\n${failures.join("\n")}`,
    );
  }
  return {
    productionCryptoImports: 0,
    prohibitedTrustedRemoteSurfaceStreamImports: 0,
  };
}
function routeBoundary(path) {
  if (path === "/api" || path === "/api/bootstrap" || path === "/version") {
    return "public-bootstrap";
  }
  if (
    path === "/api/auth/login" ||
    path === "/api/auth/register" ||
    path === "/api/auth/session"
  ) {
    return "public-authentication";
  }
  if (
    path.endsWith("/connect") &&
    path.startsWith("/api/tunnel-attachments/")
  ) {
    return "external-credential";
  }
  if (path.startsWith("/api/internal/")) return "worker-control";
  return "application-principal";
}

function ownerEvidence(path, text) {
  if (path === "/api" || path === "/api/bootstrap" || path === "/version")
    return "public";
  if (path.startsWith("/api/auth/")) return "session-boundary";
  if (
    path.endsWith("/connect") &&
    path.startsWith("/api/tunnel-attachments/")
  ) {
    return "attachment-credential";
  }
  if (path.startsWith("/api/internal/")) return "worker-credential";
  if (
    text.includes("applicationOwnerId(") ||
    text.includes("principalOwnerId(") ||
    text.includes("request.principal")
  ) {
    return "request-principal";
  }
  if (text.includes("LOCAL_USER_ID")) return "legacy-local-owner";
  return "delegated-or-missing-review";
}

function skipSpace(text, start) {
  let cursor = start;
  while (/\s/u.test(text[cursor] ?? "")) cursor += 1;
  return cursor;
}

function matchingDelimiter(text, start, open, close) {
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let cursor = start; cursor < text.length; cursor += 1) {
    const character = text[cursor];
    const next = text[cursor + 1];
    if (lineComment) {
      if (character === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (character === "*" && next === "/") {
        blockComment = false;
        cursor += 1;
      }
      continue;
    }
    if (quote) {
      if (character === "\\") {
        cursor += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === "/" && next === "/") {
      lineComment = true;
      cursor += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      blockComment = true;
      cursor += 1;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === open) depth += 1;
    if (character === close) {
      depth -= 1;
      if (depth === 0) return cursor;
    }
  }
  throw new Error(`Could not find ${close} for delimiter at byte ${start}.`);
}

function parseRoutes(sourceText, file) {
  return readStaticServerRoutes(sourceText, file).map((route) => ({
    boundary: routeBoundary(route.path),
    file: route.file,
    line: route.line,
    method: route.method,
    ownerEvidence: ownerEvidence(route.path, route.source),
    path: route.path,
    source: route.source,
    transport: /\bwebsocket\s*:\s*true\b/u.test(route.source)
      ? "websocket"
      : "http",
  }));
}

function taskRouteBoundaryAudit(routes) {
  const requirements = [
    [
      "GET",
      "/api/tasks/:chatId/inference-route",
      "taskInferenceRouteViewSchema",
      "minimized-provider-route-control",
    ],
    [
      "POST",
      "/api/tasks/:chatId/inference-route",
      "taskInferenceRouteChangeRequestSchema",
      "minimized-provider-route-control",
    ],
    [
      "POST",
      "/api/projects/:projectId/tasks",
      "encryptedTaskCreateSchema",
      "opaque-create",
    ],
    ["GET", "/api/tasks/:chatId", "taskOpaqueSummarySchema", "opaque-read"],
    [
      "POST",
      "/api/tasks/:chatId/recover",
      "taskOpaqueSummarySchema",
      "minimized-recovery-control",
    ],
    [
      "GET",
      "/api/tasks/:chatId/dashboard",
      "taskImplementationOpaqueDashboardSchema",
      "opaque-dashboard",
    ],
    [
      "PATCH",
      "/api/tasks/:chatId/draft",
      "taskOpaqueMutationSchema",
      "opaque-mutation",
    ],
    [
      "PATCH",
      "/api/tasks/:chatId/plan",
      "taskOpaqueMutationSchema",
      "opaque-mutation",
    ],
    [
      "POST",
      "/api/tasks/:chatId/start",
      "taskOperationStartSchema",
      "minimized-operation-control",
    ],
    [
      "POST",
      "/api/tasks/:chatId/plan",
      "taskOperationStartSchema",
      "minimized-operation-control",
    ],
    [
      "POST",
      "/api/tasks/:chatId/continue",
      "taskOperationStartSchema",
      "minimized-operation-control",
    ],
    [
      "POST",
      "/api/tasks/:chatId/begin-implementation",
      "taskOperationStartSchema",
      "minimized-operation-control",
    ],
    [
      "POST",
      "/api/tasks/:chatId/retry",
      "taskOperationStartSchema",
      "minimized-operation-control",
    ],
    [
      "GET",
      "/api/chats/:chatId/messages",
      "listTaskMessages",
      "opaque-task-history",
    ],
    [
      "POST",
      "/api/chats/:chatId/turns",
      "encryptedChatTurnCreateSchema",
      "opaque-task-conversation",
    ],
    [
      "GET",
      "/api/chats/:chatId/queue",
      "encryptedQueuedPromptListSchema",
      "opaque-task-queue",
    ],
    [
      "POST",
      "/api/chats/:chatId/queue",
      "queuedPromptOpaqueContentSchema",
      "opaque-task-queue",
    ],
    [
      "PATCH",
      "/api/queued-prompts/:promptId",
      "encryptedQueuedPromptUpdateSchema",
      "opaque-task-queue",
    ],
  ];
  const plaintextGuardedRoutes = [
    ["POST", "/api/chats/:chatId/console"],
    ["POST", "/api/chats/:chatId/fork"],
    ["POST", "/api/chats/:chatId/goal"],
    ["POST", "/api/chats/:chatId/messages"],
    ["POST", "/api/chats/:chatId/sync"],
    ["POST", "/api/queued-prompts/:promptId/steer"],
  ];
  const contracts = [];
  for (const [method, path, marker, contract] of requirements) {
    const route = routes.find(
      (candidate) => candidate.method === method && candidate.path === path,
    );
    if (!route || !route.source.includes(marker)) {
      throw new Error(
        `Task E2EE route contract is missing ${method} ${path} (${marker}).`,
      );
    }
    contracts.push({ contract, method, path });
  }
  for (const [method, path] of plaintextGuardedRoutes) {
    const route = routes.find(
      (candidate) => candidate.method === method && candidate.path === path,
    );
    if (!route || !/experience\s*===\s*"task"/u.test(route.source)) {
      throw new Error(
        `Plaintext Task ingress guard is missing from ${method} ${path}.`,
      );
    }
    contracts.push({
      contract: "rejects-plaintext-task-ingress",
      method,
      path,
    });
  }
  return contracts.sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.method.localeCompare(right.method),
  );
}

function privateDisplayLabelRouteBoundaryAudit(routes) {
  const requirements = [
    ["GET", "/api/projects", "projectWireListSchema", "opaque-list"],
    [
      "GET",
      "/api/projects/:projectId/conversations",
      "conversationCatalogWirePageSchema",
      "opaque-conversation-catalog",
    ],
    [
      "POST",
      "/api/projects/from-folder",
      "encryptedManagedFolderProjectCreateSchema",
      "encrypted-create",
    ],
    [
      "POST",
      "/api/projects/from-github",
      "encryptedGithubProjectCreateSchema",
      "encrypted-create",
    ],
    [
      "GET",
      "/api/projects/:projectId/chats",
      "chatWireListSchema",
      "opaque-list",
    ],
    [
      "GET",
      "/api/projects/:projectId/archived-chats",
      "archivedChatWireListSchema",
      "opaque-archive-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/chats",
      "encryptedChatCreateSchema",
      "encrypted-create",
    ],
    [
      "POST",
      "/api/projects/:projectId/tasks",
      "encryptedTaskCreateSchema",
      "encrypted-create",
    ],
    [
      "PATCH",
      "/api/chats/:chatId",
      "encryptedChatUpdateSchema",
      "encrypted-update",
    ],
    [
      "POST",
      "/api/chats/:chatId/fork",
      "encryptedChatForkSchema",
      "encrypted-copy",
    ],
    [
      "POST",
      "/api/chats/:chatId/restore",
      "chatWireSummarySchema",
      "opaque-restore",
    ],
    [
      "POST",
      "/api/chats/:chatId/console",
      "encryptedLinkedConsoleCreateSchema",
      "encrypted-create",
    ],
    [
      "GET",
      "/api/projects/:projectId/terminals",
      "terminalWireListSchema",
      "opaque-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/terminals",
      "encryptedTerminalCreateSchema",
      "encrypted-create",
    ],
    [
      "PATCH",
      "/api/terminals/:terminalId",
      "encryptedTerminalUpdateSchema",
      "encrypted-update",
    ],
    [
      "GET",
      "/api/projects/:projectId/explorers",
      "explorerWireListSchema",
      "opaque-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/explorers",
      "encryptedExplorerCreateSchema",
      "encrypted-create",
    ],
    [
      "PATCH",
      "/api/explorers/:explorerId",
      "encryptedExplorerUpdateSchema",
      "encrypted-update",
    ],
    [
      "GET",
      "/api/projects/:projectId/code-tabs",
      "codeTabWireListSchema",
      "opaque-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/code-tabs",
      "encryptedCodeTabCreateSchema",
      "encrypted-create",
    ],
    [
      "PATCH",
      "/api/code-tabs/:codeTabId",
      "encryptedCodeTabUpdateSchema",
      "encrypted-update",
    ],
    [
      "GET",
      "/api/projects/:projectId/browsers",
      "browserWireListSchema",
      "opaque-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/browsers",
      "encryptedBrowserCreateSchema",
      "encrypted-create",
    ],
    [
      "PATCH",
      "/api/browsers/:browserId",
      "encryptedBrowserUpdateSchema",
      "encrypted-update",
    ],
    [
      "GET",
      "/api/projects/:projectId/remote-desktops",
      "remoteDesktopWireListSchema",
      "opaque-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/remote-desktops",
      "encryptedRemoteDesktopCreateSchema",
      "encrypted-create",
    ],
    [
      "GET",
      "/api/remote-desktops/:desktopId",
      "remoteDesktopWireSummarySchema",
      "opaque-read",
    ],
    [
      "GET",
      "/api/projects/:projectId/remote-surfaces",
      "remoteSurfaceWireListSchema",
      "opaque-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/remote-surfaces",
      "encryptedRemoteSurfaceCreateSchema",
      "encrypted-create",
    ],
    [
      "PATCH",
      "/api/remote-surfaces/:surfaceId",
      "encryptedRemoteSurfaceUpdateSchema",
      "encrypted-update",
    ],
    [
      "GET",
      "/api/projects/:projectId/views",
      "projectViewWireListSchema",
      "opaque-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/views",
      "encryptedProjectViewCreateSchema",
      "encrypted-create",
    ],
    [
      "PATCH",
      "/api/project-views/:viewId",
      "encryptedProjectViewUpdateSchema",
      "encrypted-update",
    ],
    [
      "GET",
      "/api/projects/:projectId/panes",
      "projectTabLayoutWireSummarySchema",
      "opaque-layout",
    ],
    [
      "PATCH",
      "/api/projects/:projectId/panes/:paneId",
      "encryptedProjectPaneUpdateSchema",
      "encrypted-update",
    ],
    [
      "GET",
      "/api/projects/:projectId/execution-targets",
      "executionTargetWireCatalogSchema",
      "opaque-target-catalog",
    ],
  ];
  const contracts = [];
  for (const [method, path, marker, contract] of requirements) {
    const route = routes.find(
      (candidate) => candidate.method === method && candidate.path === path,
    );
    if (!route || !route.source.includes(marker)) {
      throw new Error(
        `Private-label E2EE route contract is missing ${method} ${path} (${marker}).`,
      );
    }
    contracts.push({ contract, method, path });
  }
  return contracts.sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.method.localeCompare(right.method),
  );
}

function surfacePrivateStateRouteBoundaryAudit(routes) {
  const requirements = [
    [
      "GET",
      "/api/projects/:projectId/terminals",
      "terminalWireListSchema",
      "opaque-terminal-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/terminals",
      "encryptedTerminalCreateSchema",
      "encrypted-terminal-create",
    ],
    [
      "PATCH",
      "/api/terminals/:terminalId",
      "encryptedTerminalUpdateSchema",
      "opaque-terminal-update",
    ],
    [
      "PUT",
      "/api/terminals/:terminalId/service",
      "encryptedTerminalServiceConfigurationSchema",
      "encrypted-service-configuration",
    ],
    [
      "GET",
      "/api/terminals/:terminalId/script-commands",
      "stateProtection: context.stateProtection",
      "opaque-script-discovery",
    ],
    [
      "POST",
      "/api/terminals/:terminalId/direct",
      "stateProtection: context.stateProtection",
      "opaque-direct-open",
    ],
    [
      "GET",
      "/api/terminals/:terminalId/connect",
      "stateProtection: context.stateProtection",
      "opaque-terminal-open",
    ],
    [
      "GET",
      "/api/projects/:projectId/explorers",
      "explorerWireListSchema",
      "opaque-explorer-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/explorers",
      "encryptedExplorerCreateSchema",
      "encrypted-explorer-create",
    ],
    [
      "PATCH",
      "/api/explorers/:explorerId",
      "encryptedExplorerUpdateSchema",
      "opaque-explorer-update",
    ],
    [
      "PATCH",
      "/api/explorers/:explorerId/worktree",
      "encryptedExplorerWorktreeUpdateSchema",
      "encrypted-selection-reset",
    ],
    [
      "PATCH",
      "/api/explorers/:explorerId/view-state",
      "encryptedExplorerViewStateUpdateSchema",
      "encrypted-selection-update",
    ],
    [
      "GET",
      "/api/projects/:projectId/browsers",
      "browserWireListSchema",
      "opaque-browser-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/browsers",
      "encryptedBrowserCreateSchema",
      "encrypted-browser-create",
    ],
    [
      "PATCH",
      "/api/browsers/:browserId",
      "encryptedBrowserUpdateSchema",
      "encrypted-browser-update",
    ],
    [
      "POST",
      "/api/browsers/:browserId/tunnel",
      "browserTunnelWireRequestSchema",
      "opaque-tunnel-configuration",
    ],
    [
      "GET",
      "/api/projects/:projectId/remote-desktops",
      "remoteDesktopWireListSchema",
      "opaque-desktop-list",
    ],
    [
      "GET",
      "/api/projects/:projectId/remote-desktop-fleet",
      "inventoryProtection: inventory.stateProtection",
      "opaque-desktop-inventory",
    ],
    [
      "GET",
      "/api/remote-desktops/:desktopId",
      "remoteDesktopWireSummarySchema",
      "opaque-desktop-read",
    ],
    [
      "PATCH",
      "/api/remote-desktops/:desktopId",
      "encryptedRemoteDesktopUpdateSchema",
      "encrypted-desktop-update",
    ],
    [
      "POST",
      "/api/projects/:projectId/remote-desktops",
      "encryptedRemoteDesktopCreateSchema",
      "encrypted-desktop-create",
    ],
    [
      "GET",
      "/api/projects/:projectId/remote-surfaces",
      "remoteSurfaceWireListSchema",
      "opaque-surface-list",
    ],
    [
      "POST",
      "/api/projects/:projectId/remote-surfaces",
      "encryptedRemoteSurfaceCreateSchema",
      "encrypted-surface-create",
    ],
    [
      "PATCH",
      "/api/remote-surfaces/:surfaceId",
      "encryptedRemoteSurfaceUpdateSchema",
      "encrypted-surface-update",
    ],
    [
      "GET",
      "/api/remote-surfaces/:surfaceId/connect",
      "stateProtection: context.surface.stateProtection",
      "opaque-surface-attach",
    ],
    [
      "GET",
      "/api/remote-surfaces/:surfaceId/connect",
      '"Remote Surface could not be opened."',
      "generic-surface-bridge-errors",
    ],
    [
      "GET",
      "/api/projects/:projectId/execution-targets",
      "executionTargetWireCatalogSchema",
      "opaque-id-only-target-catalog",
    ],
    [
      "POST",
      "/api/internal/cli",
      "executeCliCommand",
      "worker-encrypted-browser-navigation",
    ],
  ];
  const contracts = [];
  for (const [method, path, marker, contract] of requirements) {
    const route = routes.find(
      (candidate) => candidate.method === method && candidate.path === path,
    );
    if (!route || !route.source.includes(marker)) {
      throw new Error(
        `Surface private-state E2EE route contract is missing ${method} ${path} (${marker}).`,
      );
    }
    contracts.push({ contract, method, path });
  }
  return contracts.sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.method.localeCompare(right.method),
  );
}

function surfaceStreamRouteBoundaryAudit(routes, applicationText) {
  const failures = [];
  const requirements = [
    [
      "POST",
      "/api/file-documents/:documentId/operation",
      "surfaceStreamWireRequestSchema",
      "opaque-file-document-operation",
    ],
    [
      "POST",
      "/api/explorers/:explorerId/operation",
      "explorerOperationWireRequestSchema",
      "opaque-explorer-operation",
    ],
    [
      "GET",
      "/api/terminals/:terminalId/connect",
      "protectedData: message.data.protectedData",
      "opaque-terminal-websocket",
    ],
    [
      "POST",
      "/api/internal/cli",
      "executeCliCommand",
      "worker-encrypted-surface-cli",
    ],
  ];
  const contracts = [];
  for (const [method, path, marker, contract] of requirements) {
    const route = routes.find(
      (candidate) => candidate.method === method && candidate.path === path,
    );
    if (!route || !route.source.includes(marker)) {
      failures.push(
        `Surface-stream route contract is missing ${method} ${path} (${marker}).`,
      );
      continue;
    }
    contracts.push({ contract, method, path });
  }
  for (const path of [
    "/api/explorers/:explorerId/directory",
    "/api/explorers/:explorerId/directory/commits",
    "/api/explorers/:explorerId/file",
    "/api/explorers/:explorerId/media",
  ]) {
    if (routes.some((route) => route.path === path)) {
      failures.push(`Legacy plaintext Explorer route remains: ${path}.`);
    }
  }
  for (const marker of [
    "surfaceStreamWireArgument(call.arguments)",
    'operation: "explorer.list"',
    'operation: "terminal.read"',
    'operation: "terminal.send"',
  ]) {
    if (!applicationText.includes(marker)) {
      failures.push(`Protected surface CLI relay is missing ${marker}.`);
    }
  }
  if (/send\(\{\s*type:\s*"output",\s*data:/u.test(applicationText)) {
    failures.push("Terminal WebSocket still sends plaintext output data.");
  }
  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
  }
  return contracts.sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.method.localeCompare(right.method),
  );
}

function repositoryOperationRouteBoundaryAudit(
  routes,
  applicationText,
  protocolText,
  clientText,
  workerText,
  dispatcherText,
) {
  const failures = [];
  const method = "POST";
  const path =
    "/api/projects/:projectId/worktrees/:worktreeId/repository-operation";
  const route = routes.find(
    (candidate) => candidate.method === method && candidate.path === path,
  );
  const workerPath = "/api/workers/:workerId/repository-operation";
  const workerRoute = routes.find(
    (candidate) => candidate.method === method && candidate.path === workerPath,
  );
  for (const marker of [
    "repositoryOperationWireRequestSchema",
    "repositoryOperationWireResponseSchema",
    'type: "repository.operation"',
  ]) {
    if (!route?.source.includes(marker)) {
      failures.push(
        `Protected repository route is missing ${method} ${path} (${marker}).`,
      );
    }
  }
  for (const marker of [
    "repositoryWorkerOperationWireRequestSchema",
    "repositoryOperationWireResponseSchema",
    'type: "repository.operation"',
  ]) {
    if (!workerRoute?.source.includes(marker)) {
      failures.push(
        `Protected worker repository route is missing ${method} ${workerPath} (${marker}).`,
      );
    }
  }
  for (const marker of [
    "repositoryOperationOpaqueSchema",
    "protectedRequest: repositoryOperationOpaqueSchema",
    "protectedResponse: repositoryOperationOpaqueSchema",
  ]) {
    if (!protocolText.includes(marker)) {
      failures.push(`Repository-operation protocol is missing ${marker}.`);
    }
  }
  for (const marker of [
    "runProtectedRepositoryOperation",
    "runProtectedWorkerRepositoryOperation",
    "registerWorkerRepositoryMetadata",
    "resolveWorkerRepositoryMetadata",
    "protectWorkerRepositoryIdentity",
    "protectReplicaRepository",
    "openProjectReplicaJob",
    "encryptedProjectReplicaProvisionCreateSchema",
    "encryptedProjectReplicaSynchronizeCreateSchema",
    "encryptedProjectReplicaRemoveCreateSchema",
    "protectRepositoryOperationContent",
    "openRepositoryOperationContent",
    "getProjectWorktreeWireList",
    "generateProjectWorktreeGitDraft",
    'type: "worktree.status"',
    'type: "git.agent.generate"',
    "Protected path unavailable",
    "/repository-operation",
  ]) {
    if (!clientText.includes(marker)) {
      failures.push(`Client protected repository path is missing ${marker}.`);
    }
  }
  if (clientText.includes("/git/operations")) {
    failures.push(
      "Client still calls a plaintext managed Git operation route.",
    );
  }
  if (clientText.includes("/api/github/")) {
    failures.push("Client still calls a plaintext GitHub catalog route.");
  }
  if (clientText.includes("/checkout")) {
    failures.push(
      "Client still calls the plaintext pull-request checkout route.",
    );
  }
  for (const marker of [
    'case "repository.operation"',
    "repositoryOperationReplay.reserve",
    "openWorkerRepositoryOperationContent",
    "protectWorkerRepositoryOperationContent",
    'from "./repository-operation-dispatch.js"',
    "outcome = await dispatchRepositoryOperation({",
    "store: repositoryManagedOperations",
    "inspect: inspectGitManagedOperation",
    "dispatch: (trustedCommand) => handleCommand(trustedCommand, emit)",
    "routingRegistry.resolveCommand",
    "routingRegistry.protectResult",
    "routingRegistry.protectMetadata",
    "routingRegistry.resolveMetadata",
    "repository-routing.json",
    'request.type === "git.agent.generate"',
    "gitAgentDraftCreateSchema.parse(request.arguments)",
    "GIT_AGENT_INSTRUCTIONS",
    "Protected repository operation failed on the worker.",
  ]) {
    if (!workerText.includes(marker)) {
      failures.push(`Worker protected repository path is missing ${marker}.`);
    }
  }
  for (const marker of [
    "export async function dispatchRepositoryOperation",
    "cwd: command.cwd",
    "command.repository ??",
    "store.get(scope)",
    "store.put(scope, stored)",
    'request.type === "git.operation.current"',
    "const trustedCommand = workerCommandSchema.parse({",
    "let result = await dispatch(trustedCommand)",
  ]) {
    if (!dispatcherText.includes(marker)) {
      failures.push(`Worker repository dispatcher is missing ${marker}.`);
    }
  }
  for (const marker of [
    "encryptedProjectReplicaProvisionCreateSchema",
    "encryptedProjectReplicaSynchronizeCreateSchema",
    "encryptedProjectReplicaRemoveCreateSchema",
    "input.data.nameWithOwner",
  ]) {
    if (!applicationText.includes(marker)) {
      failures.push(
        `Server protected repository lifecycle is missing ${marker}.`,
      );
    }
  }
  for (const marker of [
    "legacyGitRoute",
    "legacyHistoryRoute",
    "legacyGithubContentRoute",
    "legacyGithubCatalogRoute",
    "legacyWorktreeStatusRoute",
    "This plaintext repository route was removed",
    "This plaintext Git agent route was removed",
  ]) {
    if (!applicationText.includes(marker)) {
      failures.push(
        `Server plaintext repository fail-closed guard is missing ${marker}.`,
      );
    }
  }
  if (
    applicationText.includes("repositoryOperationRequestContentSchema") ||
    applicationText.includes("repositoryOperationOutcomeContentSchema")
  ) {
    failures.push(
      "Server application references trusted repository-operation content schemas.",
    );
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
  return {
    protectedRoute: { contract: "opaque-repository-operation", method, path },
    protectedOperationTypes: enumValues(
      protocolText,
      "repositoryOperationTypeSchema",
    ),
    pendingPlaintextPaths: [],
    protectedDurableEndpointState: [
      "managed Git operation context and output:worker-local",
      "repository path, branch, and status routing:worker-local opaque handles",
      "repository identity and managed-folder bootstrap:blind indexes plus worker-local opaque handles",
      "GitHub catalogs and pull-request checkout:protected worker-scoped relay",
      "Git agent request, repository evidence, and draft:protected worker-scoped relay",
      "legacy Git, History, Issues, PR, and release content routes:fail-closed",
      "legacy GitHub catalog routes:fail-closed",
      "legacy worktree status route:fail-closed",
    ],
  };
}

function methodBody(sourceText, methodName) {
  const expression = new RegExp(
    `^  (?:private\\s+)?async\\s+${methodName}\\s*\\(`,
    "mu",
  );
  const match = expression.exec(sourceText);
  if (!match)
    throw new Error(`Missing audited repository method ${methodName}.`);
  const searchStart = match.index + match[0].length;
  const following = sourceText
    .slice(searchStart)
    .search(/^  (?:private\s+)?async\s+[A-Za-z][A-Za-z0-9_]*\s*\(/mu);
  return sourceText.slice(
    match.index,
    following < 0 ? sourceText.length : searchStart + following,
  );
}

async function taskRepositoryBoundaryAudit() {
  const messageWritesPath = resolve(
    serverSourcePath,
    "db/repository/message-writes.ts",
  );
  const queuedPromptsPath = resolve(
    serverSourcePath,
    "db/repository/queued-prompts.ts",
  );
  const automationPath = resolve(serverSourcePath, "db/project-automations.ts");
  const [messageWritesText, queuedPromptsText, automationText] =
    await Promise.all([
      readFile(messageWritesPath, "utf8"),
      readFile(queuedPromptsPath, "utf8"),
      readFile(automationPath, "utf8"),
    ]);
  const agentOnly = [
    ["appendMessage", messageWritesText],
    ["createQueuedPrompt", queuedPromptsText],
    ["updateQueuedPrompt", queuedPromptsText],
  ];
  for (const [method, sourceText] of agentOnly) {
    if (!/experience\s*!==\s*"agent"/u.test(methodBody(sourceText, method))) {
      throw new Error(`${method} no longer rejects encrypted Task chats.`);
    }
  }
  const appendTaskMessage = methodBody(messageWritesText, "appendTaskMessage");
  if (
    !/experience\s*!==\s*"task"/u.test(appendTaskMessage) ||
    !/content:\s*null/u.test(appendTaskMessage) ||
    !/taskProtectedContent:\s*message\.protectedContent/u.test(
      appendTaskMessage,
    )
  ) {
    throw new Error(
      "appendTaskMessage no longer enforces opaque Task storage.",
    );
  }
  if (
    !/eq\(schema\.chats\.experience,\s*"agent"\)/u.test(
      methodBody(automationText, "target"),
    )
  ) {
    throw new Error("Project automations may target encrypted Task chats.");
  }
  return [
    "appendMessage:agent-only",
    "appendTaskMessage:opaque-task-only",
    "createQueuedPrompt:agent-only",
    "projectAutomation.target:agent-only",
    "updateQueuedPrompt:agent-only",
  ];
}

async function projectAutomationContentBoundaryAudit() {
  const schemaPath = resolve(serverSourcePath, "db/schema.ts");
  const repositoryPath = resolve(serverSourcePath, "db/project-automations.ts");
  const [
    schemaText,
    repositoryText,
    applicationText,
    protocolText,
    clientText,
    clientSettingsText,
    workerText,
    workerCommandText,
  ] = await Promise.all([
    readFile(schemaPath, "utf8"),
    readFile(repositoryPath, "utf8"),
    readApplicationSourceText(),
    readFile(automationProtocolPath, "utf8"),
    readFile(clientAutomationEncryptionPath, "utf8"),
    readFile(clientAutomationSettingsPath, "utf8"),
    readFile(workerAutomationEncryptionPath, "utf8"),
    readFile(workerPath, "utf8"),
  ]);
  const failures = [];
  const initializer = tableInitializer(schemaText, "projectAutomations");
  for (const field of [
    ["protectedName", "protected_name"],
    ["protectedPrompt", "protected_prompt"],
    ["protectedCondition", "protected_condition"],
  ]) {
    const [property, column] = field;
    if (
      !new RegExp(
        `\\b${property}\\s*:\\s*jsonb\\(["']${column}["']\\)[\\s\\S]*?\\.notNull\\(\\)`,
        "u",
      ).test(initializer)
    ) {
      failures.push(
        `projectAutomations: missing required opaque ${column} storage`,
      );
    }
  }
  for (const field of ["name", "prompt", "condition"]) {
    if (new RegExp(`\\b${field}\\s*:`, "u").test(initializer)) {
      failures.push(
        `projectAutomations: legacy plaintext ${field} field returned`,
      );
    }
    if (
      new RegExp(`\\b(?:row|input)\\.${field}\\b`, "u").test(repositoryText)
    ) {
      failures.push(
        `project automation repository references plaintext ${field}`,
      );
    }
  }
  for (const symbol of [
    "projectAutomationCreateSchema",
    "projectAutomationUpdateSchema",
    "projectAutomationSchema",
    "projectAutomationListSchema",
  ]) {
    if (new RegExp(`\\b${symbol}\\b`, "u").test(applicationText)) {
      failures.push(`Server application imports trusted ${symbol}.`);
    }
  }
  for (const marker of [
    "encryptedProjectAutomationCreateSchema",
    "encryptedProjectAutomationUpdateSchema",
    "projectAutomationOpaqueContentSchema",
    "projectAutomationWireSchema",
  ]) {
    if (!protocolText.includes(marker)) {
      failures.push(`Automation protocol is missing ${marker}.`);
    }
  }
  if (!clientSettingsText.includes("ensureChatWorkerEncryption")) {
    failures.push(
      "Project automation mutations no longer ensure the worker content grant.",
    );
  }
  for (const marker of [
    "protectProjectAutomationCreate",
    "protectProjectAutomationUpdate",
    "openProjectAutomationWire",
    'component: "workflow-content"',
  ]) {
    if (!clientText.includes(marker)) {
      failures.push(`Client automation E2EE path is missing ${marker}.`);
    }
  }
  for (const marker of [
    "protectProjectAutomationDispatch",
    "decryptProjectAutomationContent",
    "evaluateProjectAutomationCondition",
    "protectChatTurn",
  ]) {
    if (!workerText.includes(marker)) {
      failures.push(`Worker automation E2EE path is missing ${marker}.`);
    }
  }
  for (const marker of [
    'case "automation.dispatch.protect"',
    "protectProjectAutomationDispatch",
  ]) {
    if (!workerCommandText.includes(marker)) {
      failures.push(`Worker automation command path is missing ${marker}.`);
    }
  }
  for (const marker of [
    'type: "automation.dispatch.protect"',
    "content: automation.content",
    'text: "Encrypted automation prompt."',
    '"Protected automation dispatch failed."',
  ]) {
    if (!applicationText.includes(marker)) {
      failures.push(`Server automation relay is missing ${marker}.`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Project-automation content boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: ["project_automations"],
    guards: [
      "name-prompt-condition:opaque-jsonb-only",
      "condition-evaluation:worker-only",
      "chat-turn-protection:worker-only",
      "server-dispatch-errors:generic-only",
    ],
  };
}

function tableInitializer(sourceText, declarationName) {
  const declaration = sourceText.indexOf(`export const ${declarationName}`);
  if (declaration < 0) throw new Error(`Missing ${declarationName}.`);
  const start = sourceText.indexOf(
    "(",
    sourceText.indexOf("pgTable", declaration),
  );
  if (start < 0)
    throw new Error(`Missing pgTable initializer for ${declarationName}.`);
  const end = matchingDelimiter(sourceText, start, "(", ")");
  return sourceText.slice(start, end + 1);
}

async function policyRepositoryBoundaryAudit() {
  const schemaPath = resolve(serverSourcePath, "db/schema.ts");
  const repositoryPath = resolve(serverSourcePath, "db/policies.ts");
  const [schemaText, repositoryText, applicationText] = await Promise.all([
    readFile(schemaPath, "utf8"),
    readFile(repositoryPath, "utf8"),
    readApplicationSourceText(),
  ]);
  const failures = [];
  const initializer = tableInitializer(schemaText, "policies");
  for (const [property, column] of [
    ["keyBlindIndex", "key_blind_index"],
    ["protectedSummary", "protected_summary"],
    ["protectedBody", "protected_body"],
  ]) {
    if (
      !new RegExp(
        `\\b${property}\\s*:\\s*(?:text|jsonb)\\(["']${column}["']\\)`,
        "u",
      ).test(initializer)
    ) {
      failures.push(`policies: missing opaque ${column} storage`);
    }
  }
  for (const field of ["key", "name", "summary", "bodyMarkdown"]) {
    if (new RegExp(`\\b${field}\\s*:`, "u").test(initializer)) {
      failures.push(`policies: legacy plaintext ${field} field returned`);
    }
    if (
      new RegExp(`schema\\.policies\\.${field}\\b`, "u").test(repositoryText)
    ) {
      failures.push(`policies: repository references plaintext ${field}`);
    }
  }
  for (const marker of [
    "toPolicySummary",
    "toPolicyDetail",
    "encryptedPolicyCreateSchema",
    "encryptedPolicyUpdateSchema",
    "effectivePolicyWireListSchema",
  ]) {
    if (!repositoryText.includes(marker)) {
      failures.push(`policies: missing opaque repository marker ${marker}`);
    }
  }
  for (const obsolete of [
    "/api/policies/from-template/",
    "/reset-template",
    "buildAgentPolicyContext",
  ]) {
    if (applicationText.includes(obsolete)) {
      failures.push(`application: obsolete plaintext policy path ${obsolete}`);
    }
  }
  for (const marker of [
    'app.post("/api/policies/bootstrap"',
    "encryptedPolicyBootstrapSchema",
    "policyCliWireListResultSchema",
    "policyCliWireReadResultSchema",
  ]) {
    if (!applicationText.includes(marker)) {
      failures.push(`application: missing opaque policy marker ${marker}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Policy repository boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: ["policies"],
    guards: [
      "policies:opaque-summary-and-body-only",
      "policies:blind-key-uniqueness",
      "policy-routes:encrypted-ingress-and-wire-egress",
      "policy-cli:opaque-server-selection",
      "policy-agent-context:worker-only",
    ],
  };
}

async function providerSecretRepositoryBoundaryAudit() {
  const schemaPath = resolve(serverSourcePath, "db/schema.ts");
  const repositoryPath = resolve(serverSourcePath, "db/repository.ts");
  const workerPath = resolve(
    repositoryRoot,
    "tests/reference-node-worker/src/index.ts",
  );
  const clientSecretsPath = resolve(
    repositoryRoot,
    "cantrip_app/src/lib/protected-secrets.ts",
  );
  const [
    schemaText,
    repositoryText,
    applicationText,
    workerText,
    clientSecretsText,
  ] = await Promise.all([
    readFile(schemaPath, "utf8"),
    readFile(repositoryPath, "utf8"),
    readApplicationSourceText(),
    readFile(workerPath, "utf8"),
    readFile(clientSecretsPath, "utf8"),
  ]);
  const failures = [];
  const providerTable = tableInitializer(schemaText, "modelProviders");
  const accountTable = tableInitializer(schemaText, "modelProviderAccounts");
  const mcpTable = tableInitializer(schemaText, "mcpServers");
  for (const [initializer, marker, description] of [
    [providerTable, "protectedApiKey", "model provider API-key envelope"],
    [accountTable, "protectedCredential", "provider credential envelope"],
    [accountTable, "protectedLabel", "provider account label envelope"],
    [
      accountTable,
      "credentialSubjectBlindIndex",
      "provider credential blind identity",
    ],
    [mcpTable, "protectedConfiguration", "MCP configuration envelope"],
    [mcpTable, "nameBlindIndex", "MCP name blind index"],
  ]) {
    if (!initializer.includes(marker)) {
      failures.push(`schema: missing ${description}`);
    }
  }
  for (const [initializer, fields, table] of [
    [providerTable, ["apiKey", "apiKeyEnvelope"], "modelProviders"],
    [
      accountTable,
      [
        "label",
        "email",
        "credentialEnvelope",
        "credentialSubject",
        "credentialLastRefreshError",
      ],
      "modelProviderAccounts",
    ],
    [
      mcpTable,
      [
        "name",
        "transport",
        "command",
        "args",
        "url",
        "environment",
        "environmentEnvelope",
        "headers",
        "headersEnvelope",
        "environmentHeaders",
        "bearerTokenEnvironmentVariable",
      ],
      "mcpServers",
    ],
  ]) {
    for (const field of fields) {
      if (new RegExp(`\\b${field}\\s*:`, "u").test(initializer)) {
        failures.push(`${table}: legacy plaintext ${field} storage returned`);
      }
    }
  }
  for (const reference of [
    "schema.modelProviders.apiKey",
    "schema.modelProviders.apiKeyEnvelope",
    "schema.modelProviderAccounts.credentialEnvelope",
    "schema.modelProviderAccounts.credentialSubject",
    "schema.modelProviderAccounts.label",
    "schema.modelProviderAccounts.email",
    "schema.modelProviderAccounts.credentialLastRefreshError",
    "schema.mcpServers.environmentEnvelope",
    "schema.mcpServers.headersEnvelope",
  ]) {
    if (
      new RegExp(`${reference.replaceAll(".", "\\.")}\\b`, "u").test(
        repositoryText,
      )
    ) {
      failures.push(`repository: legacy reference ${reference}`);
    }
  }
  for (const obsolete of [
    "/access-lease",
    "modelProviderCreateSchema.safeParse(request.body)",
    "mcpServerConfigurationSchema.safeParse(request.body)",
  ]) {
    if (applicationText.includes(obsolete)) {
      failures.push(`application: obsolete plaintext path ${obsolete}`);
    }
  }
  for (const marker of [
    "encryptedModelProviderCreateSchema",
    "encryptedModelProviderUpdateSchema",
    "encryptedModelProviderAccountCreateSchema",
    "encryptedModelProviderAccountUpdateSchema",
    "modelProviderAccountWireSummarySchema",
    "encryptedMcpServerCreateSchema",
    "encryptedMcpServerUpdateSchema",
    "providerCredentialWireRecordSchema",
  ]) {
    if (!applicationText.includes(marker)) {
      failures.push(`application: missing opaque contract ${marker}`);
    }
  }
  for (const marker of [
    "protectProviderAccountLabel",
    "openModelProviderAccountWireSummary",
    'component: "provider-credential"',
    'field: "protected_label"',
  ]) {
    if (!clientSecretsText.includes(marker)) {
      failures.push(
        `client: missing provider-account label boundary ${marker}`,
      );
    }
  }
  for (const marker of [
    "openRuntimeProvider",
    "openMcpServers",
    "protectProviderCredential",
  ]) {
    if (!workerText.includes(marker)) {
      failures.push(`worker: missing trusted secret operation ${marker}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Provider/MCP secret repository boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: [
      "model_providers",
      "model_provider_accounts",
      "mcp_servers",
    ],
    guards: [
      "provider-api-keys:opaque-only",
      "provider-oauth-credentials:opaque-worker-refresh",
      "provider-account-labels:client-encrypted",
      "mcp-configurations:opaque-and-blind-indexed",
      "legacy-provider-and-mcp-columns:absent",
    ],
  };
}

async function workspaceNameRepositoryBoundaryAudit() {
  const paths = {
    schema: resolve(serverSourcePath, "db/schema.ts"),
    repository: resolve(serverSourcePath, "db/repository.ts"),
    protocol: resolve(repositoryRoot, "packages/protocol/src/projects.ts"),
    client: resolve(
      repositoryRoot,
      "cantrip_app/src/lib/workspace-encryption.ts",
    ),
    migration: resolve(
      repositoryRoot,
      "cantrip_server/drizzle/0133_lame_rocket_racer.sql",
    ),
  };
  const texts = {
    ...Object.fromEntries(
      await Promise.all(
        Object.entries(paths).map(async ([name, path]) => [
          name,
          await readFile(path, "utf8"),
        ]),
      ),
    ),
    application: await readApplicationSourceText(),
  };
  const failures = [];
  const table = tableInitializer(texts.schema, "projectWorkspaces");
  for (const marker of [
    "nameEnvelope",
    "nameBlindIndex",
    "nameFormatVersion",
    "nameKeyRevision",
    "workspace:default:",
  ]) {
    if (!table.includes(marker)) {
      failures.push(`projectWorkspaces: missing opaque marker ${marker}`);
    }
  }
  if (/\bname\s*:\s*text\(/u.test(table)) {
    failures.push("projectWorkspaces: plaintext name column returned");
  }
  for (const marker of [
    "legacyProjectWorkspaceNameSchema",
    'state: z.literal("legacy")',
    "legacyCount",
  ]) {
    if (texts.protocol.includes(marker)) {
      failures.push(`protocol: legacy workspace contract returned (${marker})`);
    }
  }
  for (const marker of [
    "systemDefaultProjectWorkspaceNameSchema",
    "encryptedProjectWorkspaceNameSchema",
  ]) {
    if (!texts.protocol.includes(marker)) {
      failures.push(`protocol: missing workspace wire contract ${marker}`);
    }
  }
  for (const marker of [
    "schema.projectWorkspaces.name",
    "createProjectWorkspace(",
    "updateProjectWorkspace(",
    "listProjectWorkspaces(",
  ]) {
    if (texts.repository.includes(marker)) {
      failures.push(
        `repository: plaintext workspace path returned (${marker})`,
      );
    }
  }
  for (const marker of [
    "encryptedProjectWorkspaceCreateSchema",
    "encryptedProjectWorkspaceUpdateSchema",
    "projectWorkspaceWireSummarySchema",
  ]) {
    if (!texts.application.includes(marker)) {
      failures.push(
        `application: missing encrypted workspace marker ${marker}`,
      );
    }
  }
  for (const marker of ["sealSystemDefault", "encryptName", "decryptPayload"]) {
    if (!texts.client.includes(marker)) {
      failures.push(`client: missing workspace endpoint operation ${marker}`);
    }
  }
  for (const marker of [
    'DELETE FROM "project_workspaces" WHERE "name" IS NOT NULL',
    'DROP COLUMN "name"',
  ]) {
    if (!texts.migration.includes(marker)) {
      failures.push(`migration: missing workspace plaintext cutover ${marker}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Workspace-name E2EE boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: ["project_workspaces"],
    guards: [
      "workspace-names:encrypted-and-blind-indexed",
      "system-default:semantic-sentinel-only",
      "legacy-workspace-plaintext:absent",
      "workspace-routes:encrypted-ingress-and-wire-egress",
    ],
  };
}

async function tunnelConfigurationBoundaryAudit() {
  const paths = {
    schema: resolve(serverSourcePath, "db/schema.ts"),
    repository: resolve(serverSourcePath, "db/repository/tunnels.ts"),
    protocol: resolve(repositoryRoot, "packages/protocol/src/tunnels.ts"),
    browserProtocol: resolve(
      repositoryRoot,
      "packages/protocol/src/browser-surfaces.ts",
    ),
    tunnelProtocol: tunnelDataPlaneProtocolPath,
    client: resolve(
      repositoryRoot,
      "cantrip_app/src/lib/tunnel-content-encryption.ts",
    ),
    worker: resolve(
      repositoryRoot,
      "tests/reference-node-worker/src/tunnel-content-encryption.ts",
    ),
    router: resolve(
      repositoryRoot,
      "tests/reference-node-worker/src/tunnel-destination-router.ts",
    ),
    workerDataProtection: resolve(
      repositoryRoot,
      "tests/reference-node-worker/src/tunnel-data-protection.ts",
    ),
    desktopDataPlane: resolve(
      repositoryRoot,
      "cantrip_app/src-tauri/src/tunnel_forward.rs",
    ),
    broker: resolve(serverSourcePath, "tunnels/broker.ts"),
    migration: resolve(
      repositoryRoot,
      "cantrip_server/drizzle/0145_closed_quasimodo.sql",
    ),
  };
  const texts = {
    ...Object.fromEntries(
      await Promise.all(
        Object.entries(paths).map(async ([name, path]) => [
          name,
          await readFile(path, "utf8"),
        ]),
      ),
    ),
    application: await readApplicationSourceText(),
  };
  const failures = [];
  const routeProtocolText = `${texts.protocol}\n${texts.browserProtocol}`;
  const tunnelTable = tableInitializer(texts.schema, "tunnels");
  const attachmentTable = tableInitializer(texts.schema, "tunnelAttachments");

  for (const marker of [
    "protectedContent",
    "protectedOperationId",
    "protectedRevision",
    "destinationWorkerId",
    "errorCode",
    "tunnels_protected_content_check",
    "tunnels_private_endpoint_content_check",
  ]) {
    if (!tunnelTable.includes(marker)) {
      failures.push(`tunnels: missing protected/minimized field ${marker}`);
    }
  }
  for (const legacy of [
    "name",
    "description",
    "sourceEndpoint",
    "destinationEndpoint",
    "lastError",
  ]) {
    if (new RegExp(`\\b${legacy}\\s*:`, "u").test(tunnelTable)) {
      failures.push(`tunnels: legacy plaintext ${legacy} returned`);
    }
  }
  for (const legacy of ["localHost", "localPort", "lastError"]) {
    if (new RegExp(`\\b${legacy}\\s*:`, "u").test(attachmentTable)) {
      failures.push(`tunnelAttachments: legacy plaintext ${legacy} returned`);
    }
  }
  for (const marker of ["errorCode", "secretHash"]) {
    if (!attachmentTable.includes(marker)) {
      failures.push(`tunnelAttachments: missing minimized field ${marker}`);
    }
  }
  for (const marker of [
    "tunnelUserWireCreateSchema",
    "tunnelUserWireUpdateSchema",
    "tunnelWireSummarySchema",
    "browserTunnelWireRequestSchema",
  ]) {
    if (
      !routeProtocolText.includes(marker) ||
      !texts.application.includes(marker)
    ) {
      failures.push(`tunnel routes: missing opaque contract ${marker}`);
    }
  }
  for (const marker of [
    'kind: z.literal("protected-tunnel")',
    "protectedTunnelContentRecordSchema",
    "tunnelDataFrameProtectionSchema",
    'algorithm: z.literal("AES-256-GCM")',
  ]) {
    if (!texts.tunnelProtocol.includes(marker)) {
      failures.push(`tunnel data plane: missing protected target ${marker}`);
    }
  }
  const frameHeaders = declarationInitializer(
    texts.tunnelProtocol,
    "tunnelDataPlaneFrameHeaderSchema",
    "[",
  );
  if (/\bmessage\s*:/u.test(frameHeaders)) {
    failures.push("tunnel control frames: free-form message returned");
  }
  for (const marker of [
    "tunnelProtectedRecord",
    "toTunnelSummary",
    "protectedRecord,",
  ]) {
    if (!texts.repository.includes(marker)) {
      failures.push(`tunnel repository: missing opaque serializer ${marker}`);
    }
  }
  for (const marker of [
    'domain: "tunnel-content"',
    "protectEndpointContent",
    "openEndpointContent",
  ]) {
    if (!texts.client.includes(marker)) {
      failures.push(`tunnel client: missing E2EE operation ${marker}`);
    }
  }
  for (const marker of [
    'domain: "tunnel-content"',
    "openWorkerEndpointContent",
  ]) {
    if (!texts.worker.includes(marker)) {
      failures.push(`tunnel worker: missing E2EE operation ${marker}`);
    }
  }
  for (const marker of [
    'target.kind === "protected-tunnel"',
    "openWorkerTunnelContentRecord",
    "openTunnelDataFrame",
    "sealTunnelDataFrame",
  ]) {
    if (!texts.router.includes(marker)) {
      failures.push(
        `tunnel router: missing protected target handling ${marker}`,
      );
    }
  }
  for (const marker of [
    'createCipheriv("aes-256-gcm"',
    'createDecipheriv("aes-256-gcm"',
    "associatedData",
  ]) {
    if (!texts.workerDataProtection.includes(marker)) {
      failures.push(
        `tunnel worker data plane: missing AEAD boundary ${marker}`,
      );
    }
  }
  for (const marker of [
    "Aes256Gcm",
    "frame_associated_data",
    "seal_data_payload",
    "open_data_payload",
  ]) {
    if (!texts.desktopDataPlane.includes(marker)) {
      failures.push(
        `tunnel desktop data plane: missing AEAD boundary ${marker}`,
      );
    }
  }
  if (
    /@cantrip\/crypto|createDecipher|Aes256Gcm|openTunnelDataFrame/u.test(
      texts.broker,
    )
  ) {
    failures.push("tunnel broker: endpoint decryption dependency returned");
  }
  for (const marker of [
    'TRUNCATE TABLE "tunnels" CASCADE',
    'DROP COLUMN "name"',
    'DROP COLUMN "description"',
    'DROP COLUMN "source_endpoint"',
    'DROP COLUMN "destination_endpoint"',
    'DROP COLUMN "local_host"',
    'DROP COLUMN "local_port"',
  ]) {
    if (!texts.migration.includes(marker)) {
      failures.push(`tunnel migration: missing plaintext cutover ${marker}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Tunnel configuration E2EE boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: ["tunnels", "tunnel_attachments"],
    guards: [
      "presentation-and-tcp-config:opaque",
      "routing-and-counters:minimized",
      "attachment-local-listener:client-only",
      "control-errors:stable-codes-only",
      "destination-worker:opens-protected-target",
      "desktop-worker-tcp-data:endpoint-aead",
      "direct-and-relayed-frames:same-ciphertext-contract",
      "server-broker:ciphertext-only",
      "legacy-tunnel-plaintext:absent",
    ],
  };
}

async function encryptionLedgerClosureAudit() {
  const document = await readFile(encryptionPlanPath, "utf8");
  const section = document
    .split("## Feasibility and rollout ledger", 2)[1]
    ?.split("### Workspace display names", 1)[0];
  if (!section) throw new Error("Encryption ledger section was not found.");
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|\s*-+/u.test(line))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .filter(([dataClass]) => dataClass !== "Data class");
  const failures = [];
  const classifications = {
    endpointProtected: 0,
    minimizedOperationalMetadata: 0,
    hashedAuthenticationMaterial: 0,
    plaintextControlPlane: 0,
  };
  for (const cells of rows) {
    if (cells.length !== 6) {
      failures.push(`ledger: malformed row with ${cells.length} cells`);
      continue;
    }
    const [dataClass, currentProtection, rolloutStatus, feasibility] = cells;
    if (
      /\b(?:incomplete|lazy|partial|pending|planned|not started)\b/iu.test(
        rolloutStatus,
      )
    ) {
      failures.push(`${dataClass}: unfinished rollout status ${rolloutStatus}`);
    }
    if (rolloutStatus === "Keep hashed") {
      classifications.hashedAuthenticationMaterial += 1;
    } else if (
      [
        "Intentionally plaintext",
        "Do not encrypt",
        "Usually keep plaintext",
        "No encryption benefit",
      ].includes(rolloutStatus)
    ) {
      classifications.plaintextControlPlane += 1;
    } else if (
      /minimization/iu.test(rolloutStatus) ||
      feasibility === "Intentional metadata"
    ) {
      classifications.minimizedOperationalMetadata += 1;
    } else {
      classifications.endpointProtected += 1;
    }
    if (
      /^Plaintext(?:\/public)?$/u.test(currentProtection) &&
      ![
        "Intentionally plaintext",
        "Do not encrypt",
        "Usually keep plaintext",
        "No encryption benefit",
      ].includes(rolloutStatus)
    ) {
      failures.push(`${dataClass}: plaintext is not explicitly classified`);
    }
  }
  if (rows.length !== 39) {
    failures.push(`ledger: expected 39 classified rows, found ${rows.length}`);
  }
  if (failures.length > 0) {
    throw new Error(`Encryption ledger is not closed:\n${failures.join("\n")}`);
  }
  const remainingSection = document
    .split("## Post-closure review and remaining-work ledger", 2)[1]
    ?.split("## Important web-client limitation", 1)[0];
  if (!remainingSection) {
    throw new Error("Post-closure remaining-work ledger was not found.");
  }
  const remainingRows = remainingSection
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|\s*-+/u.test(line))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .filter(([dataClass]) => dataClass !== "Data class");
  const malformedRemainingRows = remainingRows.filter(
    (cells) => cells.length !== 6,
  );
  if (remainingRows.length === 0 || malformedRemainingRows.length > 0) {
    throw new Error(
      "Post-closure remaining-work ledger is empty or malformed.",
    );
  }
  const plannedRows = remainingRows.filter((cells) =>
    /\b(?:planned|partial|pending|incomplete|not started)\b/iu.test(cells[3]),
  );
  return {
    status: "closed",
    rowCount: rows.length,
    classifications,
    remainingWork: {
      status: plannedRows.length > 0 ? "open" : "closed",
      rowCount: remainingRows.length,
      plannedCount: plannedRows.length,
      plannedDataClasses: plannedRows.map(([dataClass]) => dataClass),
    },
  };
}

async function durableJobStatusBoundaryAudit() {
  const paths = {
    schema: schemaPath,
    protocol: protocolPath,
    protocolProjects: resolve(
      repositoryRoot,
      "packages/protocol/src/projects.ts",
    ),
    protocolProjectProvisioning: resolve(
      repositoryRoot,
      "packages/protocol/src/project-provisioning.ts",
    ),
    protocolChatRelocation: resolve(
      repositoryRoot,
      "packages/protocol/src/chat-relocation.ts",
    ),
    protocolExternalChatImports: resolve(
      repositoryRoot,
      "packages/protocol/src/external-chat-imports.ts",
    ),
    repository: resolve(serverSourcePath, "db/repository.ts"),
    migration: resolve(
      repositoryRoot,
      "cantrip_server/drizzle/0148_slim_johnny_blaze.sql",
    ),
  };
  const texts = Object.fromEntries(
    await Promise.all(
      Object.entries(paths).map(async ([name, path]) => [
        name,
        await readFile(path, "utf8"),
      ]),
    ),
  );
  const protocolText = [
    texts.protocol,
    texts.protocolProjects,
    texts.protocolProjectProvisioning,
    texts.protocolChatRelocation,
    texts.protocolExternalChatImports,
  ].join("\n");
  const failures = [];
  const durableJobs = [
    ["projectFolderSetupJobs", "project_folder_setup_jobs", false],
    ["projectGithubConversionJobs", "project_github_conversion_jobs", false],
    ["projectReplicaJobs", "project_replica_jobs", true],
    ["chatRelocationJobs", "chat_relocation_jobs", true],
    ["chatImportJobs", "chat_import_jobs", true],
  ];
  for (const [exportName, tableName, hasProgress] of durableJobs) {
    const table = tableInitializer(texts.schema, exportName);
    for (const legacy of ["lastErrorMessage", "last_error_message"]) {
      if (table.includes(legacy)) {
        failures.push(`${tableName}: free-form durable error field returned`);
      }
    }
    for (const marker of ["lastErrorCode", "errorRetryable"]) {
      if (!table.includes(marker)) {
        failures.push(`${tableName}: missing stable error field ${marker}`);
      }
    }
    if (hasProgress && !table.includes("progress_minimized_check")) {
      failures.push(`${tableName}: minimized progress constraint is missing`);
    }
    if (
      !texts.migration.includes(
        `ALTER TABLE "${tableName}" DROP COLUMN "last_error_message"`,
      )
    ) {
      failures.push(`${tableName}: plaintext error cutover is missing`);
    }
  }

  for (const schemaName of [
    "projectReplicaJobErrorSchema",
    "projectReplicaJobProgressSchema",
    "projectFolderSetupJobErrorSchema",
    "chatRelocationProgressSchema",
    "chatImportProgressSchema",
  ]) {
    const initializer = declarationInitializer(protocolText, schemaName, "(");
    if (/\bmessage\s*:/u.test(initializer)) {
      failures.push(`${schemaName}: free-form message returned`);
    }
  }
  for (const schemaName of [
    "projectGithubConversionJobErrorSchema",
    "chatRelocationJobErrorSchema",
    "chatImportJobErrorSchema",
  ]) {
    const declaration = protocolText.slice(
      protocolText.indexOf(`export const ${schemaName}`),
      protocolText.indexOf(
        ";",
        protocolText.indexOf(`export const ${schemaName}`),
      ) + 1,
    );
    if (!/omit\(\{\s*message:\s*true,?\s*\}\)/u.test(declaration)) {
      failures.push(`${schemaName}: detailed endpoint error was not minimized`);
    }
  }
  for (const tableName of [
    "project_replica_jobs",
    "chat_relocation_jobs",
    "chat_import_jobs",
  ]) {
    if (
      !texts.migration.includes(
        `UPDATE "${tableName}" SET "progress" = "progress" - 'message'`,
      )
    ) {
      failures.push(`${tableName}: legacy progress scrub is missing`);
    }
  }
  const projectsTable = tableInitializer(texts.schema, "projects");
  if (!projectsTable.includes("projects_setup_error_minimized_check")) {
    failures.push("projects: minimized setup-error constraint is missing");
  }
  if (texts.repository.includes("failGithubProjectSetup")) {
    failures.push("repository: free-form project setup-error writer returned");
  }
  if (failures.length > 0) {
    throw new Error(
      `Durable job-status minimization regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: durableJobs.map(([, tableName]) => tableName),
    guards: [
      "job-errors:stable-code-and-retryable-only",
      "job-progress:stable-stage-percent-timestamp-only",
      "legacy-free-form-job-status:deleted",
    ],
  };
}

async function clientControlNotificationBoundaryAudit() {
  const paths = {
    contentProtocol: resolve(
      repositoryRoot,
      "packages/protocol/src/client-control-content.ts",
    ),
    endpointProtocol: endpointContentProtocolPath,
    encryptionProtocol: resolve(
      repositoryRoot,
      "packages/protocol/src/encryption.ts",
    ),
    liveProtocol: liveProtocolPath,
    worker: resolve(
      repositoryRoot,
      "tests/reference-node-worker/src/mcp/client-control-operations.ts",
    ),
    workerEncryption: resolve(
      repositoryRoot,
      "tests/reference-node-worker/src/client-control-content-encryption.ts",
    ),
    client: resolve(
      repositoryRoot,
      "cantrip_app/src/components/app/shell-navigation.ts",
    ),
    clientEncryption: resolve(
      repositoryRoot,
      "cantrip_app/src/lib/client-control-content-encryption.ts",
    ),
  };
  const texts = {
    ...Object.fromEntries(
      await Promise.all(
        Object.entries(paths).map(async ([name, path]) => [
          name,
          await readFile(path, "utf8"),
        ]),
      ),
    ),
    server: await readApplicationSourceText(),
  };
  const failures = [];
  for (const marker of [
    "clientNotificationContentSchema",
    "protectedClientNotificationSchema",
    'domain === "client-control-content"',
  ]) {
    if (!texts.contentProtocol.includes(marker)) {
      failures.push(
        `protocol: missing protected notification marker ${marker}`,
      );
    }
  }
  for (const textName of ["endpointProtocol", "encryptionProtocol"]) {
    if (!texts[textName].includes('"client-control-content"')) {
      failures.push(`${textName}: client-control component domain is missing`);
    }
  }
  const notifyStart = texts.liveProtocol.indexOf('kind: z.literal("notify")');
  const notifyEnd = texts.liveProtocol.indexOf(".strict()", notifyStart);
  const notifyContract = texts.liveProtocol.slice(notifyStart, notifyEnd);
  for (const marker of ["workerId", "operationId", "protectedContent"]) {
    if (!notifyContract.includes(marker)) {
      failures.push(`live notification: missing opaque field ${marker}`);
    }
  }
  for (const semantic of ["level", "title", "message"]) {
    if (new RegExp(`\\b${semantic}\\s*:`, "u").test(notifyContract)) {
      failures.push(`live notification: plaintext ${semantic} returned`);
    }
  }
  if (texts.server.includes("cantripMcpClientNotifyInputSchema")) {
    failures.push("server: plaintext notification input schema returned");
  }
  for (const [textName, marker] of [
    ["server", "protectedClientNotificationSchema"],
    ["worker", "protectWorkerClientNotification"],
    ["workerEncryption", 'domain: "client-control-content"'],
    ["client", "openClientNotification"],
    ["clientEncryption", 'domain: "client-control-content"'],
  ]) {
    if (!texts[textName].includes(marker)) {
      failures.push(`${textName}: protected notification path is missing`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Client-control notification E2EE boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    guards: [
      "notification-content:worker-sealed",
      "live-control:opaque-envelope-only",
      "notification-content:client-opened",
    ],
  };
}

async function sessionMetadataMinimizationBoundaryAudit() {
  const paths = {
    schema: schemaPath,
    repository: resolve(serverSourcePath, "db/repository.ts"),
    authentication: resolve(serverSourcePath, "auth/service.ts"),
    migration: resolve(
      repositoryRoot,
      "cantrip_server/drizzle/0149_nebulous_meggan.sql",
    ),
  };
  const texts = Object.fromEntries(
    await Promise.all(
      Object.entries(paths).map(async ([name, path]) => [
        name,
        await readFile(path, "utf8"),
      ]),
    ),
  );
  const failures = [];
  const sessionTable = tableInitializer(texts.schema, "userSessions");
  for (const field of [
    "ipAddressHash",
    "userAgentHash",
    "ip_address_hash",
    "user_agent_hash",
  ]) {
    if (sessionTable.includes(field)) {
      failures.push(`userSessions: retained request fingerprint ${field}`);
    }
  }
  for (const marker of [
    "requestMetadataHash",
    "ipAddressHash",
    "userAgentHash",
  ]) {
    if (`${texts.authentication}\n${texts.repository}`.includes(marker)) {
      failures.push(`session creation: retained request fingerprint ${marker}`);
    }
  }
  for (const column of ["ip_address_hash", "user_agent_hash"]) {
    if (!texts.migration.includes(`DROP COLUMN \"${column}\"`)) {
      failures.push(`session migration: missing DROP COLUMN ${column}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Session metadata minimization boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: ["user_sessions"],
    guards: [
      "request-ip-fingerprint:absent",
      "user-agent-fingerprint:absent",
      "session-and-csrf-token-hashes:retained-authentication-validators",
      "legacy-fingerprint-columns:dropped",
    ],
  };
}

async function analyticsAuditLogPrivacyBoundaryAudit() {
  const paths = {
    schema: resolve(serverSourcePath, "db/schema.ts"),
    repository: resolve(serverSourcePath, "db/repository.ts"),
    logging: resolve(repositoryRoot, "packages/logging/src/records.ts"),
    rotatingLog: resolve(
      repositoryRoot,
      "packages/logging/src/rotating-jsonl.ts",
    ),
  };
  const texts = {
    ...Object.fromEntries(
      await Promise.all(
        Object.entries(paths).map(async ([name, path]) => [
          name,
          await readFile(path, "utf8"),
        ]),
      ),
    ),
    application: await readApplicationSourceText(),
  };
  const failures = [];
  const schemaTables = {
    auditEvents: ["ipAddressHash", "userAgentHash", "metadata"],
    modelBehaviorObservations: [
      "modelName",
      "providerName",
      "providerModelName",
    ],
    modelProviderAccountWorkers: ["lastError"],
    providerCatalogSyncStates: ["error"],
    providerModelCatalogSnapshots: [
      "providerName",
      "nativeModelId",
      "canonicalModelId",
      "metadata",
    ],
    providerQuotaObservations: [
      "providerName",
      "providerAccountLabel",
      "workerName",
      "limitName",
      "planType",
      "sanitizedRawPayload",
    ],
    tokenUsageRecords: [
      "modelName",
      "providerName",
      "providerModelName",
      "sanitizedRawUsage",
    ],
  };
  for (const [table, fields] of Object.entries(schemaTables)) {
    const initializer = tableInitializer(texts.schema, table);
    for (const field of fields) {
      if (new RegExp(`\\b${field}\\s*:`, "u").test(initializer)) {
        failures.push(`${table}: sensitive diagnostic field ${field} returned`);
      }
    }
  }
  for (const marker of [
    "providerTelemetryWireAnalyticsSchema",
    "modelProviderAccountWireSummarySchema",
    "settingsBundleWireSchema",
  ]) {
    if (!texts.application.includes(marker)) {
      failures.push(`application: missing minimized wire contract ${marker}`);
    }
  }
  for (const marker of [
    "minimizeServiceLogRecordInput",
    "Human messages, arbitrary context",
  ]) {
    if (!texts.logging.includes(marker)) {
      failures.push(
        `logging: missing persistent minimization marker ${marker}`,
      );
    }
  }
  if (!texts.rotatingLog.includes("minimizeServiceLogRecordInput(record)")) {
    failures.push("logging: rotating files do not enforce minimization");
  }
  for (const reference of [
    "schema.modelProviderAccounts.label",
    "schema.providerQuotaObservations.providerAccountLabel",
    "schema.providerQuotaObservations.sanitizedRawPayload",
    "schema.tokenUsageRecords.sanitizedRawUsage",
  ]) {
    if (texts.repository.includes(reference)) {
      failures.push(`repository: sensitive persistence reference ${reference}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Analytics/audit/log privacy boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: [
      "audit_events",
      "model_behavior_observations",
      "provider_model_catalog_snapshots",
      "provider_quota_observations",
      "token_usage_records",
    ],
    guards: [
      "analytics:opaque-dimensions-and-counters-only",
      "audits:fixed-columns-without-arbitrary-metadata",
      "persistent-logs:event-coded-allowlist",
      "provider-account-diagnostics:coarse-codes-only",
    ],
  };
}

async function attachmentContentRepositoryBoundaryAudit() {
  const paths = [
    resolve(serverSourcePath, "db/schema.ts"),
    resolve(serverSourcePath, "db/repository.ts"),
    resolve(serverSourcePath, "chat-imports/executor.ts"),
    resolve(serverSourcePath, "chat-relocations/executor.ts"),
    resolve(serverSourcePath, "chats/execution-helpers.ts"),
    resolve(repositoryRoot, "packages/protocol/src/worker-command-surfaces.ts"),
    resolve(
      repositoryRoot,
      "tests/reference-node-worker/src/commands/attachment.ts",
    ),
  ];
  const [
    schemaText,
    repositoryText,
    importExecutorText,
    relocationExecutorText,
    chatExecutionHelpersText,
    protocolText,
    workerText,
  ] = await Promise.all(paths.map((path) => readFile(path, "utf8")));
  const applicationText = await readApplicationSourceText();
  const failures = [];
  const initializer = tableInitializer(schemaText, "chatAttachments");
  if (
    !/\bprotectedMetadata\s*:\s*jsonb\(["']protected_metadata["']\)/u.test(
      initializer,
    )
  ) {
    failures.push("chatAttachments: missing protected_metadata JSONB storage");
  }
  for (const field of [
    "fileName",
    "mimeType",
    "kind",
    "source",
    "previewText",
    "sha256",
    "error",
  ]) {
    if (new RegExp(`\\b${field}\\s*:`, "u").test(initializer)) {
      failures.push(
        `chatAttachments: legacy plaintext ${field} storage returned`,
      );
    }
  }
  for (const reference of [
    "fileName",
    "mimeType",
    "kind",
    "source",
    "previewText",
    "sha256",
    "error",
  ]) {
    if (
      new RegExp(`schema\\.chatAttachments\\.${reference}\\b`, "u").test(
        repositoryText,
      )
    ) {
      failures.push(`repository: legacy attachment reference ${reference}`);
    }
  }
  for (const marker of [
    "x-cantrip-file-name",
    "x-cantrip-mime-type",
    "x-cantrip-attachment-kind",
    "x-cantrip-attachment-source",
  ]) {
    if (applicationText.includes(marker)) {
      failures.push(
        `application: obsolete plaintext attachment header ${marker}`,
      );
    }
  }
  for (const marker of [
    "attachmentUploadOpaqueSchema",
    "attachmentDownloadOpaqueSchema",
    "chatAttachmentOpaqueListSchema",
    "protectedMetadata: input.data.protectedMetadata",
  ]) {
    if (!applicationText.includes(marker)) {
      failures.push(
        `application: missing opaque attachment contract ${marker}`,
      );
    }
  }
  const jobText = `${importExecutorText}\n${relocationExecutorText}`;
  for (const marker of [
    "fileName: descriptor.fileName",
    "fileName: item.attachment.fileName",
    "Buffer.from(source.data",
    "Buffer.from(chunk.data",
    "descriptor.sha256",
    "item.sha256",
  ]) {
    if (jobText.includes(marker)) {
      failures.push(`attachment jobs: plaintext relay returned (${marker})`);
    }
  }
  const contentBuilderText = chatExecutionHelpersText;
  for (const field of ["fileName", "mimeType", "previewText", "sha256"]) {
    if (
      new RegExp(`\\bitem\\.attachment\\.${field}\\b`, "u").test(
        contentBuilderText,
      )
    ) {
      failures.push(
        `server content builders: protected attachment ${field} returned`,
      );
    }
  }
  for (const marker of [
    'direction: z.enum(["upload", "relay"])',
    'direction: z.enum(["download", "relay"])',
    "protectedMetadata: attachmentProtectedMetadataSchema",
    "chunk: attachmentChunkOpaqueSchema",
  ]) {
    if (!protocolText.includes(marker)) {
      failures.push(
        `worker commands: missing opaque stream contract ${marker}`,
      );
    }
  }
  for (const marker of [
    "openWorkerAttachmentMetadata",
    "openWorkerAttachmentChunk",
    "protectWorkerAttachmentChunk",
  ]) {
    if (!workerText.includes(marker)) {
      failures.push(`worker: missing trusted attachment operation ${marker}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Attachment-content repository boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: ["chat_attachments", "queued_prompts"],
    guards: [
      "attachment-metadata:opaque-jsonb-only",
      "attachment-upload-and-download:ciphertext-only",
      "attachment-import-and-relocation:ciphertext-relay",
      "attachment-digest:trusted-endpoint-only",
      "legacy-attachment-columns-and-headers:absent",
    ],
  };
}

async function privateDisplayLabelRepositoryBoundaryAudit() {
  const schemaPath = resolve(serverSourcePath, "db/schema.ts");
  const persistencePaths = [
    resolve(serverSourcePath, "db/repository.ts"),
    resolve(serverSourcePath, "db/tab-layouts.ts"),
    resolve(serverSourcePath, "db/repository/projects.ts"),
    resolve(serverSourcePath, "db/repository/chat-mappers.ts"),
    resolve(serverSourcePath, "db/repository/code-surfaces.ts"),
    resolve(serverSourcePath, "db/repository/browsers.ts"),
    resolve(serverSourcePath, "db/repository/remote-surfaces.ts"),
    resolve(serverSourcePath, "db/repository/project-views.ts"),
  ];
  const secondaryPaths = [
    resolve(serverSourcePath, "db/chat-import-jobs.ts"),
    resolve(serverSourcePath, "db/chat-relocation-jobs.ts"),
    resolve(serverSourcePath, "db/project-automations.ts"),
  ];
  const [schemaText, ...remainingTexts] = await Promise.all(
    [schemaPath, ...persistencePaths, ...secondaryPaths].map((path) =>
      readFile(path, "utf8"),
    ),
  );
  const persistenceTexts = remainingTexts.slice(0, persistencePaths.length);
  const secondaryTexts = remainingTexts.slice(persistencePaths.length);
  const failures = [];
  for (const [table, legacyField] of privateDisplayLabelTables) {
    const initializer = tableInitializer(schemaText, table);
    if (
      !/\bprotectedLabel\s*:\s*jsonb\(["']protected_label["']\)/u.test(
        initializer,
      )
    ) {
      failures.push(`${table}: missing protected_label JSONB storage`);
    }
    if (new RegExp(`\\b${legacyField}\\s*:`, "u").test(initializer)) {
      failures.push(`${table}: legacy plaintext ${legacyField} field returned`);
    }
  }
  const persistenceText = persistenceTexts.join("\n");
  for (const [table, legacyField] of privateDisplayLabelTables) {
    if (
      new RegExp(
        `schema\\.${table}\\.${legacyField}\\b|schema\\.${table}\\[(["'])${legacyField}\\1\\]`,
        "u",
      ).test(persistenceText)
    ) {
      failures.push(`${table}: repository references plaintext ${legacyField}`);
    }
  }
  for (const marker of [
    "toProjectWireSummary",
    "toChatWireSummary",
    "toTerminalWireSummary",
    "toExplorerWireSummary",
    "toCodeTabWireSummary",
    "toBrowserWireSummary",
    "toRemoteSurfaceWireSummary",
    "toRemoteDesktopWireSummary",
    "toProjectViewWireSummary",
  ]) {
    if (!persistenceText.includes(marker)) {
      failures.push(`repository: missing opaque serializer ${marker}`);
    }
  }
  const secondaryText = secondaryTexts.join("\n");
  if (
    !secondaryText.includes("transcript.titleProtection") ||
    !secondaryText.includes("titleProtection: chat.protectedLabel")
  ) {
    failures.push(
      "secondary jobs: import or relocation stopped copying opaque title protection",
    );
  }
  if (failures.length > 0) {
    throw new Error(
      `Private-label repository boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    coveredTables: privateDisplayLabelTables.map(([table]) => table),
    guards: [
      "covered-tables:protected-label-jsonb-only",
      "repository:wire-only-label-serialization",
      "tab-layouts:opaque-member-and-group-labels",
      "chat-imports:opaque-title-copy",
      "chat-relocations:opaque-title-copy",
    ],
  };
}

function literalValuesInInitializer(sourceText, declarationName, opener) {
  const declaration = sourceText.indexOf(`export const ${declarationName}`);
  if (declaration < 0) throw new Error(`Missing ${declarationName}.`);
  const start = sourceText.indexOf(opener, declaration);
  if (start < 0) throw new Error(`Missing ${opener} for ${declarationName}.`);
  const end = matchingDelimiter(
    sourceText,
    start,
    opener,
    opener === "[" ? "]" : ")",
  );
  return [
    ...sourceText
      .slice(start, end + 1)
      .matchAll(/\bz\.literal\(["']([^"']+)["']\)/gu),
  ].map((match) => match[1]);
}

function enumValues(sourceText, declarationName) {
  const declaration = sourceText.indexOf(`export const ${declarationName}`);
  if (declaration < 0) throw new Error(`Missing ${declarationName}.`);
  const enumCall = sourceText.indexOf("z.enum(", declaration);
  const start = sourceText.indexOf("[", enumCall);
  const end = matchingDelimiter(sourceText, start, "[", "]");
  return [
    ...sourceText.slice(start, end + 1).matchAll(/["']([^"']+)["']/gu),
  ].map((match) => match[1]);
}

function reviewedDigest(values) {
  return createHash("sha256")
    .update([...new Set(values)].sort().join("\n"))
    .digest("hex");
}

function requireReviewedContractSet(kind, values) {
  const actual = reviewedDigest(values);
  const expected = REVIEWED_CONTRACT_DIGESTS[kind];
  if (actual !== expected) {
    throw new Error(
      `Server content boundary has an unreviewed ${kind} set. ` +
        `Expected ${expected}; reviewed candidate is ${actual}.`,
    );
  }
  return actual;
}

function durableTableContentInventory(schemaText) {
  const tables = [
    ...schemaText.matchAll(
      /export const ([A-Za-z][A-Za-z0-9_]*)\s*=\s*pgTable\(\s*["']([^"']+)["']/gu,
    ),
  ].map((match) => ({ exportName: match[1], tableName: match[2] }));
  const discovered = new Set(tables.map(({ exportName }) => exportName));
  const classified = new Set(Object.keys(DURABLE_TABLE_CLASSIFICATIONS));
  const missing = [...discovered].filter((name) => !classified.has(name));
  const stale = [...classified].filter((name) => !discovered.has(name));
  const invalid = Object.entries(DURABLE_TABLE_CLASSIFICATIONS)
    .filter(
      ([, classification]) => !CONTENT_CLASSIFICATIONS.has(classification),
    )
    .map(([name]) => name);
  if (missing.length > 0 || stale.length > 0 || invalid.length > 0) {
    throw new Error(
      [
        "Durable server table content classifications are incomplete.",
        ...(missing.length > 0
          ? [`Unclassified tables: ${missing.sort().join(", ")}`]
          : []),
        ...(stale.length > 0
          ? [`Stale classifications: ${stale.sort().join(", ")}`]
          : []),
        ...(invalid.length > 0
          ? [`Invalid classifications: ${invalid.sort().join(", ")}`]
          : []),
      ].join("\n"),
    );
  }
  return tables
    .map((table) => ({
      ...table,
      classification: DURABLE_TABLE_CLASSIFICATIONS[table.exportName],
    }))
    .sort((left, right) => left.tableName.localeCompare(right.tableName));
}

function applicationRouteContentClassification(route) {
  if (
    /^\/api\/model-operations\/(?:embedding|decision)(?:\/cancel)?$/u.test(
      route.path,
    )
  )
    return {
      classification: "endpoint-protected",
      rationale:
        "owner-resolved worker/model/route identity with opaque operation-bound request and response envelopes; inference content and provider credentials are opened only by the worker; cancellation carries identities only",
    };
  if (
    /^\/api\/cantrip-os\/:instanceId\/(?:package-operations|system-operations)(?:\/|$)/u.test(
      route.path,
    )
  )
    return {
      classification: "endpoint-protected",
      rationale:
        "owner-resolved immutable CantripOS operation admissions and target generations with endpoint-encrypted package/system diagnostics and receipts; guest archives and file contents remain on endpoints",
    };
  if (
    /^\/api\/cantrip-os\/:instanceId\/(?:packages|system|workspaces\/:[^/]+\/desktop)/u.test(
      route.path,
    )
  )
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "owner-resolved CantripOS guest authority, exact target generations, immutable operation admissions and bounded lifecycle observations; private remote-surface state, pixels and file contents are not carried",
    };
  if (route.path === "/api/internal/native-commands/goal-recovery-fence")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "Authenticated owner/worker/process generation fences an exact canonical Goal source and admission identity, with a second connection check after the transaction; no objective, prompt, credentials or new inference capacity.",
    };
  if (
    route.path === "/api/internal/native-commands/inference-resource-authorize"
  )
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "authenticated worker/server/owner/process identity and canonical Chat or project ID only; rechecks the same incarnation after the actual resource lookup, grants no inference capacity and carries no prompt or credentials",
    };
  if (route.path === "/api/internal/native-commands/task-goal-outcome")
    return {
      classification: "endpoint-protected",
      rationale:
        "authenticated owner/worker delivers original physical-input receipt and fence facts; round and Goal repositories validate the operation-bound protected response before persistence, with terminal failure metadata and a bounded body; the server does not decrypt Task content",
    };
  if (route.path === "/api/workers/:workerId/inference")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "authenticated owner reads worker-owned capacity, queue and operation identities; server/owner/worker/process generation fence the snapshot and private no-store prevents caching; no prompts, credentials or inference grants",
    };
  if (route.path === "/api/internal/project-alerts/goals")
    return {
      classification: "endpoint-protected",
      rationale:
        "Authenticated current worker process facts with protected Chat Goal objective, exact thread binding and bounded lifecycle metadata; never plaintext Goal text.",
    };
  if (
    route.path === "/api/projects/:projectId/alerts" ||
    route.path === "/api/projects/:projectId/alerts/:alertId/goal"
  )
    return {
      classification: "endpoint-protected",
      rationale:
        "Owner/project-scoped attention projection with protected agent details and opaque source targets; source request content remains protected at its original endpoint.",
    };
  if (route.path === "/api/project-alerts/counts")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "Nonzero active counts and project routing ids for the current owner; no titles or source content.",
    };

  if (
    [
      "/api/projects/:projectId/file-documents",
      "/api/file-documents/:documentId",
      "/api/file-documents/:documentId/operation",
    ].includes(route.path)
  ) {
    return {
      classification: "endpoint-protected",
      rationale:
        "owner/project-authorized immutable document catalog; paths use row-bound encrypted state; file requests/results use operation-bound surface-stream envelopes and exact worker-side location checks",
    };
  }
  if (route.path === "/api/projects/:projectId/cantrip-os/run-sources")
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "owner/project-scoped Linux Run bindings, workspace identity, logical target labels and availability; no Run output or secret values",
    };
  if (
    route.path ===
    "/api/projects/:projectId/cantrip-os/bindings/:bindingId/run-definitions"
  )
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "owner/project-authorized source/workspace Primary and current runtime route bounded revision-checked Git-shared Run definitions with secret references only; guest file access remains on the owning worker",
    };
  const native = nativeRouteContentClassification(route);
  if (native) return native;
  const key = `${route.method} ${route.path}`;
  if (key === "GET /api/projects/:projectId/conversations") {
    return {
      classification: "endpoint-protected",
      rationale:
        "owner/project-scoped Agent summaries with encrypted titles; cursor, usage, activity, counts and archive deadlines are operational metadata; no transcript content",
    };
  }
  if (
    key === "POST /api/chats/:chatId/usage" ||
    key === "POST /api/chats/:chatId/archive"
  ) {
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "authorized Agent identity, operation/sequence correlation and server timestamp only; archive retains protected conversation content without returning it",
    };
  }
  if (
    /^\/api\/projects\/:projectId\/workspace-layouts\/:workspaceId(?:\/(?:seed|commands|import-legacy-files))?$/u.test(
      route.path,
    )
  ) {
    return {
      classification: "endpoint-protected",
      rationale:
        "owner/project-authorized workspace placement and idempotent command receipts; resource identities, revisions and renderer generations are routing metadata; display labels remain opaque endpoint-protected envelopes; no document contents, paths or live buffers",
    };
  }
  if (key === "POST /api/internal/computer-use/authority") {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "worker-authenticated exact owner/chat/worker/lane/placement authorization; returns current policy and authority generation only, never native targets, paths, cursor labels, or pixels; actual native turn resolution remains worker-owned",
    };
  }
  if (key === "POST /api/chats/:chatId/computer-use/operation") {
    return {
      classification: "endpoint-protected",
      rationale:
        "unregistered CUA relay factory; operation-bound client-control-content protects native target details, cursor state, results, and bounded image chunks; only routing and correlation metadata is public",
    };
  }
  if (route.path.endsWith("/run-configuration-secrets")) {
    return route.method === "PUT"
      ? {
          classification: "endpoint-protected",
          rationale:
            "write-only project secret envelope protected before upload",
        }
      : {
          classification: "intentionally-public-control-plane",
          rationale: "value-free project secret availability metadata",
        };
  }
  if (route.path === "/api/run-configuration-runtimes/output") {
    return {
      classification: "endpoint-protected",
      rationale:
        "bounded volatile Run output protected for its exact operation; owned runtime or binding identities resolve the immutable captured Linux execution without client-supplied paths or transports",
    };
  }
  if (/^\/api\/run-configuration-runtimes\//u.test(route.path)) {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "revision- and generation-bound Run lifecycle metadata; optional Linux selection contains identities only, and the server resolves owned bindings or immutable runtime captures before dispatch",
    };
  }
  if (/\/run-configurations\/paths$/u.test(route.path)) {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "bounded Primary-relative path suggestions without file contents",
    };
  }
  if (/\/run-configurations\/validate$/u.test(route.path)) {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "bounded provider diagnostics and effective command derived from a Git-shared definition",
    };
  }
  if (/\/run-configurations(?:\/|$)/u.test(route.path)) {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "bounded revision-checked Git-shared definition with secret references only",
    };
  }
  if (/\/script-commands(?:\/|$)/u.test(route.path)) {
    return {
      classification: "endpoint-protected",
      rationale: "operation-bound Run or discovered-command content",
    };
  }
  if (route.path.endsWith("/customizations/target")) {
    return {
      classification: "intentionally-public-control-plane",
      rationale: "customization worker and resource routing identifiers",
    };
  }
  if (
    /\/skills(?:\/|$)/u.test(route.path) ||
    /\/customizations(?:\/|$)/u.test(route.path)
  ) {
    return {
      classification: "endpoint-protected",
      rationale: "operation-bound customization content",
    };
  }
  if (/\/tunnels(?:\/|$)/u.test(route.path)) {
    return {
      classification: "endpoint-protected",
      rationale: "opaque tunnel configuration and minimized routing metadata",
    };
  }
  if (/^\/api\/auth\//u.test(route.path)) {
    return {
      classification: "hashed-validator",
      rationale: "authentication and session validation boundary",
    };
  }
  if (
    /(?:\/analytics(?:\/|$)|\/audit-events(?:\/|$)|\/token-usage(?:\/|$)|\/telemetry(?:\/|$))/u.test(
      route.path,
    )
  ) {
    return {
      classification: "minimized-operational-metadata",
      rationale: "bounded analytics, audit, or telemetry contract",
    };
  }
  if (
    (route.method === "PATCH" &&
      route.path === "/api/queued-prompts/:promptId") ||
    /(?:\/encryption(?:\/|$)|\/code-settings(?:\/|$)|\/attachments(?:\/|$)|\/chats(?:\/|$)|\/tasks(?:\/|$)|\/policies(?:\/|$)|\/mcp-servers(?:\/|$)|\/repository-operation(?:\/|$))/u.test(
      route.path,
    ) ||
    /\b(?:encrypted|protected|opaque|Protection)\b/u.test(route.source)
  ) {
    return {
      classification: "endpoint-protected",
      rationale: "opaque or endpoint-protected route contract",
    };
  }
  return {
    classification: "intentionally-public-control-plane",
    rationale: `reviewed routing/authorization contract (${key})`,
  };
}

function workerCommandContentClassification(command) {
  if (command === "terminal.claude-code.open")
    return {
      classification: "endpoint-protected",
      rationale:
        "Owned account and operation identifiers open an ephemeral worker PTY. Its input and output use the encrypted terminal stream.",
    };
  if (["claude-code.auth.status", "claude-code.auth.remove"].includes(command))
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "Owned account and server identifiers select a worker-local profile. The worker returns only sign-in status or removal confirmation.",
    };
  if (command === "claude-code.account.inspect")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "Owned server and account identifiers select a worker-local profile. The worker returns normalized model metadata or bounded subscription quota windows and retains the profile credentials locally.",
    };
  if (command === "chat.council-provider-retire")
    return {
      classification: "endpoint-protected",
      rationale:
        "The exact paused Council runtime and worker-owned checkpoint are reverified on the assigned Worker before retiring its process.",
    };
  if (command === "council.project-request.prepare")
    return {
      classification: "endpoint-protected",
      rationale:
        "Core relays the original request identity and sealed interaction to the assigned Council worker. The worker opens its authorized account content and returns a sealed Council input.",
    };
  if (command === "council.project-result.prepare")
    return {
      classification: "endpoint-protected",
      rationale:
        "Core relays the exact target turn identity and protected native result to the assigned Council worker. The worker verifies the receipt context and seals the input before it returns to Core.",
    };
  if (command === "council.provider-continuation.prepare")
    return {
      classification: "endpoint-protected",
      rationale:
        "Core relays the original run identity and protected history records to the assigned Council worker. The worker opens the records and seals the bounded continuation before returning it.",
    };
  if (command === "council.history.search")
    return {
      classification: "endpoint-protected",
      rationale:
        "A Council agent and request ID scope encrypted search queries and results between the authorized browser and the assigned worker.",
    };
  if (["model.embedding", "model.decision"].includes(command))
    return {
      classification: "endpoint-protected",
      rationale:
        "owner/worker/model/route-bound operation uses protected request, result and provider envelopes; only the worker opens inference content and credentials",
    };
  if (command === "model.operation.cancel")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "exact owner/server/worker/operation scope revokes an existing request without inference content or a new admission",
    };
  if (command === "chat.goal.recover")
    return {
      classification: "endpoint-protected",
      rationale:
        "Owner-bound canonical Goal source, session and runtime configuration retain protected provider/MCP envelopes. The worker rechecks the source marker and actual native Goal, then uses canonical FIFO admission; no copied plaintext objective or prompt is sent through the server.",
    };
  if (command === "inference.revoke")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "owner-bound canonical Chat/project resource IDs revoke existing native admission and managed sessions for that owner; no prompt, credentials or new capacity grant",
    };
  if (command === "surface.tunnel.os-prepare")
    return {
      classification: "endpoint-protected",
      rationale:
        "captured server/project/guest authority and expiring attachment/grant identity carry an opaque tunnel record; only the owning worker opens the target and prepares the captured guest service, with WorkerLink protecting forwarded content",
    };
  if (command === "inference.task-revoke")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "authenticated owner revokes an exact canonical Task input source; worker process generation and physical settlement are acknowledged without prompt content or granting capacity",
    };
  if (command === "surface.desktop.os-prepare")
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "server-derived owner/project/source and generation-bound Linux execution capture; the worker verifies that authority and returns only the desktop generation, while native target state and pixels remain endpoint-protected",
    };
  if (command === "inference.status")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "authenticated owner requests current worker queue/capacity and operation identities without inference content, credentials or new grants; response identity and process generation are fenced before publication",
    };
  if (command === "model.endpoint.catalog") {
    return {
      classification: "endpoint-protected",
      rationale:
        "owner-scoped enrolled worker discovers models for one provider instance; provider credentials remain opaque protected envelopes until opened by that worker, and only normalized model metadata returns to the server",
    };
  }
  if (command === "inference.configure") {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "server-owned provider IDs, bounded numeric capacity and configuration revisions configure admission pools for the authenticated owner/worker; encrypted provider material and inference content remain endpoint-owned",
    };
  }
  if (command === "file-document.operation") {
    return {
      classification: "endpoint-protected",
      rationale:
        "server-derived checkout authority routes encrypted document location and file payloads; worker decrypts and confines operations to the exact document",
    };
  }
  if (command === "label.generate") {
    return {
      classification: "endpoint-protected",
      rationale:
        "existing owner-bound encrypted chat/task input; worker-only stateless inference; generated title uses row-bound private display-label ciphertext and a rename-cancelling claim",
    };
  }
  if (command === "cantrip-os.run-definition")
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "server-derived owner/source/workspace Primary and runtime-bound Linux execution descriptor; bounded Git-shared Run definitions contain secret references only, and worker-owned guest helpers perform file access",
    };
  if (command === "cantrip-os.run-runtime.output")
    return {
      classification: "endpoint-protected",
      rationale:
        "captured Linux Run identity and bounded tail request; worker protects output for the exact server/project/worktree/operation before returning it",
    };
  if (
    command === "cantrip-os.run-runtime.start" ||
    command === "cantrip-os.run-runtime.restart"
  )
    return {
      classification: "endpoint-protected",
      rationale:
        "captured owner/worker/source/target and launch generation carry protected project secret envelopes; only the owning worker decrypts secrets, captures current Linux authority and admits guest processes",
    };
  if (/^cantrip-os\.run-runtime\.(?:stop|status|reconcile)$/u.test(command))
    return {
      classification: "worker-local",
      rationale:
        "captured Linux definition/target placements and runtime generations fence bounded lifecycle metadata; process ownership, journals, secret values and output stay on the worker and guest",
    };
  const native = nativeWorkerCommandContentClassification(command);
  if (native) return native;
  if (command.startsWith("computer-use.preview.")) {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "server-derived CUA preview authority and opaque lease lifecycle IDs; no native titles, cursor content, or pixels; worker validates owner/server/chat/placement/profile generation and Stop invalidates the exact lease",
    };
  }
  if (command === "computer-use.approval.respond") {
    return {
      classification: "endpoint-protected",
      rationale:
        "CUA durable interaction response uses existing interaction-content ciphertext; public owner/chat/lane/request IDs bind routing, and only the originating worker validates and grants the exact requested permissions",
    };
  }
  if (command === "computer-use.operation") {
    return {
      classification: "endpoint-protected",
      rationale:
        "CUA operations require a server-authorized worker-owned preview lease and existing durable permission policy; native targets, cursor state, results, and image chunks use operation-and-lease-bound client-control-content ciphertext rather than public worker metadata",
    };
  }
  if (command === "project.run-configuration-runtime.output") {
    return {
      classification: "endpoint-protected",
      rationale:
        "bounded volatile Run output protected for its exact operation",
    };
  }
  if (/^project\.run-configuration-runtime\./u.test(command)) {
    return {
      classification: "worker-local",
      rationale:
        "revision- and generation-bound worker process lifecycle metadata",
    };
  }
  if (command === "project.run-configuration-definitions.paths") {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "bounded Primary-relative path suggestions without file contents",
    };
  }
  if (command === "project.run-configuration-definitions.validate") {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "bounded provider diagnostics and effective command derived from a Git-shared definition",
    };
  }
  if (/^project\.run-configuration-definitions\./u.test(command)) {
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "bounded revision-checked Git-shared definition with secret references only",
    };
  }
  if (/^project\.script-commands(?:\.inspect)?$/u.test(command)) {
    return {
      classification: "endpoint-protected",
      rationale: "operation-bound Run or discovered-command content",
    };
  }
  if (/^(?:skills\.|customization\.)/u.test(command)) {
    return {
      classification: "endpoint-protected",
      rationale: "operation-bound customization content",
    };
  }
  if (
    /^(?:attachment\.|automation\.|explorer\.|git\.|github\.|policy\.|repository\.|surface\.|task\.|terminal\.)/u.test(
      command,
    )
  ) {
    return {
      classification: "endpoint-protected",
      rationale: "operation-bound protected worker contract",
    };
  }
  if (/^(?:code\.|codegraph\.|project\.|worktree\.)/u.test(command)) {
    return {
      classification: "worker-local",
      rationale: "worker-owned operation with opaque server routing handles",
    };
  }
  return {
    classification: "intentionally-public-control-plane",
    rationale: "reviewed worker lifecycle or capability contract",
  };
}

function liveResourceContentClassification(resource) {
  if (resource === "council-notification") {
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "The invalidation carries a message ID. Clients fetch the encrypted content under account authorization.",
    };
  }
  if (resource === "worker-inference")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "owner-only worker capacity/queue snapshots contain operation identities and purpose, never inference content or grants; worker/server/owner/process generation and monotonic revision fence publication",
    };
  if (resource === "project-alert")
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "Post-commit owner-scoped invalidation with project id only; no alert reason or source content.",
    };

  if (resource === "file-document") {
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "owner-scoped project catalog invalidation only; no paths, file contents, or view placement",
    };
  }
  if (resource === "tunnel") {
    return {
      classification: "endpoint-protected",
      rationale: "invalidation-only tunnel identifier",
    };
  }
  if (resource === "run") {
    return {
      classification: "minimized-operational-metadata",
      rationale: "Run lifecycle invalidation without semantic content",
    };
  }
  if (resource === "run-configuration") {
    return {
      classification: "minimized-operational-metadata",
      rationale:
        "definition invalidation without document or environment content",
    };
  }
  if (resource === "customization") {
    return {
      classification: "endpoint-protected",
      rationale: "customization invalidation without semantic payload",
    };
  }
  if (
    /^(?:chat|task|agent-interaction|terminal|explorer|browser|code-tab|project-view|remote-desktop)/u.test(
      resource,
    )
  ) {
    return {
      classification: "endpoint-protected",
      rationale: "invalidations carry opaque IDs or protected summaries",
    };
  }
  if (/(?:job|status|token-usage|git-operation|git-conflict)/u.test(resource)) {
    return {
      classification: "minimized-operational-metadata",
      rationale: "bounded lifecycle invalidation",
    };
  }
  return {
    classification: "intentionally-public-control-plane",
    rationale: "reviewed invalidation-only resource",
  };
}

function cliCommandContentClassification(command) {
  if (command === "council.inventory") {
    return {
      classification: "endpoint-protected",
      rationale:
        "The worker opens account-owned inventory labels only for the bound Council lane.",
    };
  }
  if (/^run\./u.test(command)) {
    return {
      classification: "endpoint-protected",
      rationale: "worker-opened Run content or bounded lifecycle control",
    };
  }
  if (/^(?:browser|explorer|policy|terminal)\./u.test(command)) {
    return {
      classification: "endpoint-protected",
      rationale: "protected operation or surface stream contract",
    };
  }
  if (/^(?:target|worktree)\./u.test(command)) {
    return {
      classification: "worker-local",
      rationale: "opaque execution target and worker-local repository state",
    };
  }
  return {
    classification: "intentionally-public-control-plane",
    rationale: "reviewed CLI status contract",
  };
}

function agentOperationContentClassification(operation) {
  if (operation === "council.mcp.setup") {
    return {
      classification: "endpoint-protected",
      rationale:
        "The active Council worker seals the MCP configuration with the existing settings key. Core stores the protected configuration for the bound Worker, and the tool returns only setup metadata.",
    };
  }
  if (operation === "council.message.post") {
    return {
      classification: "endpoint-protected",
      rationale:
        "The Council worker encrypts the visible message. Core persists the notification intent and message ID with the encrypted content.",
    };
  }
  if (operation.startsWith("council.automation.")) {
    return {
      classification: "endpoint-protected",
      rationale:
        "The active Council worker opens and seals routine content. Core authorizes the owned recipient, stores ciphertext, and returns bounded metadata and mutation receipts.",
    };
  }
  if (operation === "council.project.task.start")
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "Core queues an owned Task through its existing scheduler and returns only the attributed dispatch identity and operation kind.",
    };
  if (operation === "council.peer.send")
    return {
      classification: "endpoint-protected",
      rationale:
        "The active Council worker seals the handoff and protected history. Core authorizes both agents and records durable delivery identities.",
    };
  if (operation === "council.project.interrupt")
    return {
      classification: "intentionally-public-control-plane",
      rationale:
        "The bound Council agent submits owned project and target identities to the existing interruption control. The replay receipt carries only the interruption status.",
    };
  if (
    operation === "council.project.chat.create" ||
    operation === "council.project.task.create"
  )
    return {
      classification: "endpoint-protected",
      rationale:
        "The active Council worker seals the project chat title and any Task definition. Core resolves the owned placement and reserves the original encrypted creation request.",
    };
  if (operation === "council.project.send")
    return {
      classification: "endpoint-protected",
      rationale:
        "The active Council worker seals the input and history copies. Core verifies the owned target and records only delivery and message identities for retry.",
    };
  if (operation === "council.inventory")
    return {
      classification: "endpoint-protected",
      rationale:
        "An active Council binding can list account-owned project, chat, and Task identities. Core returns encrypted labels that the assigned worker opens.",
    };
  if (
    operation === "council.history.search" ||
    operation === "council.history.read"
  ) {
    return {
      classification: "endpoint-protected",
      rationale:
        "The active Council binding selects its own retained records. Core sends protected records and cursors. Search queries and decrypted evidence stay in the worker and model endpoint.",
    };
  }
  if (operation === "council.list" || operation === "council.create") {
    return {
      classification: "endpoint-protected",
      rationale:
        "An active Council binding authorizes account-owned roster access. The worker seals names and roles before relaying them and opens protected labels for the model.",
    };
  }
  if (
    operation === "council.memory.read" ||
    operation === "council.memory.write"
  ) {
    return {
      classification: "endpoint-protected",
      rationale:
        "The active Council binding selects its own fast memory. Browser and worker endpoints open and seal row-bound content, while Core stores ciphertext and revision.",
    };
  }
  if (
    ["task.create", "task.list", "task.status", "task.wait"].includes(operation)
  )
    return {
      classification: "endpoint-protected",
      rationale:
        "Worker-sealed Task briefs and Chat titles with owner/project-scoped status metadata; Task wait polls status within the worker's expiring binding without relaying plaintext task content.",
    };
  if (operation.startsWith("alert."))
    return {
      classification: "endpoint-protected",
      rationale:
        "Current Chat-scoped agent Alert mutations with operation-bound alert-content ciphertext; cannot mutate system requests or another Chat namespace.",
    };
  if (operation.startsWith("chat."))
    return {
      classification: "endpoint-protected",
      rationale:
        "worker-opened chat content and worker-sealed agent messages; server retains routing metadata and encrypted payloads",
    };
  if (operation === "context.compact")
    return {
      classification: "worker-local",
      rationale:
        "authorized current-turn worker compaction scheduling; server receives routing and bounded context telemetry, not prompt or compacted transcript content",
    };
  if (/^run(?:-|\.)/u.test(operation)) {
    return {
      classification: "endpoint-protected",
      rationale: "worker-opened Run content or bounded lifecycle control",
    };
  }
  if (operation === "client.notify") {
    return {
      classification: "endpoint-protected",
      rationale: "worker-sealed client-control-content notification envelope",
    };
  }
  if (/^(?:browser|explorer|policy|terminal)\./u.test(operation)) {
    return {
      classification: "endpoint-protected",
      rationale: "protected operation or surface stream contract",
    };
  }
  if (/^(?:target|worktree)\./u.test(operation)) {
    return {
      classification: "worker-local",
      rationale: "opaque execution target and worker-local repository state",
    };
  }
  if (/^web\./u.test(operation)) {
    return {
      classification: "worker-local",
      rationale: "worker-local search, page content, and browser session state",
    };
  }
  return {
    classification: "intentionally-public-control-plane",
    rationale: "reviewed operation discovery or client-control contract",
  };
}

function clientControlContentClassification(command) {
  return command === "notify"
    ? {
        classification: "endpoint-protected",
        rationale: "operation-bound client-control-content ciphertext",
      }
    : {
        classification: "intentionally-public-control-plane",
        rationale: "short-lived opaque focus/materialization identifiers",
      };
}

function tunnelFrameContentClassification(kind) {
  if (kind === "data") {
    return {
      classification: "endpoint-protected",
      rationale:
        "direct and relayed TCP payloads use endpoint-authenticated tunnel ciphertext",
    };
  }
  if (kind === "connect") {
    return {
      classification: "endpoint-protected",
      rationale: "destination TCP configuration is an opaque tunnel record",
    };
  }
  if (["close", "error", "rejected"].includes(kind)) {
    return {
      classification: "minimized-operational-metadata",
      rationale: "stable lifecycle/error code without free-form content",
    };
  }
  return {
    classification: "intentionally-public-control-plane",
    rationale: "routing, lifecycle, or flow-control frame",
  };
}

function declarationInitializer(sourceText, declarationName, opener) {
  const declaration = sourceText.indexOf(`export const ${declarationName}`);
  if (declaration < 0) throw new Error(`Missing ${declarationName}.`);
  const start = sourceText.indexOf(opener, declaration);
  if (start < 0) throw new Error(`Missing ${opener} for ${declarationName}.`);
  const end = matchingDelimiter(
    sourceText,
    start,
    opener,
    opener === "[" ? "]" : ")",
  );
  return sourceText.slice(start, end + 1);
}

async function surfaceStreamProtocolBoundaryAudit(streamProtocolText) {
  const [terminalProtocolText, workerCommands, workerEvents] =
    await Promise.all([
      readFile(
        resolve(repositoryRoot, "packages/protocol/src/terminals.ts"),
        "utf8",
      ),
      Promise.all([
        resolve(
          repositoryRoot,
          "packages/protocol/src/worker-command-worktrees.ts",
        ),
        resolve(
          repositoryRoot,
          "packages/protocol/src/worker-command-surfaces.ts",
        ),
      ]).then(async (paths) =>
        (await Promise.all(paths.map((path) => readFile(path, "utf8")))).join(
          "\n",
        ),
      ),
      readFile(
        resolve(repositoryRoot, "packages/protocol/src/worker-events.ts"),
        "utf8",
      ),
    ]);
  const failures = [];
  const terminalClient = declarationInitializer(
    terminalProtocolText,
    "terminalClientMessageSchema",
    "(",
  );
  const terminalServer = declarationInitializer(
    terminalProtocolText,
    "terminalServerMessageSchema",
    "(",
  );
  for (const [name, initializer, type] of [
    ["terminal client input", terminalClient, "input"],
    ["terminal server output", terminalServer, "output"],
  ]) {
    if (
      !initializer.includes("protectedData: surfaceStreamOpaqueSchema") ||
      new RegExp(
        `type:\\s*z\\.literal\\(["']${type}["']\\)[\\s\\S]{0,300}\\bdata\\s*:`,
        "u",
      ).test(initializer)
    ) {
      failures.push(`${name}: plaintext or missing opaque contract`);
    }
  }
  for (const [command, expression] of [
    [
      "explorer.operation",
      /type:\s*z\.literal\(["']explorer\.operation["']\)[\s\S]{0,500}surfaceStreamWireRequestSchema\.shape/u,
    ],
    [
      "file-document.operation",
      /type:\s*z\.literal\(["']file-document\.operation["']\)[\s\S]{0,500}stateProtection:\s*fileDocumentPrivateStateOpaqueSchema[\s\S]{0,100}surfaceStreamWireRequestSchema\.shape/u,
    ],
    [
      "terminal.input",
      /type:\s*z\.literal\(["']terminal\.input["']\)[\s\S]{0,500}protectedData:\s*surfaceStreamOpaqueSchema/u,
    ],
    [
      "terminal.snapshot",
      /type:\s*z\.literal\(["']terminal\.snapshot["']\)[\s\S]{0,500}surfaceStreamWireRequestSchema\.shape/u,
    ],
  ]) {
    if (!expression.test(workerCommands)) {
      failures.push(`worker command ${command}: opaque contract regressed`);
    }
  }
  if (
    !/type:\s*z\.literal\(["']terminal\.output["']\)[\s\S]{0,300}protectedData:\s*surfaceStreamOpaqueSchema/u.test(
      workerEvents,
    )
  ) {
    failures.push("worker terminal.output event: opaque contract regressed");
  }
  for (const legacyCommand of [
    "explorer.directory.list",
    "explorer.directory.commits",
    "explorer.file.read",
    "explorer.file.write",
    "explorer.media.read",
  ]) {
    if (workerCommands.includes(`z.literal("${legacyCommand}")`)) {
      failures.push(
        `legacy plaintext worker command remains: ${legacyCommand}`,
      );
    }
  }
  for (const marker of [
    "surfaceStreamWireRequestSchema",
    "protectedRequest: surfaceStreamOpaqueSchema",
    "surfaceStreamWireResponseSchema",
    "protectedResponse: surfaceStreamOpaqueSchema",
    "surfaceStreamContextSchema",
  ]) {
    if (!streamProtocolText.includes(marker)) {
      failures.push(`surface stream protocol is missing ${marker}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Surface-stream protocol boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    guards: [
      "terminal-client-input:opaque",
      "terminal-worker-output:opaque",
      "explorer-operations:single-opaque-command",
      "surface-stream:operation-direction-sequence-bound",
      "legacy-explorer-commands:absent",
    ],
    workerCommandContracts: [
      "explorer.operation",
      "terminal.input",
      "terminal.snapshot",
      "terminal.output",
    ],
  };
}

function remoteSurfaceStreamProtocolBoundaryAudit(
  streamProtocolText,
  transportText,
  managerText,
  relayText,
) {
  const failures = [];
  for (const marker of [
    "remoteSurfaceStreamContextSchema",
    "surfaceKind: remoteSurfaceStreamKindSchema",
    "attachmentId:",
    "direction: remoteSurfaceStreamDirectionSchema",
    "channel: remoteSurfaceStreamChannelSchema",
    "sequence:",
    "encodeRemoteSurfaceProtectedPayload",
    "decodeRemoteSurfaceProtectedPayload",
  ]) {
    if (!streamProtocolText.includes(marker)) {
      failures.push(`Remote Surface stream protocol is missing ${marker}`);
    }
  }
  for (const marker of [
    "protectRemoteSurfaceStreamPayload",
    "openRemoteSurfaceStreamPayload",
    'direction: "client-to-worker"',
    'direction: "worker-to-client"',
    "#outboundSequences = new Map<RemoteSurfaceChannel, number>()",
    "#lastInboundSequences = new Map<RemoteSurfaceChannel, number>()",
  ]) {
    if (!transportText.includes(marker)) {
      failures.push(`client Remote Surface transport is missing ${marker}`);
    }
  }
  for (const marker of [
    "protectWorkerRemoteSurfaceStreamPayload",
    "openWorkerRemoteSurfaceStreamPayload",
    'direction: "client-to-worker"',
    'direction: "worker-to-client"',
    "lastInboundSequences: Map<RemoteSurfaceChannel, number>",
    "this.streamKey(surfaceId, attachmentId, channel)",
  ]) {
    if (!managerText.includes(marker)) {
      failures.push(`worker Remote Surface manager is missing ${marker}`);
    }
  }
  for (const marker of [
    "lastClientSequences = new Map",
    "lastWorkerSequences = new Map",
    "decodeRemoteSurfaceFrame",
  ]) {
    if (!relayText.includes(marker)) {
      failures.push(`server Remote Surface relay is missing ${marker}`);
    }
  }
  if (
    /\b(?:TextDecoder|JSON\.parse\s*\(\s*(?:frame\.)?payload|remoteBrowserClientMessageSchema|remoteBrowserServerMessageSchema|remoteDesktopClientMessageSchema|remoteDesktopServerMessageSchema)\b/u.test(
      relayText,
    )
  ) {
    failures.push(
      "server Remote Surface relay inspects protected payload content",
    );
  }
  if (failures.length > 0) {
    throw new Error(
      `Remote Surface stream boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    guards: [
      "browser-and-desktop-payloads:opaque",
      "websocket-and-webrtc:protected-before-relay",
      "attachment-direction-channel-sequence-bound",
      "per-channel-replay-guards",
      "server-payload-decoding:absent",
    ],
    protectedChannels: [
      "control",
      "frame",
      "cursor",
      "clipboard",
      "webrtc-signal",
    ],
  };
}

async function surfacePrivateStateRepositoryBoundaryAudit() {
  const schemaPath = resolve(serverSourcePath, "db/schema.ts");
  const protocolPaths = [
    resolve(repositoryRoot, "packages/protocol/src/remote-surfaces.ts"),
    resolve(repositoryRoot, "packages/protocol/src/browser-surfaces.ts"),
    resolve(
      repositoryRoot,
      "packages/protocol/src/worker-command-github-project.ts",
    ),
    resolve(repositoryRoot, "packages/protocol/src/worker-command-surfaces.ts"),
  ];
  const repositoryPaths = [
    resolve(serverSourcePath, "db/repository/terminals.ts"),
    resolve(serverSourcePath, "db/repository/explorers.ts"),
    resolve(serverSourcePath, "db/repository/browsers.ts"),
    resolve(serverSourcePath, "db/repository/remote-surfaces.ts"),
  ];
  const workerManagerPath = resolve(
    repositoryRoot,
    "tests/reference-node-worker/src/remote-surface-manager.ts",
  );
  const [schemaText, protocolTexts, repositoryTexts, workerManagerText] =
    await Promise.all([
      readFile(schemaPath, "utf8"),
      Promise.all(protocolPaths.map((path) => readFile(path, "utf8"))),
      Promise.all(repositoryPaths.map((path) => readFile(path, "utf8"))),
      readFile(workerManagerPath, "utf8"),
    ]);
  const protocolText = protocolTexts.join("\n");
  const repositoryText = repositoryTexts.join("\n");
  const failures = [];
  for (const [table, legacyFields] of surfacePrivateStateTables) {
    const initializer = tableInitializer(schemaText, table);
    if (
      !/\bprotectedState\s*:\s*jsonb\(["']protected_state["']\)/u.test(
        initializer,
      )
    ) {
      failures.push(`${table}: missing protected_state JSONB storage`);
    }
    for (const field of legacyFields) {
      if (new RegExp(`\\b${field}\\s*:`, "u").test(initializer)) {
        failures.push(`${table}: legacy plaintext ${field} field returned`);
      }
    }
  }
  for (const table of ["browsers", "remoteSurfaces"]) {
    if (
      !/\bstateRevision\s*:\s*integer\(["']state_revision["']\)/u.test(
        tableInitializer(schemaText, table),
      )
    ) {
      failures.push(`${table}: missing public state revision`);
    }
  }
  const remoteSurfaceInitializer = tableInitializer(
    schemaText,
    "remoteSurfaces",
  );
  for (const guard of [
    "remote_surfaces_public_configuration_check",
    "remote_surfaces_desktop_private_state_check",
  ]) {
    if (!remoteSurfaceInitializer.includes(guard)) {
      failures.push(`remoteSurfaces: missing database guard ${guard}`);
    }
  }
  for (const marker of [
    "toTerminalWireSummary",
    "toExplorerWireSummary",
    "toBrowserWireSummary",
    "toRemoteSurfaceWireSummary",
    "toRemoteDesktopWireSummary",
  ]) {
    if (!repositoryText.includes(marker)) {
      failures.push(`repository: missing opaque serializer ${marker}`);
    }
  }
  for (const [method, marker] of [
    ["createTerminal", "protectedState: input.stateProtection"],
    ["updateTerminalService", "protectedState: input.stateProtection"],
    ["createExplorer", "protectedState: input.stateProtection"],
    ["updateExplorerViewState", "protectedState: input.stateProtection"],
    ["createBrowser", "protectedState: input.stateProtection"],
    ["updateBrowser", "protectedState: input.stateProtection"],
    ["createRemoteSurface", "protectedState: input.stateProtection"],
    ["createRemoteDesktop", "protectedState: stateProtection"],
  ]) {
    if (!methodBody(repositoryText, method).includes(marker)) {
      failures.push(`${method}: missing opaque persistence (${marker})`);
    }
  }

  const configuration = declarationInitializer(
    protocolText,
    "remoteSurfaceConfigurationSchema",
    "[",
  );
  if (/\b(?:initialUrl|url|target)\s*:/u.test(configuration)) {
    failures.push(
      "remoteSurfaceConfigurationSchema: private browser or desktop configuration returned",
    );
  }
  const browserMessages = declarationInitializer(
    protocolText,
    "remoteBrowserServerMessageSchema",
    "[",
  );
  if (/\burl\s*:/u.test(browserMessages)) {
    failures.push(
      "remoteBrowserServerMessageSchema: plaintext browser URL returned",
    );
  }
  const desktopMessages = declarationInitializer(
    protocolText,
    "remoteDesktopServerMessageSchema",
    "[",
  );
  if (
    /\b(?:inventory|requested|active|launchingApplication)\s*:/u.test(
      desktopMessages,
    )
  ) {
    failures.push(
      "remoteDesktopServerMessageSchema: plaintext target inventory returned",
    );
  }

  const workerCommandGuards = [
    [
      "project.script-commands",
      /type:\s*z\.literal\(["']project\.script-commands["']\)[\s\S]{0,500}stateProtection:\s*terminalPrivateStateOpaqueSchema/u,
    ],
    [
      "terminal.open",
      /type:\s*z\.literal\(["']terminal\.open["']\)[\s\S]{0,1500}stateProtection:\s*terminalPrivateStateOpaqueSchema/u,
    ],
    [
      "terminal.services.reconcile",
      /type:\s*z\.literal\(["']terminal\.services\.reconcile["']\)[\s\S]{0,300}services:\s*z\.array\(terminalServiceRuntimeConfigurationSchema\)/u,
    ],
    [
      "surface.attach",
      /type:\s*z\.literal\(["']surface\.attach["']\)[\s\S]{0,1500}stateProtection:\s*z[\s\S]{0,300}browserPrivateStateOpaqueSchema[\s\S]{0,300}remoteDesktopPrivateStateOpaqueSchema/u,
    ],
    [
      "surface.configure",
      /type:\s*z\.literal\(["']surface\.configure["']\)[\s\S]{0,1000}stateProtection:\s*z[\s\S]{0,300}browserPrivateStateOpaqueSchema[\s\S]{0,300}remoteDesktopPrivateStateOpaqueSchema/u,
    ],
    [
      "surface.desktop.targets",
      /type:\s*z\.literal\(["']surface\.desktop\.targets["']\)[\s\S]{0,500}operationId:[\s\S]{0,300}resourceId:[\s\S]{0,300}limit:/u,
    ],
  ];
  for (const [command, expression] of workerCommandGuards) {
    if (!expression.test(protocolText)) {
      failures.push(`worker command ${command}: opaque contract regressed`);
    }
  }
  for (const [method, genericFailure] of [
    ["attach", "Remote Surface attachment failed."],
    ["configure", "Remote Surface configuration could not be applied."],
    ["openSession", "Remote Surface could not be opened."],
  ]) {
    const body = methodBody(workerManagerText, method);
    // Detailed adapter failures may remain in the worker's local console. The
    // shared persistent/remote log minimizer removes their message and keeps
    // only stable error class/code metadata; the server-facing exception must
    // remain generic.
    if (!body.includes(genericFailure)) {
      failures.push(
        `worker RemoteSurfaceManager.${method}: private adapter failures are not generic`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Surface private-state repository boundary regressed:\n${failures.join("\n")}`,
    );
  }
  return {
    auditedServerCopies: [
      "routes",
      "repository",
      "schema",
      "worker-commands",
      "live-events",
      "execution-targets",
      "jobs-and-snapshots",
      "notifications",
      "errors-and-logs",
      "caches-and-audit-metadata",
    ],
    coveredTables: surfacePrivateStateTables.map(([table]) => table),
    guards: [
      "covered-tables:protected-state-jsonb-only",
      "repository:wire-only-state-serialization",
      "remote-surfaces:public-configuration-only",
      "browser-live-state:opaque-url",
      "remote-desktop-live-state:opaque-inventory",
    ],
    workerCommandContracts: workerCommandGuards.map(([command]) => command),
  };
}

async function repositoryMethodInventory() {
  const methods = [];
  for (const file of repositoryFiles) {
    const sourceText = await readFile(file, "utf8");
    const methodStart = /^  async ([A-Za-z][A-Za-z0-9_]*)\s*\(/gmu;
    for (const match of sourceText.matchAll(methodStart)) {
      const start = match.index + match[0].lastIndexOf("(");
      const end = matchingDelimiter(sourceText, start, "(", ")");
      const parameters = sourceText.slice(start + 1, end);
      const bodyStart = sourceText.indexOf("{", end);
      const bodyEnd = matchingDelimiter(sourceText, bodyStart, "{", "}");
      const body = sourceText.slice(bodyStart + 1, bodyEnd);
      const ownerEvidence = /\bownerId\b/u.test(parameters)
        ? /\bownerId\b/u.test(body)
          ? "explicit-owner"
          : "owner-parameter-unused"
        : /\bworkerId\b/u.test(parameters)
          ? "worker-scoped"
          : /^(ensureLocalIdentity|getOrCreateServerId|migrateProviderSecrets|reset|expire)/u.test(
                match[1],
              )
            ? "system-lifecycle"
            : "delegated-or-missing-review";
      methods.push({
        file: normalizeSourcePath(file.slice(repositoryRoot.length + 1)),
        line: sourceText.slice(0, match.index).split("\n").length,
        method: match[1],
        ownerEvidence,
      });
    }
  }
  return methods.sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      left.line - right.line ||
      left.method.localeCompare(right.method),
  );
}

async function buildInventory() {
  const [
    applicationSources,
    schemaText,
    protocolText,
    liveProtocolText,
    tunnelDataPlaneProtocolText,
    surfaceStreamProtocolText,
    repositoryOperationProtocolText,
    remoteSurfaceStreamProtocolText,
    remoteSurfaceTransportText,
    remoteSurfaceManagerText,
    remoteSurfaceRelayText,
    clientApiText,
    workerText,
    workerRoutingText,
    repositoryMethods,
    taskDependencies,
    taskRepositoryGuards,
    projectAutomationContent,
    policyDependencies,
    policyRepository,
    providerSecretRepository,
    workspaceNameRepository,
    tunnelConfiguration,
    durableJobStatus,
    clientControlNotification,
    sessionMetadataMinimization,
    analyticsAuditLogPrivacy,
    attachmentContentRepository,
    privateDisplayLabelDependencies,
    privateDisplayLabelRepository,
    surfacePrivateStateDependencies,
    surfaceStreamDependencies,
    repositoryOperationDependencies,
    remoteSurfaceStreamDependencies,
    encryptionLedgerClosure,
  ] = await Promise.all([
    applicationSourceCorpus(),
    readFile(schemaPath, "utf8"),
    readFile(protocolPath, "utf8"),
    readFile(liveProtocolPath, "utf8"),
    readFile(tunnelDataPlaneProtocolPath, "utf8"),
    readFile(surfaceStreamProtocolPath, "utf8"),
    readFile(repositoryOperationProtocolPath, "utf8"),
    readFile(remoteSurfaceStreamProtocolPath, "utf8"),
    readFile(remoteSurfaceTransportPath, "utf8"),
    readFile(remoteSurfaceManagerPath, "utf8"),
    readFile(remoteSurfaceRelayPath, "utf8"),
    readClientApiSourceText(repositoryRoot),
    readFile(workerPath, "utf8"),
    readFile(workerRoutingPath, "utf8"),
    repositoryMethodInventory(),
    taskProductionDependencyAudit(),
    taskRepositoryBoundaryAudit(),
    projectAutomationContentBoundaryAudit(),
    policyProductionDependencyAudit(),
    policyRepositoryBoundaryAudit(),
    providerSecretRepositoryBoundaryAudit(),
    workspaceNameRepositoryBoundaryAudit(),
    tunnelConfigurationBoundaryAudit(),
    durableJobStatusBoundaryAudit(),
    clientControlNotificationBoundaryAudit(),
    sessionMetadataMinimizationBoundaryAudit(),
    analyticsAuditLogPrivacyBoundaryAudit(),
    attachmentContentRepositoryBoundaryAudit(),
    privateDisplayLabelProductionDependencyAudit(),
    privateDisplayLabelRepositoryBoundaryAudit(),
    surfacePrivateStateProductionDependencyAudit(),
    surfaceStreamProductionDependencyAudit(),
    repositoryOperationProductionDependencyAudit(),
    remoteSurfaceStreamProductionDependencyAudit(),
    encryptionLedgerClosureAudit(),
  ]);
  const sourceText = combineApplicationSources(applicationSources);
  const surfacePrivateStateRepository =
    await surfacePrivateStateRepositoryBoundaryAudit();
  const surfaceStreamProtocol = await surfaceStreamProtocolBoundaryAudit(
    surfaceStreamProtocolText,
  );
  const remoteSurfaceStreamProtocol = remoteSurfaceStreamProtocolBoundaryAudit(
    remoteSurfaceStreamProtocolText,
    remoteSurfaceTransportText,
    remoteSurfaceManagerText,
    remoteSurfaceRelayText,
  );
  const parsedRoutes = applicationSources.flatMap(({ file, sourceText }) =>
    parseRoutes(sourceText, file),
  );
  const taskRouteContracts = taskRouteBoundaryAudit(parsedRoutes);
  const privateDisplayLabelRouteContracts =
    privateDisplayLabelRouteBoundaryAudit(parsedRoutes);
  const surfacePrivateStateRouteContracts =
    surfacePrivateStateRouteBoundaryAudit(parsedRoutes);
  const surfaceStreamRouteContracts = surfaceStreamRouteBoundaryAudit(
    parsedRoutes,
    sourceText,
  );
  const repositoryOperationBoundary = repositoryOperationRouteBoundaryAudit(
    parsedRoutes,
    sourceText,
    repositoryOperationProtocolText,
    clientApiText,
    `${workerText}\n${workerRoutingText}`,
    await readFile(
      resolve(
        repositoryRoot,
        "tests/reference-node-worker/src/repository-operation-dispatch.ts",
      ),
      "utf8",
    ),
  );
  const routeKeys = parsedRoutes.map(
    ({ method, path, transport }) => `${transport} ${method} ${path}`,
  );
  const workerCommands = (await readWorkerCommandTypes()).sort();
  const liveResources = enumValues(
    liveProtocolText,
    "appLiveResourceSchema",
  ).sort();
  const [cliProtocolText, agentProtocolText] = await Promise.all([
    readFile(
      resolve(repositoryRoot, "packages/protocol/src/cantrip-cli.ts"),
      "utf8",
    ),
    readFile(
      resolve(repositoryRoot, "packages/protocol/src/cantrip-mcp.ts"),
      "utf8",
    ),
  ]);
  const cliCommands = enumValues(
    cliProtocolText,
    "cantripCliCommandNameSchema",
  ).sort();
  const agentOperations = enumValues(
    agentProtocolText,
    "cantripAgentOperationNameSchema",
  ).sort();
  const clientControlCommands = literalValuesInInitializer(
    liveProtocolText,
    "clientControlCommandSchema",
    "[",
  ).sort();
  const tunnelFrameKinds = literalValuesInInitializer(
    tunnelDataPlaneProtocolText,
    "tunnelDataPlaneFrameHeaderSchema",
    "[",
  ).sort();
  const contractSetDigests = {
    agentOperations: requireReviewedContractSet(
      "agentOperations",
      agentOperations,
    ),
    applicationRoutes: requireReviewedContractSet(
      "applicationRoutes",
      routeKeys,
    ),
    cliCommands: requireReviewedContractSet("cliCommands", cliCommands),
    clientControlCommands: requireReviewedContractSet(
      "clientControlCommands",
      clientControlCommands,
    ),
    liveResources: requireReviewedContractSet("liveResources", liveResources),
    workerCommands: requireReviewedContractSet(
      "workerCommands",
      workerCommands,
    ),
    tunnelFrameKinds: requireReviewedContractSet(
      "tunnelFrameKinds",
      tunnelFrameKinds,
    ),
  };
  const schemaSources = await readServerSchemaSourceCorpus(repositoryRoot);
  const durableTables = durableTableContentInventory(
    schemaSources.map(({ sourceText }) => sourceText).join("\n"),
  );
  const routes = parsedRoutes.map((parsedRoute) => {
    const contentBoundary = applicationRouteContentClassification(parsedRoute);
    const { source: _source, ...route } = parsedRoute;
    return { ...route, contentBoundary };
  });
  routes.sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.method.localeCompare(right.method) ||
      left.line - right.line,
  );

  const duplicateKeys = routes
    .map((route) => `${route.method} ${route.path}`)
    .filter((key, index, keys) => keys.indexOf(key) !== index);
  if (duplicateKeys.length > 0) {
    throw new Error(`Duplicate routes in audit: ${duplicateKeys.join(", ")}`);
  }

  const counts = Object.fromEntries(
    [
      "application-principal",
      "external-credential",
      "public-authentication",
      "public-bootstrap",
      "worker-control",
    ].map((boundary) => [
      boundary,
      routes.filter((route) => route.boundary === boundary).length,
    ]),
  );
  const repositoryOwnerEvidence = Object.fromEntries(
    [
      "explicit-owner",
      "owner-parameter-unused",
      "worker-scoped",
      "system-lifecycle",
      "delegated-or-missing-review",
    ].map((evidence) => [
      evidence,
      repositoryMethods.filter((method) => method.ownerEvidence === evidence)
        .length,
    ]),
  );
  const agentOperationContentBoundaries = agentOperations.map((operation) => ({
    operation,
    ...agentOperationContentClassification(operation),
  }));
  const workerCommandContentBoundaries = workerCommands.map((command) => ({
    command,
    ...workerCommandContentClassification(command),
  }));
  const liveResourceContentBoundaries = liveResources.map((resource) => ({
    resource,
    ...liveResourceContentClassification(resource),
  }));
  const clientControlContentBoundaries = clientControlCommands.map(
    (command) => ({
      command,
      ...clientControlContentClassification(command),
    }),
  );
  const cliCommandContentBoundaries = cliCommands.map((command) => ({
    command,
    ...cliCommandContentClassification(command),
  }));
  const tunnelFrameContentBoundaries = tunnelFrameKinds.map((kind) => ({
    kind,
    ...tunnelFrameContentClassification(kind),
  }));
  const externalTransports = [
    {
      boundary: "application-principal",
      contentClassification: "endpoint-protected",
      implementation:
        "tests/reference-node-server/src/project-shares/tunnel.ts",
      name: "Protected project-share tunnel control plane",
      ownerBinding:
        "authenticated owner, project, assigned worker, opaque revision-bound tunnel record, and desktop attachment",
    },
    {
      boundary: "application-principal",
      contentClassification: "endpoint-protected",
      implementation:
        "tests/reference-node-server/src/remote-surfaces/relay.ts",
      name: "Browser and Remote Desktop binary relay",
      ownerBinding: "surface execution context, attachment, and worker",
    },
    {
      boundary: "worker-control",
      contentClassification: "endpoint-protected",
      implementation: "tests/reference-node-server/src/workers/bridge.ts",
      name: "Worker command and protected binary tunnel multiplexing",
      ownerBinding:
        "owner and immutable worker ID from an independently revocable worker credential",
    },
    {
      boundary: "application-principal",
      contentClassification: "intentionally-public-control-plane",
      implementation: "tests/reference-node-server/src/live/hub.ts",
      name: "Application invalidation and replay stream",
      ownerBinding:
        "request principal, active session, owner-private cursor, and authorized subscription scope",
    },
  ];
  const trackedRolloutGaps = [
    ...durableTables.map(({ exportName, classification }) => ({
      boundary: `durable-table:${exportName}`,
      classification,
    })),
    ...routes.map(({ method, path, contentBoundary }) => ({
      boundary: `route:${method} ${path}`,
      classification: contentBoundary.classification,
    })),
    ...agentOperationContentBoundaries.map(({ operation, classification }) => ({
      boundary: `agent-operation:${operation}`,
      classification,
    })),
    ...workerCommandContentBoundaries.map(({ command, classification }) => ({
      boundary: `worker-command:${command}`,
      classification,
    })),
    ...liveResourceContentBoundaries.map(({ resource, classification }) => ({
      boundary: `live-resource:${resource}`,
      classification,
    })),
    ...clientControlContentBoundaries.map(({ command, classification }) => ({
      boundary: `client-control:${command}`,
      classification,
    })),
    ...cliCommandContentBoundaries.map(({ command, classification }) => ({
      boundary: `cli-command:${command}`,
      classification,
    })),
    ...tunnelFrameContentBoundaries.map(({ kind, classification }) => ({
      boundary: `tunnel-frame:${kind}`,
      classification,
    })),
    ...externalTransports.map(({ name, contentClassification }) => ({
      boundary: `external-transport:${name}`,
      classification: contentClassification,
    })),
  ].filter(({ classification }) => classification === "tracked-rollout-gap");
  if (
    encryptionLedgerClosure.remainingWork.status === "closed" &&
    trackedRolloutGaps.length > 0
  ) {
    throw new Error(
      `Encryption ledger claims closure with tracked rollout gaps:\n${trackedRolloutGaps
        .map(({ boundary }) => boundary)
        .join("\n")}`,
    );
  }
  const wholeProductEncryptionClosure = {
    status:
      encryptionLedgerClosure.remainingWork.status === "closed" &&
      trackedRolloutGaps.length === 0
        ? "closed"
        : "open",
    trackedRolloutGapCount: trackedRolloutGaps.length,
    trackedRolloutGaps: trackedRolloutGaps.map(({ boundary }) => boundary),
  };

  return {
    schemaVersion: 6,
    sources: {
      agentOperations: "packages/protocol/src/index.ts",
      applicationRoutes: applicationSources.map(({ file }) => file),
      clientControlCommands: "packages/protocol/src/live.ts",
      durableTables: schemaSources.map(({ file }) => file),
      liveProtocol: "packages/protocol/src/live.ts",
      remoteSurfaceStreamProtocol:
        "packages/protocol/src/remote-surface-stream.ts",
      tunnelDataPlaneProtocol: "packages/protocol/src/tunnel-data-plane.ts",
      cliCommands: "packages/protocol/src/index.ts",
      workerCommands: "packages/protocol/src/index.ts",
    },
    summary: {
      ...counts,
      http: routes.filter((route) => route.transport === "http").length,
      legacyLocalOwnerRoutes: routes.filter(
        (route) => route.ownerEvidence === "legacy-local-owner",
      ).length,
      requestPrincipalRoutes: routes.filter(
        (route) => route.ownerEvidence === "request-principal",
      ).length,
      total: routes.length,
      websocket: routes.filter((route) => route.transport === "websocket")
        .length,
      workerCredentialRoutes: routes.filter(
        (route) => route.ownerEvidence === "worker-credential",
      ).length,
      durableTables: durableTables.length,
      agentOperations: agentOperations.length,
      workerCommands: workerCommands.length,
      liveResources: liveResources.length,
      clientControlCommands: clientControlCommands.length,
      cliCommands: cliCommands.length,
      tunnelFrameKinds: tunnelFrameKinds.length,
      repositoryMethods: repositoryMethods.length,
      repositoryOwnerEvidence,
    },
    contractSetDigests,
    durableTables,
    routes,
    agentOperationContentBoundaries,
    workerCommands,
    workerCommandContentBoundaries,
    liveResources,
    liveResourceContentBoundaries,
    clientControlContentBoundaries,
    cliCommandContentBoundaries,
    tunnelFrameContentBoundaries,
    repositoryMethods,
    taskE2eeBoundary: {
      status: "enforced",
      ...taskDependencies,
      repositoryGuards: taskRepositoryGuards,
      routeContracts: taskRouteContracts,
    },
    projectAutomationContentE2eeBoundary: {
      status: "enforced",
      ...projectAutomationContent,
    },
    policyE2eeBoundary: {
      status: "enforced",
      ...policyDependencies,
      ...policyRepository,
    },
    providerSecretE2eeBoundary: {
      status: "enforced",
      ...providerSecretRepository,
    },
    workspaceNameE2eeBoundary: {
      status: "enforced",
      ...workspaceNameRepository,
    },
    tunnelConfigurationE2eeBoundary: {
      status: "configuration-and-tcp-data-enforced",
      ...tunnelConfiguration,
    },
    durableJobStatusPrivacyBoundary: {
      status: "minimized",
      ...durableJobStatus,
    },
    clientControlNotificationE2eeBoundary: {
      status: "enforced",
      ...clientControlNotification,
    },
    sessionMetadataPrivacyBoundary: {
      status: "minimized",
      ...sessionMetadataMinimization,
    },
    analyticsAuditLogPrivacyBoundary: {
      status: "minimized",
      ...analyticsAuditLogPrivacy,
    },
    attachmentContentE2eeBoundary: {
      status: "enforced",
      ...attachmentContentRepository,
    },
    privateDisplayLabelE2eeBoundary: {
      status: "enforced",
      ...privateDisplayLabelDependencies,
      ...privateDisplayLabelRepository,
      routeContracts: privateDisplayLabelRouteContracts,
    },
    surfacePrivateStateE2eeBoundary: {
      status: "enforced",
      ...surfacePrivateStateDependencies,
      ...surfacePrivateStateRepository,
      routeContracts: surfacePrivateStateRouteContracts,
    },
    surfaceStreamE2eeBoundary: {
      status: "enforced",
      ...surfaceStreamDependencies,
      ...surfaceStreamProtocol,
      routeContracts: surfaceStreamRouteContracts,
    },
    repositoryOperationE2eeBoundary: {
      status: "protected-path-enforced",
      ...repositoryOperationDependencies,
      ...repositoryOperationBoundary,
    },
    remoteSurfaceStreamE2eeBoundary: {
      status: "enforced",
      ...remoteSurfaceStreamDependencies,
      ...remoteSurfaceStreamProtocol,
    },
    encryptionLedgerClosure,
    wholeProductEncryptionClosure,
    externalTransports,
  };
}

const expected = await format(JSON.stringify(await buildInventory()), {
  parser: "json",
});
if (process.argv.includes("--write")) {
  await mkdir(dirname(inventoryPath), { recursive: true });
  await writeFile(inventoryPath, expected);
  console.log(`Wrote ${inventoryPath}`);
} else if (process.argv.includes("--check")) {
  const actual = await readFile(inventoryPath, "utf8").catch(() => "");
  if (actual !== expected) {
    console.error(
      "Server route inventory is stale. Run `pnpm audit:server-boundaries:write`.",
    );
    process.exitCode = 1;
  } else {
    console.log("Server route inventory is current.");
  }
} else {
  process.stdout.write(expected);
}
