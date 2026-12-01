import {
  clearSensitiveBytes,
  decryptPayload,
  encryptPayload,
  parsePayloadEnvelope,
  serializePayloadEnvelope,
} from "@cantrip/crypto";
import {
  chatMessagePageInfoSchema,
  chatMessageSchema,
  chatSummarySchema,
  explorerDirectorySchema,
  projectSummarySchema,
  type EncryptionAssociatedData,
} from "@cantrip/protocol";
import { z } from "zod";
import type { WorktreeDirectoryTarget } from "@/lib/api/files";
import { clientEncryption } from "@/lib/client-encryption";
import {
  clientSessionIdentityMatches,
  getClientSessionIdentitySnapshot,
  onClientSessionIdentityChanged,
  type ClientSessionIdentitySnapshot,
} from "@/lib/client-session";

const storagePrefix = "cantrip:project-resume.v1.";
const maxPlaintextBytes = 256 * 1024;
const maxEnvelopeLength = Math.ceil(((maxPlaintextBytes + 16) * 4) / 3) + 256;
const chatMessageLimit = 32;
const directoryLimit = 200;

const directorySnapshot = z.object({
  target: z.object({
    projectId: z.string().min(1),
    worktreeId: z.string().min(1),
    workerId: z.string().min(1),
    cantripOsBindingId: z.string().optional(),
    cantripOsRuntimeGeneration: z.string().optional(),
  }),
  data: explorerDirectorySchema,
});

const snapshotSchema = z
  .object({
    project: projectSummarySchema,
    catalog: z.object({
      state: z.literal("active"),
      total: z.number().int().nonnegative(),
      nextCursor: z.string().nullable(),
      items: chatSummarySchema
        .extend({ lastUsedAt: z.string() })
        .array()
        .max(50),
    }),
    chat: z.object({
      id: z.string().min(1),
      head: z.object({
        messages: chatMessageSchema.array().max(chatMessageLimit),
        page: chatMessagePageInfoSchema,
      }),
    }),
    directory: directorySnapshot.nullable(),
  })
  .refine(
    (snapshot) =>
      snapshot.catalog.items.every(
        ({ projectId }) => projectId === snapshot.project.id,
      ) &&
      snapshot.chat.head.messages.every(
        ({ chatId }) => chatId === snapshot.chat.id,
      ) &&
      (!snapshot.directory ||
        (snapshot.directory.target.projectId === snapshot.project.id &&
          snapshot.directory.data.path === "")),
  );
export type ProjectResumeSnapshot = z.infer<typeof snapshotSchema>;

export function sameResumeDirectory(
  first: WorktreeDirectoryTarget,
  second: WorktreeDirectoryTarget,
): boolean {
  return (
    first.projectId === second.projectId &&
    first.worktreeId === second.worktreeId &&
    first.workerId === second.workerId &&
    (first.cantripOsBindingId ?? null) ===
      (second.cantripOsBindingId ?? null) &&
    (first.cantripOsRuntimeGeneration ?? null) ===
      (second.cantripOsRuntimeGeneration ?? null)
  );
}

function storageKey(identity: ClientSessionIdentitySnapshot) {
  return storagePrefix + identity.incarnationId;
}

export function clearProjectResumeSnapshot(
  identity: ClientSessionIdentitySnapshot,
) {
  try {
    globalThis.localStorage?.removeItem(storageKey(identity));
  } catch {
    // The session incarnation still prevents reopening the old envelope.
  }
}

onClientSessionIdentityChanged(({ previous }) => {
  if (previous) clearProjectResumeSnapshot(previous);
});
let observedKey: { incarnationId: string; revision: number } | undefined;
clientEncryption.subscribe(() => {
  const session = getClientSessionIdentitySnapshot();
  if (!session) return;
  const { masterKeyRevision, status } = clientEncryption.getSnapshot();
  if (
    status === "revoked" ||
    (observedKey?.incarnationId === session.incarnationId &&
      masterKeyRevision !== null &&
      observedKey.revision !== masterKeyRevision)
  ) {
    clearProjectResumeSnapshot(session);
  }
  if (masterKeyRevision !== null)
    observedKey = {
      incarnationId: session.incarnationId,
      revision: masterKeyRevision,
    };
});

