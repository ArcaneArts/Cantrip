import { record as suspension } from "./native-suspension-oracle.mjs";
import { osCommands } from "./cantrip-os-dispatch-fixtures.mjs";

// Reuse the domain fixtures exercised by the focused wire/product suites.
export function currentWorkerCommandFixtures(fixtures) {
  const configuration =
    fixtures.nativeRuntimeHandoffConfigurationSchema[0].configuration;
  const runtime = Object.fromEntries(
    [
      "session",
      "cwd",
      "model",
      "provider",
      "permissionProfileId",
      "planMode",
      "subagentDefaults",
      "mcpServers",
    ].map((key) => [key, configuration[key]]),
  );
  const protectedRequest = fixtures.protectedEmbeddingRequestSchema[0];
  const route = fixtures.modelOperationRouteSchema[0];
  const claim = fixtures.nativeGoalClaimRecoverySchema[0];
  const inferenceScope = {
    ownerId: "owner",
    serverId: "server",
    workerId: "worker",
    operationId: "fa04d433-c579-46f9-bdd1-9d68baa789e6",
  };
  return [
    ...["chat/completions", "responses"].map((operation) => ({
      ...inferenceScope,
      type: "inference.api.run",
      operation,
      input:
        operation === "responses"
          ? { model: "ollama:fixture", input: "hello" }
          : {
              model: "ollama:fixture",
              messages: [{ role: "user", content: "hello" }],
            },
      route: {
        routeId: "route",
        modelId: "profile",
        modelName: "fixture",
        adapter: operation === "responses" ? "responses" : "chat-completions",
        options: {},
        provider: {
          id: "provider",
          kind: "ollama",
          baseUrl: "http://localhost:11434/v1",
          protectedApiKey: null,
        },
      },
    })),
    { ...inferenceScope, type: "inference.api.cancel" },
    ...["embedding", "decision"].map((operation) => ({
      ...protectedRequest,
      type: `model.${operation}`,
      serverId: "server",
      route: {
        ...route,
        adapter:
          operation === "embedding" ? "openai-embeddings" : "openai-decisions",
      },
    })),
    {
      type: "model.operation.cancel",
      serverId: "server",
      ...fixtures.modelOperationCancelSchema[0],
    },
    ...["resume", "stop"].map((action) => ({
      ...runtime,
      type: `chat.suspension.${action}`,
      chatId: runtime.session.chatId,
      threadId: suspension.active.threadId,
      controlId: suspension.controlId,
      checkpoint: suspension.checkpoint,
      nativeActivationGeneration: null,
      nativeRuntimeGeneration: null,
      executionProfile: "ide",
    })),
    {
      ...runtime,
      type: "chat.goal.claim-recover",
      chatId: runtime.session.chatId,
      threadId: claim.threadId,
      claim,
    },
    ...fixtures.cantripOsPackageWorkerCommandSchema,
    ...fixtures.cantripOsSystemWorkerCommandSchema,
    ...fixtures.cantripOsDesktopWorkerCommandSchema,
    ...osCommands.filter(({ type }) => type === "cantrip-os.backup.reset"),
  ];
}
