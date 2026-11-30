import { z } from "zod";
import { workerRuntimeProviderSchema } from "./worker-runtime-support.js";

const inferenceApiCommandScope = {
  serverId: z.string().min(1),
  ownerId: z.string().min(1),
  workerId: z.string().min(1),
  operationId: z.uuid(),
};

export const workerInferenceApiCommandSchemas = [
  z
    .object({
      ...inferenceApiCommandScope,
      type: z.literal("inference.api.run"),
      operation: z.enum(["chat/completions", "responses"]),
      input: z.unknown(),
      route: z
        .object({
          routeId: z.string().min(1),
          modelId: z.string().min(1),
          modelName: z.string().min(1),
          adapter: z.enum(["chat-completions", "responses"]).nullable(),
          options: z.unknown(),
          provider: workerRuntimeProviderSchema.pick({
            id: true,
            kind: true,
            baseUrl: true,
            protectedApiKey: true,
            maxConcurrentInference: true,
            inferenceConfigRevision: true,
            inferenceCatalogCreatedRevision: true,
          }),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...inferenceApiCommandScope,
      type: z.literal("inference.api.cancel"),
    })
    .strict(),
] as const;
