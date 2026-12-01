import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { seedEditorRepository } from "./editor-repository-fixture.mjs";

const git = promisify(execFile);

export const startupProject = "Editor-Recovery-QA";
export const startupChats = ["Startup saved chat", "Startup second chat"];
export const startupFile = "qa.txt";
export const startupFileText = "Cantrip editor recovery baseline";
export const latestMessage = "Project startup retained message";
export const secondChatMessage = "Second saved chat startup check";

export function startupFixturePlugin() {
  return {
    name: "cantrip-qa-project-startup",
    transform(source, id) {
      if (!id.replaceAll("\\", "/").endsWith("/cantrip_app/src/main.tsx"))
        return null;
      // Expose real APIs for fixture population. Timed reads use the regular UI.
      return {
        code:
          source +
          `
import { request as startupRequest } from "@/lib/api-client";
import { readProjectResumeSnapshot } from "@/lib/project-resume-snapshot";
import { createChat as createStartupChat } from "@/lib/api/chats";
import { prepareConversationCreation } from "@/lib/api/conversations";
import { createModelProfile, createModelProvider } from "@/lib/api/models";
import { updateSettings } from "@/lib/api/settings";
import { createEncryptedChatTurn } from "@/lib/chat-message-encryption";
import { ensureChatWorkerEncryption } from "@/lib/chat-worker-encryption";
import { getWorkers as startupWorkers } from "@/lib/api/worker-wire";
import { getProjectWorktreeWireList as startupWorktrees } from "@/lib/api/projects";
import { getProtectedWorktreeStatusPage as startupWorktreeStatusPage } from "@/lib/api/repository-operations";
import { createGithubProject as createStartupProject, createManagedFolderProject, getProjectCatalogEntry } from "@/lib/project-encryption";

globalThis.__qaProjectStartup = {
  readProjectResumeSnapshot,
  createStartupChat, createStartupProject, startupWorkers, createManagedFolderProject, getProjectCatalogEntry, startupWorktrees, startupWorktreeStatusPage,
  async configureModel({ baseUrl, modelName, workerId }) {
    // Existing conversations with prepared consoles have already admitted the
    // worker for chat encryption. Seed those grants through the real client.
    const worker = (await startupWorkers()).find((entry) => entry.workerId === workerId);
    await ensureChatWorkerEncryption({ worker });
    const provider = await createModelProvider({
      name: "Disposable startup provider", kind: "openai-compatible", baseUrl, apiKey: null,
    });
    const model = await createModelProfile({
      name: "Disposable startup model",
      routes: [{ providerId: provider.id, modelName, enabled: true }],
    });
    await updateSettings({ defaultModelId: model.id, autoNameChats: false });
  },
  async consolePreparation(chatId) {
    const path = "/api/chats/" + encodeURIComponent(chatId) + "/preparation";
    return (await startupRequest(path, { signal: AbortSignal.timeout(2_000) })).preparation;
  },
  async prepareRetainedConsole(projectId, title) {
    const create = await prepareConversationCreation(projectId, title, false);
    const chat = await create();
    return this.prepareConsole(chat.id);
  },
  async prepareConsole(chatId) {
    const path = "/api/chats/" + encodeURIComponent(chatId) + "/preparation";
    await startupRequest(path, { method: "POST", body: "{}" });
    const deadline = performance.now() + 30_000;
    for (;;) {
      const { preparation } = await startupRequest(path);
      if (preparation?.phase === "ready") return preparation;
      if (["failed", "needs-model"].includes(preparation?.phase) || performance.now() >= deadline)
        throw new Error("Fixture console preparation did not finish: " + JSON.stringify(preparation));
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  },
  async protectMessage(text) {
    const messageId = crypto.randomUUID();
    const { message } = await createEncryptedChatTurn({
      text, attachments: [], idempotencyKey: messageId, messageId,
      mode: "default", modelId: "qa-fixture", promptId: crypto.randomUUID(),
      reasoningEffort: null,
    });
    return message;
  },
  async append(chatId, text) {
    const message = await this.protectMessage(text);
    await startupRequest("/api/chats/" + encodeURIComponent(chatId) + "/messages", {
      method: "POST", body: JSON.stringify(message),
    });
  },
};
`,
        map: null,
      };
    },
  };
}

export async function populateStartupRepositories(
  fixture,
  projectCount,
  changeCount,
  activeCheckout = false,
) {
  const { directory, workerId, repositorySeed } = fixture;
  const backgroundDirectory = join(directory, "startup-background");
  const background = [];
  for (let index = 1; index < projectCount; index++) {
    background.push(
      await seedEditorRepository(
        join(backgroundDirectory, String(index)),
        workerId,
        "Startup-Background-" + index,
      ),
    );
  }

  const checkout = activeCheckout
    ? repositorySeed.repository
    : (background.at(-1)?.repository ?? repositorySeed.repository);
  const changed = join(checkout, "changes");
  await mkdir(changed, { recursive: true });
  for (let index = 0; index < changeCount; index += 100) {
    await Promise.all(
      Array.from({ length: Math.min(100, changeCount - index) }, (_, offset) =>
        writeFile(
          join(changed, "item-" + (index + offset) + ".txt"),
          "Tracked startup fixture\n",
        ),
      ),
    );
  }
  if (changeCount > 0) {
    await git("git", ["-C", checkout, "add", "changes"]);
    await git("git", [
      "-C",
      checkout,
      "commit",
      "-m",
      "Seed startup status fixture",
    ]);
    for (let index = 0; index < changeCount; index += 100) {
      await Promise.all(
        Array.from(
          { length: Math.min(100, changeCount - index) },
          (_, offset) =>
            writeFile(
              join(changed, "item-" + (index + offset) + ".txt"),
              "Uncommitted startup fixture\n",
            ),
        ),
      );
    }
  }
  return background.map(({ input }) => input);
}