function context() {
  const session = getClientSessionIdentitySnapshot();
  const encryption = clientEncryption.getSnapshot();
  if (
    !session ||
    encryption.status !== "ready" ||
    !encryption.masterKeyRevision ||
    encryption.identity?.serverId !== session.serverId ||
    encryption.identity.ownerId !== session.userId
  )
    return null;
  const associatedData: EncryptionAssociatedData = {
    ownerId: session.userId,
    // Only clients can hold the workspace display key.
    component: "workspace-display-name",
    table: "client-project-resume",
    rowId: JSON.stringify([session.serverId, session.incarnationId]),
    field: "last-project",
    formatVersion: 1,
    keyRevision: encryption.masterKeyRevision,
  };
  return {
    storageKey: storageKey(session),
    associatedData,
    current: () =>
      clientSessionIdentityMatches(session) &&
      clientEncryption.getSnapshot() === encryption,
    key: () =>
      clientEncryption.componentKey({
        component: associatedData.component,
        identity: { serverId: session.serverId, ownerId: session.userId },
        keyRevision: associatedData.keyRevision,
      }),
  };
}

export async function readProjectResumeSnapshot(
  projectId: string,
  signal?: AbortSignal,
): Promise<ProjectResumeSnapshot | null> {
  const scope = context();
  if (!scope) return null;
  let stored: string | null = null;
  try {
    stored = globalThis.localStorage?.getItem(scope.storageKey) ?? null;
    if (!stored || stored.length > maxEnvelopeLength || signal?.aborted)
      return null;
    const key = scope.key();
    let plaintext: Uint8Array | undefined;
    try {
      plaintext = await decryptPayload({
        key,
        envelope: parsePayloadEnvelope(stored),
        associatedData: scope.associatedData,
      });
      if (!scope.current() || signal?.aborted) return null;
      const decoded = snapshotSchema.parse(
        JSON.parse(new TextDecoder().decode(plaintext)),
      );
      return decoded.project.id === projectId ? decoded : null;
    } finally {
      clearSensitiveBytes(key);
      if (plaintext) clearSensitiveBytes(plaintext);
    }
  } catch {
    try {
      // Do not erase a newer snapshot written by another window.
      if (
        stored &&
        scope.current() &&
        globalThis.localStorage?.getItem(scope.storageKey) === stored
      )
        globalThis.localStorage.removeItem(scope.storageKey);
    } catch {
      // Cached data is optional.
    }
    return null;
  }
}

export async function writeProjectResumeSnapshot(
  input: ProjectResumeSnapshot,
  signal: AbortSignal,
): Promise<void> {
  const scope = context();
  if (!scope || signal.aborted) return;
  try {
    const directory = input.directory;
    const messages = input.chat.head.messages.slice(-chatMessageLimit);
    const firstSequence = messages[0]?.sequence ?? null;
    const trimmed = messages.length < input.chat.head.messages.length;
    const snapshot = snapshotSchema.parse({
      ...input,
      catalog: { ...input.catalog, items: input.catalog.items.slice(0, 50) },
      chat: {
        id: input.chat.id,
        head: {
          messages,
          page: trimmed
            ? {
                ...input.chat.head.page,
                oldestSequence: firstSequence,
                hasMore: true,
                nextBeforeSequence: firstSequence,
                startsAtUserTurn: messages[0]?.role === "user",
              }
            : input.chat.head.page,
        },
      },
      directory: directory && {
        target: directory.target,
        data: {
          ...directory.data,
          truncated:
            directory.data.truncated ||
            directory.data.entries.length > directoryLimit,
          entries: directory.data.entries.slice(0, directoryLimit),
        },
      },
    });
    const plaintext = new TextEncoder().encode(JSON.stringify(snapshot));
    let key: Uint8Array | undefined;
    try {
      if (plaintext.byteLength > maxPlaintextBytes) return;
      key = scope.key();
      const envelope = await encryptPayload({
        key,
        plaintext,
        associatedData: scope.associatedData,
      });
      if (!signal.aborted && scope.current()) {
        globalThis.localStorage?.setItem(
          scope.storageKey,
          serializePayloadEnvelope(envelope),
        );
      }
    } finally {
      if (key) clearSensitiveBytes(key);
      clearSensitiveBytes(plaintext);
    }
  } catch {
    // Storage, encryption, and serialization failures never delay startup.
  }
}
