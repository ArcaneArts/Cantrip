import { projectSummarySchema } from "@cantrip/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientEncryption } from "@/lib/client-encryption";
import {
  clearClientSession,
  getClientSessionIdentitySnapshot,
  setClientSession,
} from "@/lib/client-session";
import {
  readProjectResumeSnapshot,
  sameResumeDirectory,
  writeProjectResumeSnapshot,
  type ProjectResumeSnapshot,
} from "./project-resume-snapshot";

const storage = new Map<string, string>();
const at = "2026-12-01T00:00:00.000Z";
const project = projectSummarySchema.parse({
  id: "retained-project",
  name: "Private project title",
  position: 0,
  setupStatus: "ready",
  setupError: null,
  worktreePolicy: "agent-managed",
  source: null,
  github: null,
  createdAt: at,
  updatedAt: at,
});
const target = {
  projectId: project.id,
  worktreeId: "primary",
  workerId: "worker-a",
};
const snapshot: ProjectResumeSnapshot = {
  project,
  catalog: { state: "active", items: [], total: 0, nextCursor: null },
  chat: {
    id: "saved-chat",
    head: {
      messages: [],
      page: {
        hasMore: false,
        nextBeforeSequence: null,
        oldestSequence: null,
        newestSequence: null,
        startsAtUserTurn: false,
      },
    },
  },
  directory: {
    target,
    data: {
      path: "",
      entries: [
        {
          name: "private-name.md",
          path: "private-name.md",
          kind: "file",
          size: 1,
          modifiedAt: at,
          viewable: true,
          markdown: true,
          symbolicLink: false,
        },
      ],
      truncated: false,
    },
  },
};
const resumePrefix = "cantrip:project-resume.v1.";
const currentStorageKey = () =>
  resumePrefix + getClientSessionIdentitySnapshot()!.incarnationId;
const key = new Uint8Array(32).fill(5);

function setSession(serverId: string, ownerId: string) {
  setClientSession({
    authMode: "accounts",
    csrfToken: "c".repeat(32),
    expiresAt: at,
    serverId,
    user: {
      id: ownerId,
      kind: "account",
      displayName: "Owner",
      email: "owner@example.com",
      role: "owner",
    },
  });
  clientEncryption.setAccountMasterKey({
    accountMasterKey: key,
    identity: { serverId, ownerId },
    masterKeyRevision: 1,
  });
}

describe("encrypted project resume", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    setSession("server-a", "owner-a");
  });
  afterEach(() => {
    clearClientSession();
    storage.clear();
    vi.unstubAllGlobals();
  });

  it("keeps names encrypted and restores only the matching project", async () => {
    await writeProjectResumeSnapshot(snapshot, new AbortController().signal);
    const envelope = storage.get(currentStorageKey())!;
    expect(JSON.parse(envelope).algorithm).toBe("AES-256-GCM");
    expect(envelope).not.toContain(project.name);
    expect(envelope).not.toContain("private-name.md");
    expect(await readProjectResumeSnapshot("other-project")).toBeNull();
    expect(await readProjectResumeSnapshot(project.id)).toEqual(snapshot);
  });

  it("rejects a record copied into a different server or account incarnation", async () => {
    await writeProjectResumeSnapshot(snapshot, new AbortController().signal);
    const previous = currentStorageKey();
    const envelope = storage.get(previous)!;

    for (const [server, owner] of [
      ["server-b", "owner-a"],
      ["server-b", "owner-b"],
    ]) {
      setSession(server!, owner!);
      expect(storage.has(previous)).toBe(false);
      storage.set(currentStorageKey(), envelope);
      expect(await readProjectResumeSnapshot(project.id)).toBeNull();
      expect(storage.has(currentStorageKey())).toBe(false);
    }
  });

  it("clears records on logout and discards late encryption or decryption across key rotation", async () => {
    const signal = new AbortController().signal;
    await writeProjectResumeSnapshot(snapshot, signal);
    const address = currentStorageKey();
    const lateRead = readProjectResumeSnapshot(project.id);
    const lateWrite = writeProjectResumeSnapshot(snapshot, signal);
    clientEncryption.setAccountMasterKey({
      accountMasterKey: new Uint8Array(32).fill(6),
      identity: { serverId: "server-a", ownerId: "owner-a" },
      masterKeyRevision: 2,
    });
    expect(await lateRead).toBeNull();
    await lateWrite;
    expect(storage.has(address)).toBe(false);
    await writeProjectResumeSnapshot(snapshot, signal);
    expect(storage.has(address)).toBe(true);
    clearClientSession();
    expect(storage.has(address)).toBe(false);
  });

  it("requires the same checkout, worker, guest binding, and generation for file rows", () => {
    const guest = {
      ...target,
      cantripOsBindingId: "guest-source",
      cantripOsRuntimeGeneration: "guest-1",
    };
    expect(sameResumeDirectory(guest, { ...guest })).toBe(true);
    expect(
      sameResumeDirectory(guest, {
        ...guest,
        cantripOsRuntimeGeneration: "guest-2",
      }),
    ).toBe(false);
    expect(sameResumeDirectory(guest, target)).toBe(false);
    expect(
      sameResumeDirectory(target, { ...target, worktreeId: "other" }),
    ).toBe(false);
    expect(
      sameResumeDirectory(target, { ...target, workerId: "worker-b" }),
    ).toBe(false);
  });
});
