import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { cpus, platform, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { chromium } from "playwright-core";
import { eventually } from "../server-rust/full-worker.mjs";
import { taskModelProvider } from "../server-rust/task-model-provider.mjs";
import { nativeDesktopBridge } from "../server-rust/native-desktop-bridge.mjs";
import { benchmarkNativeStartup } from "./project-startup-native.mjs";
import { startEditorRecoveryFixture } from "./editor-recovery-fixture.mjs";
import {
  latestMessage,
  populateStartupRepositories,
  secondChatMessage,
  startupChats,
  startupFile,
  startupFixturePlugin,
  startupProject,
} from "./project-startup-fixture.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    worker: { type: "string" },
    codex: { type: "string" },
    cli: { type: "string" },
    native: { type: "boolean" },
    "skip-send": { type: "boolean" },
    "vite-dev": { type: "boolean" },
    output: { type: "string" },
    samples: { type: "string", default: "20" },
    "interval-ms": { type: "string", default: "4500" },
    "late-server-ms": { type: "string", default: "125000" },
    "late-server-unconfirmed": { type: "boolean", default: false },
    "late-server-port-conflict": { type: "boolean", default: false },
    "warm-resume-directory-failures": { type: "boolean" },
    projects: { type: "string", default: "8" },
    worktrees: { type: "string", default: "0" },
    messages: { type: "string", default: "140" },
    changes: { type: "string", default: "1100" },
    consoles: { type: "string", default: "0" },
    scenario: { type: "string", default: "running" },
  },
});
const integer = (name, minimum) => {
  const result = Number(values[name]);
  assert.ok(
    Number.isSafeInteger(result) && result >= minimum,
    "Invalid --" + name,
  );
  return result;
};
const samples = integer("samples", 1);
const intervalMs = integer("interval-ms", 0);
const projectCount = integer("projects", 2);
const additionalWorktrees = integer("worktrees", 0);
const messageCount = integer("messages", 1);
const changeCount = integer("changes", 0);
const consoleCount = integer("consoles", 0);
const { scenario } = values;
const lateServerMs =
  scenario === "late-server" ? integer("late-server-ms", 1) : null;
const lateServerUnconfirmed = values["late-server-unconfirmed"];
const lateServerPortConflict = values["late-server-port-conflict"];
assert.ok(
  !(lateServerUnconfirmed && lateServerPortConflict),
  "Choose either unconfirmed startup or a port conflict",
);
assert.ok(
  [
    "running",
    "restarted",
    "late-server",
    "restarted-delayed",
    "cold-cache",
    "slow-unrelated",
    "slow-worker",
    "slow-navigation",
    "chat-reconnect",
    "active-server-restart",
    "worktree-files",
    "large-worktree",
    "warm-resume",
    "offline",
  ].includes(scenario),
);
assert.ok(
  values.server && values.worker && values.output,
  "Pass --server, --worker, and --output",
);
assert.equal(
  Boolean(values.codex),
  Boolean(values.cli),
  "Pass both --codex and --cli to test sending",
);
assert.ok(
  !values.native || ["running", "restarted", "late-server"].includes(scenario),
  "Native scenarios are running, restarted, and late-server",
);
if (values.codex) {
  process.env.CANTRIP_CODEX_BIN = resolve(values.codex);
  process.env.CANTRIP_CLI_BIN = resolve(values.cli);
}
const root = fileURLToPath(new URL("../../", import.meta.url));

const observations = [];
const setupStartedAt = performance.now();
const model = values.codex ? await taskModelProvider() : null;
const testingReconnect = scenario === "chat-reconnect";
const testingActiveRestart = scenario === "active-server-restart";
const testingWarmResume = scenario === "warm-resume";
assert.ok(!testingWarmResume || samples === 1, "warm-resume uses --samples 1");
const oldResumeFile = "resume-old-project.txt";
const newResumeFile = "resume-new-project.txt";
const newResumeMessage = "Saved while the project window was closed";
const failResumeDirectory = values["warm-resume-directory-failures"];
assert.ok(
  !failResumeDirectory || testingWarmResume,
  "Directory failure QA requires warm-resume",
);
let resumeDirectoryAttempts = 0;
const workerLatencyMs = scenario === "slow-worker" ? 500 : 0;
const startsOffline = scenario === "offline" || testingReconnect;
const restartsServer =
  scenario === "restarted" || scenario === "restarted-delayed";
assert.ok(!testingReconnect || model, "chat-reconnect needs --codex and --cli");
assert.ok(
  !testingActiveRestart || (model && !values["skip-send"]),
  "active-server-restart needs --codex and --cli with sending enabled",
);
assert.ok(!consoleCount || model, "--consoles needs --codex and --cli");
const native = values.native
  ? await nativeDesktopBridge({ sameOrigin: true })
  : null;
const developmentFrontend =
  Boolean(values["vite-dev"]) || (!native && lateServerMs !== null);
let fixture;
try {
  fixture = await startEditorRecoveryFixture({
    repositoryProject: true,
    nativeLoopbackOrigin: Boolean(native),
    developmentFrontend,
    developmentServerLauncher: lateServerMs !== null,
    serverExecutable: values.server,
    workerExecutable: values.worker,
    serverEnvironment: {
      CANTRIP_REQUEST_TIMINGS: "1",
      ...(workerLatencyMs ? { CANTRIP_WORKER_LINK_RELAY_ONLY: "true" } : {}),
    },
    clientPlugins: [startupFixturePlugin(), ...(native ? [native.plugin] : [])],
    observeTraffic: (entry) => observations.push(entry),
  });
  native?.setClientOrigin(fixture.origin);
} catch (error) {
  await native?.close();
  await model?.close();
  throw error;
}
const started = promisify(execFile);
const { stdout: commit } = await started("git", ["rev-parse", "HEAD"]);
const records = [];
const errors = [];
let browser;
let context;
const environment = {
  commit: commit.trim(),
  node: process.version,
  platform: platform(),
  release: release(),
  cpu: cpus()[0]?.model,
  logicalCpus: cpus().length,
  memoryBytes: totalmem(),
  runtime: "headless Chromium",
  frontend: developmentFrontend ? "Vite development" : "built assets",
  scenario,
  lateServerMs,
  lateServerUnconfirmed,
  lateServerPortConflict,
  samples,
  intervalMs,
  projectCount,
  additionalWorktrees,
  workerLatencyMs,
  messageCount,
  changeCount,
  consoleCount,
  viewport: "1440x900",
  server: resolve(values.server),
  worker: resolve(values.worker),
  fixtureSetupMs: Math.round(performance.now() - setupStartedAt),
};
const output = resolve(values.output);
const button = (page, name) => page.getByRole("button", { name, exact: true });
const sidebarTab = (page, name) => page.getByRole("tab", { name, exact: true });
const composer = (page) =>
  page.locator("textarea[aria-autocomplete=list]:visible").first();
const projectButton = (page) => button(page, "Switch project");
const chatRow = (page, title) =>
  page
    .getByRole("list", { name: "Active chats", exact: true })
    .getByRole("button")
    .filter({ has: page.getByText(title, { exact: true }) });
const readyTimeout = { timeout: 30_000 };
const waitingDirectory = "primary-inflight";
const primaryOnlyFile = "primary-only.txt";
const linkedOnlyFile = "linked-only.txt";
const externalProjectName = "External startup folder QA";
const externalOnlyFile = "external-only.txt";
const percentile = (sorted, p) => sorted[Math.ceil(p * sorted.length) - 1];
const summary = () => {
  const metrics = [
    "usableMs",
    "freshMessagesMs",
    "serverRestartMs",
    "restartAndUsableMs",
    "serverReadyMs",
    "firstFileMs",
    "firstChatMs",
    "composerMs",
    "firstSendMs",
    "firstReplyMs",
    "liveRecoverySnapshotMs",
    "apiRequests",
    "apiResponseBodyBytes",
    "databaseWaitMs",
    "workerWaitMs",
    "workerCommands",
    "unrelatedWorktreeRequests",
  ];
  return Object.fromEntries(
    metrics.flatMap((metric) => {
      const measured = records
        .map((record) => record[metric])
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
      return measured.length === 0
        ? []
        : [
            [
              metric,
              {
                samples: measured.length,
                p50: percentile(measured, 0.5),
                p95: percentile(measured, 0.95),
              },
            ],
          ];
    }),
  );
};

async function save() {
  await writeFile(
    output,
    JSON.stringify(
      { environment, summary: summary(), records, errors },
      null,
      2,
    ) + "\n",
  );
}

function captureTraffic(record, start) {
  const loadEnded =
    record.usableMs !== undefined
      ? start + record.usableMs
      : record.automaticWaitEndedMs !== undefined
        ? start + record.automaticWaitEndedMs
        : performance.now();
  const traffic = observations.filter(
    ({ requestedAt }) => requestedAt >= start && requestedAt <= loadEnded,
  );
  record.apiRequests = traffic.length;
  record.unrelatedWorktreeRequests = traffic.filter(({ path }) =>
    environment.backgroundProjectIds.some((id) =>
      path.startsWith("/api/projects/" + id + "/worktrees"),
    ),
  ).length;
  record.apiResponseBodyBytes = traffic.reduce(
    (bytes, entry) => bytes + entry.bytes,
    0,
  );
  record.requests = traffic.map(({ requestedAt, ...entry }) => ({
    ...entry,
    startMs: Math.round(requestedAt - start),
    durationMs: Math.round(entry.durationMs),
  }));
  for (const [key, name, attribute] of [
    ["databaseWaitMs", "database-wait", "dur"],
    ["workerWaitMs", "worker-wait", "dur"],
    ["workerCommands", "worker-commands", "desc"],
  ]) {
    const pattern = new RegExp(name + ";" + attribute + '="?([0-9.]+)');
    const values = traffic.flatMap(({ timing }) => {
      const match = timing?.match(pattern);
      return match ? [Number(match[1])] : [];
    });
    if (values.length)
      record[key] = Math.round(values.reduce((sum, value) => sum + value, 0));
  }
}

async function configure(page) {
  if (testingWarmResume) {
    await writeFile(
      join(fixture.repositorySeed.repository, oldResumeFile),
      "Removed during warm resume QA.",
    );
  }
  await page.goto(fixture.origin);
  const saveRecovery = button(page, "Save recovery file");
  await saveRecovery.waitFor(readyTimeout);
  environment.firstNavigationMarks = await page.evaluate(() =>
    Object.fromEntries(
      performance
        .getEntriesByType("mark")
        .filter(({ name }) => name.startsWith("cantrip.boot."))
        .map(({ name, startTime }) => [name, Math.round(startTime)]),
    ),
  );
  const download = page.waitForEvent("download");
  await saveRecovery.click();
  const recovery = await download;
  const recoveryPath = join(fixture.directory, "startup-recovery.json");
  if (native) await recovery.saveAs(recoveryPath);
  await recovery.delete();
  await page
    .getByRole("checkbox", {
      name: "I saved the recovery file somewhere I can access later.",
      exact: true,
    })
    .check();
  await button(page, "Continue to Cantrip").click();
  await page.waitForFunction(
    async (workerId) => {
      const workers = await window.__qaProjectStartup
        .startupWorkers()
        .catch(() => []);
      return workers.some(
        (worker) => worker.workerId === workerId && worker.online,
      );
    },
    fixture.workerId,
    { polling: 200, ...readyTimeout },
  );
  const placementDeadline = performance.now() + 30_000;
  let project;
  for (;;) {
    try {
      project = await page.evaluate(() =>
        window.__qaRepositoryFixture.create(),
      );
      break;
    } catch (error) {
      if (
        performance.now() >= placementDeadline ||
        !String(error).includes("protected server connection is unavailable")
      )
        throw error;
      await delay(250);
    }
  }
  const backgroundInputs = await populateStartupRepositories(
    fixture,
    projectCount,
    changeCount,
    scenario === "large-worktree",
  );
  const backgroundProjects = await page.evaluate(async (inputs) => {
    const projects = [];
    for (const input of inputs) {
      projects.push(
        await window.__qaProjectStartup.createStartupProject(input),
      );
    }
    return projects.map(({ id }) => id);
  }, backgroundInputs);
  await page.waitForFunction(
    async () =>
      (await window.__qaRepositoryFixture.project())?.setupStatus === "ready",
    undefined,
    { polling: 350, ...readyTimeout },
  );

  const mode = page
    .getByRole("button", { name: /switch cantrip mode/i })
    .first();
  if (!(await mode.getAttribute("aria-label"))?.startsWith("IDE.")) {
    await mode.click();
    await page
      .getByRole("menuitem", { name: "Cantrip IDE", exact: true })
      .click();
  }
  await projectButton(page).waitFor(readyTimeout);
  if (!(await projectButton(page).innerText()).includes(startupProject)) {
    await projectButton(page).click();
    await page
      .locator('[data-slot="project-switcher-project"]')
      .filter({ hasText: startupProject })
      .click();
  }
  await page
    .getByText(startupFile, { exact: true })
    .first()
    .waitFor(readyTimeout);
  if (model)
    await page.evaluate(
      (config) => window.__qaProjectStartup.configureModel(config),
      {
        baseUrl: model.baseUrl,
        modelName: model.model,
        workerId: fixture.workerId,
      },
    );
  if (additionalWorktrees) {
    const seededWorktrees = await page.evaluate(async (count) => {
      const primary = (await window.__qaRepositoryFixture.worktrees()).find(
        ({ isPrimary }) => isPrimary,
      );
      const worktrees = [];
      for (let index = 1; index <= count; index++) {
        worktrees.push(
          await window.__qaRepositoryFixture.createWorktree({
            name: "Startup linked " + index,
            sourceWorktreeId: primary.id,
            mode: {
              type: "newBranch",
              branch: "startup-linked-" + index,
              startPoint: null,
            },
          }),
        );
      }
      return worktrees;
    }, additionalWorktrees);
    assert.equal(
      new Set(seededWorktrees.map(({ id }) => id)).size,
      additionalWorktrees,
    );
    assert.ok(
      seededWorktrees.every(({ path }) =>
        path.startsWith(fixture.directory + "/"),
      ),
    );
  }
  let primaryWorktreeId;
  let linkedWorktreeId;
  let externalProjectId;
  if (scenario === "large-worktree") {
    primaryWorktreeId = await page.evaluate(
      async (projectId) =>
        (await window.__qaProjectStartup.startupWorktrees(projectId)).find(
          ({ isPrimary }) => isPrimary,
        ).id,
      project.id,
    );
  }
  if (scenario === "worktree-files") {
    const { primary, linked } = await page.evaluate(async () => {
      const primary = (await window.__qaRepositoryFixture.worktrees()).find(
        ({ isPrimary }) => isPrimary,
      );
      const linked = await window.__qaRepositoryFixture.createWorktree({
        name: "Files QA linked",
        sourceWorktreeId: primary.id,
        mode: {
          type: "newBranch",
          branch: "files-qa-linked",
          startPoint: null,
        },
      });
      return { primary, linked };
    });
    assert.ok(linked.path.startsWith(fixture.directory + "/"));
    primaryWorktreeId = primary.id;
    linkedWorktreeId = linked.id;
    const folder = join(fixture.repositorySeed.repository, waitingDirectory);
    const external = join(fixture.directory, "attached-folder");
    await mkdir(folder);
    await mkdir(external);
    await Promise.all([
      writeFile(
        join(folder, primaryOnlyFile),
        "Only the Primary checkout has this file.\n",
      ),
      writeFile(
        join(linked.path, linkedOnlyFile),
        "Only the linked checkout has this file.\n",
      ),
      writeFile(
        join(external, externalOnlyFile),
        "Only the external project has this file.\n",
      ),
    ]);
    const attached = await page.evaluate(
      (input) => window.__qaProjectStartup.createManagedFolderProject(input),
      {
        name: externalProjectName,
        workerId: fixture.workerId,
        existingPath: external,
      },
    );
    externalProjectId = attached.id;
  }
  const [savedChat, secondChat] = await page.evaluate(
    ({ projectId, titles, primaryWorktreeId, linkedWorktreeId }) =>
      Promise.all(
        titles.map((title, index) => {
          const worktreeId = index === 0 ? primaryWorktreeId : linkedWorktreeId;
          return window.__qaProjectStartup.createStartupChat(
            projectId,
            title,
            worktreeId,
            worktreeId ? "pinned" : undefined,
          );
        }),
      ),
    {
      projectId: project.id,
      titles: startupChats,
      primaryWorktreeId,
      linkedWorktreeId,
    },
  );
  await page.evaluate(
    ({ id, text }) => window.__qaProjectStartup.append(id, text),
    { id: secondChat.id, text: secondChatMessage },
  );
  await sidebarTab(page, "Chats").click();
  await chatRow(page, startupChats[0]).click();
  const chatId = savedChat.id;
  await page.evaluate(
    async ({ chatId, count, latest }) => {
      for (let index = 1; index <= count; index++) {
        await window.__qaProjectStartup.append(
          chatId,
          index === count
            ? latest
            : "Retained fixture message " + index + " " + "history ".repeat(40),
        );
      }
    },
    { chatId, count: messageCount, latest: latestMessage },
  );
  await page.getByText(latestMessage, { exact: true }).waitFor(readyTimeout);
  const retainedConsoles = [];
  if (consoleCount) {
    for (let index = 0; index < consoleCount; index++) {
      const title = "Retained console " + (index + 1);
      const preparation = await page.evaluate(
        ({ projectId, title }) =>
          window.__qaProjectStartup.prepareRetainedConsole(projectId, title),
        { projectId: project.id, title },
      );
      retainedConsoles.push({ ...preparation, title });
    }
  }
  await sidebarTab(page, "Files").click();
  await delay(300);
  if (testingWarmResume) {
    await page
      .getByText(oldResumeFile, { exact: true })
      .first()
      .waitFor(readyTimeout);
    const envelope = await page.waitForFunction(
      () => {
        const key = Object.keys(localStorage).find((key) =>
          key.startsWith("cantrip:project-resume.v1."),
        );
        return key ? localStorage.getItem(key) : null;
      },
      undefined,
      readyTimeout,
    );
    const stored = await envelope.jsonValue();
    assert.ok(JSON.parse(stored).ciphertext.length > 100);
    assert.ok(
      !stored.includes(latestMessage) && !stored.includes(oldResumeFile),
    );
    await envelope.dispose();
    await page.waitForFunction(
      async ({ projectId, latest, file }) => {
        const snapshot =
          await window.__qaProjectStartup.readProjectResumeSnapshot(projectId);
        return (
          snapshot?.directory?.data.entries.some(({ name }) => name === file) &&
          snapshot.chat.head.messages.some(({ content }) =>
            content.some(
              (part) => part.type === "text" && part.text === latest,
            ),
          )
        );
      },
      { projectId: project.id, latest: latestMessage, file: oldResumeFile },
      { polling: 200, ...readyTimeout },
    );
  }
  return {
    projectId: project.id,
    chatId,
    backgroundProjects,
    recoveryPath,
    primaryWorktreeId,
    externalProjectId,
    retainedConsoles,
  };
}

async function measure(
  page,
  seeded,
  number,
  verifyInteraction,
  serverRestartMs,
  warmRelease,
) {
  const start = performance.now();
  const record = { number, scenario, serverRestartMs };
  const worktreeSummaries = [];
  let liveSockets = 0;
  const observeLive = (socket) => {
    if (new URL(socket.url()).pathname !== "/api/live") return;
    liveSockets++;
    if (scenario !== "large-worktree") return;
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      const event = JSON.parse(payload);
      if (
        event.resource === "worktree-status" &&
        event.entityId === seeded.primaryWorktreeId &&
        event.payload?.kind === "worktree-status-summary"
      ) {
        worktreeSummaries.push(event.payload.changedFileCount);
      }
    });
  };
  page.on("websocket", observeLive);
  let unrelatedRequests = 0;
  const inactiveInventoryRequests = new Set();
  const observeRequest = (request) => {
    const path = new URL(request.url()).pathname;
    const family =
      path.startsWith(`/api/projects/${seeded.projectId}/`) &&
      path.split("/")[4];
    if (
      request.method() === "GET" &&
      [
        "terminals",
        "browsers",
        "code-tabs",
        "file-documents",
        "explorers",
        "views",
      ].includes(family)
    ) {
      inactiveInventoryRequests.add(family);
    }
    if (
      seeded.backgroundProjects.some(
        (id) => path === "/api/projects/" + id + "/worktrees",
      )
    )
      unrelatedRequests++;
  };
  page.on("request", observeRequest);
  const clock = (key) => {
    record[key] = Math.round(performance.now() - start);
  };
  const fresh = page
    .waitForResponse(
      (event) =>
        event.ok() &&
        event.request().method() === "GET" &&
        new URL(event.url()).pathname ===
          `/api/chats/${seeded.chatId}/messages`,
      { timeout: readyTimeout.timeout + (lateServerMs ?? 0) },
    )
    .then(async (response) => {
      await response.body();
      clock("freshMessagesMs");
    })
    .catch((error) => {
      record.freshError = error.message.split("\n")[0];
    });
  try {
    const earlyBootstrap =
      lateServerMs === null
        ? null
        : page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === "/api/bootstrap" &&
              response.status() === 502,
            readyTimeout,
          );
    if (warmRelease)
      await page.goto(fixture.origin, { waitUntil: "commit", ...readyTimeout });
    else
      await Promise.all([
        page.reload({ waitUntil: "commit", ...readyTimeout }),
        earlyBootstrap,
      ]);
    if (earlyBootstrap) {
      clock("firstBootstrapMs");
      const building = page.getByRole("status", {
        name: "Building the local server…",
      });
      const expectBuild = !lateServerUnconfirmed && !lateServerPortConflict;
      if (expectBuild) await building.waitFor(readyTimeout);
      if (lateServerPortConflict) {
        await page.getByText(/port is already in use/).waitFor(readyTimeout);
        clock("portConflictVisibleMs");
      }
      await delay(lateServerMs);
      const unavailable = page.getByText("Server unavailable", { exact: true });
      const expectUnavailable =
        lateServerPortConflict ||
        (lateServerUnconfirmed && lateServerMs >= 120_000);
      if (expectUnavailable) await unavailable.waitFor(readyTimeout);
      record.unavailableBeforeRelease = await unavailable.isVisible();
      record.buildingBeforeRelease = await building.isVisible();
      assert.equal(record.unavailableBeforeRelease, expectUnavailable);
      assert.equal(record.buildingBeforeRelease, expectBuild);
      clock("releaseServerMs");
      await fixture.inject({ type: "restart", process: "server" });
      clock("serverReadyMs");
      record.unavailableAtServerReady = await unavailable.isVisible();
    }
    const transcript = page.getByText(latestMessage, { exact: true });
    const transcriptReady = transcript
      .waitFor(readyTimeout)
      .then(() => clock("transcriptMs"));
    const retainedDraft = "Startup QA draft";
    const preview = page.locator('[data-slot="startup-chat"]');
    const draftReady = (async () => {
      if (scenario === "slow-navigation") {
        await preview.waitFor(readyTimeout);
        assert.equal(
          await preview.getByRole("button", { name: "Send prompt" }).count(),
          0,
        );
      }
      const target = await page.waitForFunction(
        (text) => {
          // Locate the live textarea and dispatch input in the same browser
          // task. A renderer handoff can detach a previously resolved handle.
          const input = [
            ...document.querySelectorAll("textarea[aria-autocomplete=list]"),
          ].find(
            (item) =>
              item.getClientRects().length && !item.disabled && !item.readOnly,
          );
          if (!input) return null;
          Object.getOwnPropertyDescriptor(
            HTMLTextAreaElement.prototype,
            "value",
          ).set.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return input.closest('[data-slot="startup-chat"]')
            ? "preview"
            : "connected";
        },
        retainedDraft,
        readyTimeout,
      );
      record.draftTarget = await target.jsonValue();
      await target.dispose();
      await page.waitForFunction(
        (expected) =>
          [
            ...document.querySelectorAll("textarea[aria-autocomplete=list]"),
          ].some(
            (element) =>
              element.getClientRects().length && element.value === expected,
          ),
        retainedDraft,
        { timeout: 1000 },
      );
      clock("composerMs");
    })();
    const incoming = "Message received while restoring the workspace";
    const incomingReady =
      scenario === "slow-navigation" && verifyInteraction
        ? draftReady.then(async () => {
            await page.evaluate(
              ({ chatId, message }) =>
                window.__qaProjectStartup.append(chatId, message),
              { chatId: seeded.chatId, message: incoming },
            );
            await preview
              .getByText(incoming, { exact: true })
              .waitFor(readyTimeout);
            clock("incomingMessageMs");
            if (messageCount > 150) {
              await preview
                .locator("[data-slot=startup-chat-messages]")
                .evaluate((element) => {
                  element.scrollTop = 0;
                });
              await preview
                .getByText(/^Retained fixture message 1 history /)
                .waitFor(readyTimeout);
              clock("olderMessagesMs");
            }
          })
        : undefined;
    await Promise.all([
      projectButton(page)
        .filter({ hasText: startupProject })
        .waitFor(readyTimeout)
        .then(() => clock("projectMs")),
      transcriptReady,
      draftReady,
      incomingReady,
      (async () => {
        if (scenario === "slow-navigation") {
          await sidebarTab(page, "Chats").click();
          await chatRow(page, startupChats[0]).waitFor(readyTimeout);
          clock("firstChatMs");
          assert.ok(
            !observations.some(
              ({ requestedAt, path }) =>
                requestedAt >= start &&
                (path === "/api/settings" ||
                  path.includes("/workspace-layouts/")),
            ),
            "The first chat row should appear before settings and layout are released",
          );
        }
        if (!startsOffline) {
          if (
            (await sidebarTab(page, "Files").getAttribute("aria-selected")) !==
            "true"
          )
            await sidebarTab(page, "Files").click();
          await page
            .getByText(startupFile, { exact: true })
            .first()
            .waitFor(readyTimeout);
          clock("firstFileMs");
          if (scenario === "slow-navigation") {
            const explorerPath = `/api/projects/${seeded.projectId}/explorers`;
            assert.ok(
              !observations.some(
                ({ requestedAt, path }) =>
                  requestedAt >= start &&
                  (path === explorerPath ||
                    path.includes("/workspace-layouts/")),
              ),
              "Files should load while Explorer inventory and pane layout are held",
            );
          }
        }
        await sidebarTab(page, "Chats").click();
        await chatRow(page, startupChats[0]).waitFor(readyTimeout);
        if (record.firstChatMs === undefined) clock("firstChatMs");
      })(),
    ]);
    clock("usableMs");
    if (serverRestartMs !== undefined)
      record.restartAndUsableMs = serverRestartMs + record.usableMs;
    record.liveSocketsBeforeUsable = liveSockets;
    if (warmRelease) {
      await sidebarTab(page, "Files").click();
      await page
        .getByText(oldResumeFile, { exact: true })
        .first()
        .waitFor(readyTimeout);
      assert.equal(
        await page.getByText(newResumeFile, { exact: true }).count(),
        0,
      );
      assert.equal(
        await page.getByText(newResumeMessage, { exact: true }).count(),
        0,
      );
      record.encryptedResumeShown = true;
      warmRelease();
      if (failResumeDirectory) {
        const retry = page
          .getByRole("region", { name: "Files", exact: true })
          .getByRole("button", { name: "Retry", exact: true });
        await retry.waitFor(readyTimeout);
        assert.ok(
          await page
            .getByText(oldResumeFile, { exact: true })
            .first()
            .isVisible(),
          "The verified cached file disappeared after transient worker errors",
        );
        record.cachedFileSurvived = true;
        await retry.click();
      }
      await Promise.all([
        page
          .getByText(newResumeFile, { exact: true })
          .first()
          .waitFor(readyTimeout),
        page
          .getByText(oldResumeFile, { exact: true })
          .waitFor({ state: "hidden", ...readyTimeout }),
        page.getByText(newResumeMessage, { exact: true }).waitFor(readyTimeout),
      ]);
      clock("resumeReconciledMs");
      await sidebarTab(page, "Chats").click();
    }
    record.surfaceInventoriesBeforeUsable = [
      ...inactiveInventoryRequests,
    ].sort();
    if (scenario === "slow-navigation") {
      assert.deepEqual(
        record.surfaceInventoriesBeforeUsable,
        [],
        "A pending layout must not fetch unopened surface inventories",
      );
    }
    if (scenario === "large-worktree" && verifyInteraction) {
      await writeFile(
        join(fixture.repositorySeed.repository, "status-observer-extra.txt"),
        "Verify Git status publication.\n",
      );
      const deadline = Date.now() + 15_000;
      while (
        !worktreeSummaries.some((count) => count >= changeCount + 1) &&
        Date.now() < deadline
      )
        await delay(100);
      assert.ok(
        worktreeSummaries.some((count) => count >= changeCount + 1),
        "The live stream should publish a bounded status summary for the large checkout",
      );
      record.worktreeSummaryChangedFiles = worktreeSummaries.at(-1);
      const status = await page.evaluate(
        async ({ projectId, worktreeId }) => {
          const read = (offset, revision) =>
            window.__qaProjectStartup.startupWorktreeStatusPage({
              projectId,
              worktreeId,
              offset,
              revision,
            });
          const first = await read(0, null);
          if (!first.page)
            throw new Error("Worker did not return a status page");
          const paths = new Set(first.status.files.map(({ path }) => path));
          let pages = 1;
          let nextOffset = first.page.nextOffset;
          while (nextOffset !== null) {
            const next = await read(nextOffset, first.page.revision);
            if (
              next.page.revision !== first.page.revision ||
              next.status.files.length > 250
            )
              throw new Error("Unstable worktree status page");
            for (const file of next.status.files) paths.add(file.path);
            pages++;
            nextOffset = next.page.nextOffset;
          }
          return {
            pages,
            files: paths.size,
            expected: first.page.total,
            revision: first.page.revision,
            observedExtra: paths.has("status-observer-extra.txt"),
          };
        },
        { projectId: seeded.projectId, worktreeId: seeded.primaryWorktreeId },
      );
      assert.equal(status.files, status.expected);
      assert.ok(
        status.files >= changeCount + 1 &&
          status.pages > 1 &&
          status.observedExtra,
      );
      record.worktreeStatusPages = status.pages;
      record.verifiedWorktreeStatusFiles = status.files;
      await writeFile(
        join(fixture.repositorySeed.repository, "status-new-revision.txt"),
        "Change the page revision.\n",
      );
      await page.evaluate(
        async ({ projectId, worktreeId, revision }) => {
          try {
            await window.__qaProjectStartup.startupWorktreeStatusPage({
              projectId,
              worktreeId,
              offset: 250,
              revision,
            });
          } catch (error) {
            if (
              error.status === 422 &&
              error.message ===
                "Worktree status changed while reading its pages."
            )
              return;
            throw error;
          }
          throw new Error(
            "The worker accepted a page from an older status revision.",
          );
        },
        {
          projectId: seeded.projectId,
          worktreeId: seeded.primaryWorktreeId,
          revision: status.revision,
        },
      );
      record.worktreeStatusRevisionRejected = true;
    }
    if (scenario === "slow-navigation") {
      await preview.waitFor({ state: "hidden", ...readyTimeout });
      assert.equal(
        await composer(page).inputValue(readyTimeout),
        retainedDraft,
      );
      if (incomingReady)
        await page.getByText(incoming, { exact: true }).waitFor(readyTimeout);
      clock("draftHandoffMs");
    }
    record.marks = await page.evaluate(() =>
      Object.fromEntries(
        performance
          .getEntriesByType("mark")
          .filter((mark) => mark.name.startsWith("cantrip."))
          .map((mark) => [mark.name, Math.round(mark.startTime)]),
      ),
    );
    if (verifyInteraction && testingReconnect) {
      const offlineNotice = page.getByText(
        "Worker is offline. You can keep drafting.",
        { exact: true },
      );
      await offlineNotice.waitFor(readyTimeout);
      const send = button(page, "Send prompt");
      assert.ok(await send.isDisabled());
      await composer(page).press("Enter");
      assert.equal(await composer(page).inputValue(), retainedDraft);
      assert.ok(await send.isDisabled());
      assert.ok(
        !observations.some(
          ({ path, method, requestedAt }) =>
            requestedAt >= start &&
            method === "POST" &&
            path === `/api/chats/${seeded.chatId}/turns`,
        ),
      );
      await fixture.inject({ type: "restart", process: "worker" });
      await page.waitForFunction(
        async (id) =>
          (await window.__qaProjectStartup.startupWorkers()).some(
            ({ workerId, online }) => workerId === id && online,
          ),
        fixture.workerId,
        { polling: 300, ...readyTimeout },
      );
      clock("workerReconnectedMs");
      await offlineNotice.waitFor({ state: "hidden", ...readyTimeout });
      clock("composerReconnectedMs");
    }
    if (model && verifyInteraction && !values["skip-send"]) {
      const answer = "The local startup fixture accepted the first prompt.";
      const modelRequestsBeforeSend = model.requests.length;
      const reply = model.reply({
        text: testingActiveRestart ? undefined : answer,
        hold: testingReconnect || testingActiveRestart,
      });
      await button(page, "Send prompt").click();
      const sendOutcome = await page.waitForFunction(
        () => {
          const toast = Array.from(
            document.querySelectorAll("[data-sonner-toast], [role='alert']"),
          ).find((element) =>
            element.textContent.includes("Chat action failed"),
          );
          if (toast) return { failure: toast.textContent };
          return performance.getEntriesByName(
            "cantrip.chat.first-send-accepted",
            "mark",
          ).length > 0
            ? { accepted: true }
            : false;
        },
        undefined,
        readyTimeout,
      );
      const sent = await sendOutcome.jsonValue();
      assert.ok(sent.accepted, sent.failure);
      clock("firstSendMs");
      if (testingReconnect) {
        await page.waitForFunction(
          () =>
            document
              .querySelector("textarea[aria-autocomplete=list]")
              ?.closest("form")
              ?.getAttribute("aria-busy") === "false",
          undefined,
          readyTimeout,
        );
        await chatRow(page, startupChats[1]).click();
        await page
          .getByText(secondChatMessage, { exact: true })
          .waitFor(readyTimeout);
        reply.release();
        const unread = chatRow(page, startupChats[0]).getByLabel(
          "Agent turn finished; open to dismiss",
        );
        await unread.waitFor(readyTimeout);
        await chatRow(page, startupChats[0]).click();
        await unread.waitFor({ state: "hidden", ...readyTimeout });
        clock("unreadCompletionAcknowledgedMs");
      }
      if (testingActiveRestart) {
        try {
          await eventually(
            () => reply.entered,
            (entered) =>
              assert.ok(entered, "The turn reached the loopback model"),
          );
          const before = await fixture.inject({ type: "stats" });
          const eventIndex = fixture.events.length;
          const restartAt = await page.evaluate(() => performance.now());
          const after = await fixture.inject({
            type: "restart",
            process: "server",
          });
          assert.notEqual(
            after.children.server.pid,
            before.children.server.pid,
          );
          assert.equal(after.children.worker.pid, before.children.worker.pid);
          await eventually(
            () => fixture.events.slice(eventIndex),
            (events) =>
              assert.ok(
                events.some(
                  ({ type, path }) =>
                    type === "socket.open" &&
                    path.startsWith("/api/internal/workers/connect?"),
                ),
                "The original worker reconnected to the replacement server",
              ),
          );
          await page.waitForFunction(
            (restartAt) =>
              performance
                .getEntriesByName(
                  "cantrip.live.recovery.snapshot-ready",
                  "mark",
                )
                .some(({ startTime }) => startTime >= restartAt),
            restartAt,
            readyTimeout,
          );
          clock("activeTurnServerReconnectedMs");
          assert.equal(
            await page.getByText(answer, { exact: true }).count(),
            0,
            "The response was still held during recovery",
          );
        } finally {
          reply.text = answer;
          reply.release();
        }
      }
      await page.getByText(answer, { exact: true }).waitFor(readyTimeout);
      clock("firstReplyMs");
      assert.ok(reply.request.completed);
      if (testingActiveRestart) {
        record.activeTurnReplies = await page
          .getByText(answer, { exact: true })
          .count();
        assert.equal(record.activeTurnReplies, 1);
        record.activeTurnModelPosts = model.requests
          .slice(modelRequestsBeforeSend)
          .filter(({ method }) => method === "POST").length;
        assert.equal(record.activeTurnModelPosts, 1);
      }
      if (testingReconnect || testingActiveRestart || lateServerMs !== null) {
        const attempts = observations.filter(
          ({ path, method, requestedAt }) =>
            requestedAt >= start &&
            method === "POST" &&
            path === `/api/chats/${seeded.chatId}/turns`,
        );
        record.turnSubmissionStatuses = attempts.map(({ status }) => status);
        assert.equal(attempts.length, 1);
        assert.ok(attempts[0].status >= 200 && attempts[0].status < 300);
      }
      if (testingReconnect && seeded.retainedConsoles.length) {
        const beforeOpen = await page.evaluate(async (retained) => {
          return Promise.all(
            retained.map(({ chatId }) =>
              window.__qaProjectStartup.consolePreparation(chatId),
            ),
          );
        }, seeded.retainedConsoles);
        assert.deepEqual(
          beforeOpen.map(({ generation }) => generation),
          seeded.retainedConsoles.map(({ generation }) => generation),
          "Idle console preparations did not rerun after worker reconnect",
        );
        record.idleConsolesPreserved = beforeOpen.length;
        await chatRow(page, seeded.retainedConsoles[0].title).click();
        await button(page, "Show Codex console").click();
        await page
          .locator('[data-slot="terminal-view"]:visible [data-elite-global]')
          .waitFor(readyTimeout);
        clock("requestedConsoleReadyMs");
      }
    } else {
      await composer(page).fill("");
    }
    if (verifyInteraction && !startsOffline) {
      if (scenario === "slow-navigation")
        await page.unrouteAll({ behavior: "wait" });
      let finishPrimary;
      if (scenario === "worktree-files") {
        assert.equal(
          observations.filter(
            ({ requestedAt, method, path }) =>
              requestedAt >= start &&
              method === "POST" &&
              path === `/api/projects/${seeded.projectId}/explorers`,
          ).length,
          0,
          "Browsing must not create a durable Explorer",
        );
        await sidebarTab(page, "Files").click();
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        finishPrimary = release.resolve;
        await page.route(
          `**/worktrees/${seeded.primaryWorktreeId}/directory`,
          async (route) => {
            const read = await route.fetch();
            assert.equal(read.status(), 200);
            started.resolve();
            await release.promise;
            await route.fulfill({ response: read }).catch(() => {});
          },
          { times: 1 },
        );
        await page.getByText(waitingDirectory, { exact: true }).click();
        await Promise.race([
          started.promise,
          delay(5_000).then(() => {
            throw new Error(
              "No in-flight Primary directory read was observed.",
            );
          }),
        ]);
        await sidebarTab(page, "Chats").click();
      }
      await chatRow(page, startupChats[1]).click();
      await page
        .getByText(secondChatMessage, { exact: true })
        .waitFor(readyTimeout);
      await sidebarTab(page, "Files").click();
      const file = finishPrimary ? linkedOnlyFile : startupFile;
      await page.getByText(file, { exact: true }).first().waitFor(readyTimeout);
      if (finishPrimary) {
        finishPrimary();
        await page.unrouteAll({ behavior: "wait" });
        assert.equal(
          await page.getByText(primaryOnlyFile, { exact: true }).count(),
          0,
        );
        assert.equal(
          await page.getByText(waitingDirectory, { exact: true }).count(),
          0,
        );
        clock("verifiedWorktreeSwitchMs");
      }
      await page.getByText(file, { exact: true }).first().click();
      await page
        .getByRole("tab", { name: file, exact: true })
        .waitFor(readyTimeout);
      clock("fileAndChatInteractionMs");
      if (finishPrimary) {
        await page.getByText(startupFile, { exact: true }).first().click();
        await page
          .getByRole("tab", { name: startupFile, exact: true })
          .waitFor(readyTimeout);
        const createdExplorers = () =>
          observations.filter(
            ({ requestedAt, method, path }) =>
              requestedAt >= start &&
              method === "POST" &&
              path === `/api/projects/${seeded.projectId}/explorers`,
          ).length;
        assert.equal(
          createdExplorers(),
          0,
          "Opening files does not require an Explorer",
        );
        for (const name of ["linked-created.txt", "linked-created-again.txt"]) {
          await page
            .getByRole("tree", { name: "Project files" })
            .click({ button: "right" });
          await page
            .getByRole("menuitem", { name: "Create file in project root" })
            .click();
          const field = page.getByRole("textbox", { name: "New file name" });
          await field.fill(name);
          await field.press("Enter");
          await page
            .getByText(name, { exact: true })
            .first()
            .waitFor(readyTimeout);
        }
        assert.equal(
          createdExplorers(),
          1,
          "File mutations should share one Explorer in the linked checkout",
        );
        await page.waitForFunction(
          async (id) =>
            (await window.__qaProjectStartup.getProjectCatalogEntry(id))
              ?.setupStatus === "ready",
          seeded.externalProjectId,
          readyTimeout,
        );
        await projectButton(page).click();
        await page
          .locator('[data-slot="project-switcher-project"]')
          .filter({ hasText: externalProjectName })
          .click();
        if (
          (await sidebarTab(page, "Files").getAttribute("aria-selected")) !==
          "true"
        )
          await sidebarTab(page, "Files").click();
        await page
          .getByText(externalOnlyFile, { exact: true })
          .first()
          .waitFor(readyTimeout);
        assert.equal(
          await page.getByText(linkedOnlyFile, { exact: true }).count(),
          0,
        );
        clock("verifiedExternalFolderMs");
      }
    }
    if (scenario !== "offline" && !verifyInteraction)
      await sidebarTab(page, "Files").click();
    await fresh;
    if (restartsServer) {
      const liveSnapshot = await page.evaluate(
        () =>
          performance.getEntriesByName(
            "cantrip.live.recovery.snapshot-ready",
            "mark",
          )[0]?.startTime ?? null,
      );
      if (liveSnapshot !== null)
        record.liveRecoverySnapshotMs = Math.round(liveSnapshot);
      if (scenario === "restarted-delayed")
        assert.ok(
          liveSnapshot !== null && liveSnapshot < 2_500,
          "Live recovery should acknowledge before held account settings or picker data return",
        );
    }
  } catch (error) {
    record.error = error.message;
    if (lateServerMs !== null) clock("automaticWaitEndedMs");
    await page
      .screenshot({ path: output + ".png", timeout: 3_000 })
      .catch(() => {});
    if (lateServerMs !== null && record.serverReadyMs !== undefined) {
      const retry = button(page, "Try again");
      if (await retry.isVisible()) {
        const retryStarted = performance.now();
        try {
          await retry.click();
          await page
            .getByText(latestMessage, { exact: true })
            .waitFor(readyTimeout);
          await composer(page).waitFor(readyTimeout);
          record.manualRecoveryMs = Math.round(
            performance.now() - retryStarted,
          );
        } catch (cause) {
          record.manualRecoveryError = cause.message;
        }
      }
    }
  } finally {
    warmRelease?.();
    page.off("request", observeRequest);
    page.off("websocket", observeLive);
    captureTraffic(record, start);
    if (testingReconnect)
      record.recoveryResponses = observations
        .filter(
          ({ requestedAt, path, status }) =>
            requestedAt >= start + record.usableMs &&
            (path.endsWith("/turns") || status >= 400),
        )
        .map(({ status, method, path }) => ({ status, method, path }));
    record.unrelatedWorktreeRequests = unrelatedRequests;
    records.push(record);
    await save();
  }
  console.log(
    JSON.stringify({
      scenario,
      number,
      usableMs: record.usableMs,
      firstFileMs: record.firstFileMs,
      firstChatMs: record.firstChatMs,
      apiRequests: record.apiRequests,
      error: record.error,
    }),
  );
  assert.equal(record.error, undefined);
}

try {
  await mkdir(resolve(output, ".."), { recursive: true });
  browser = await chromium.launch({ headless: true });
  environment.browser = browser.version();
  context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  let page = await context.newPage();
  page.setDefaultTimeout(readyTimeout.timeout);
  const seeded = await configure(page);
  environment.selectedProjectId = seeded.projectId;
  environment.backgroundProjectIds = seeded.backgroundProjects;
  if (native) {
    await context.close();
    await browser.close();
    browser = undefined;
    environment.runtime = "macOS Tauri with hidden WKWebView";
    environment.setupBrowser = environment.browser;
    delete environment.browser;
    await benchmarkNativeStartup({
      root,
      fixture,
      native,
      seeded,
      samples,
      intervalMs,
      scenario,
      lateServer:
        lateServerMs === null
          ? null
          : {
              holdMs: lateServerMs,
              unconfirmed: lateServerUnconfirmed,
              portConflict: lateServerPortConflict,
            },
      environment,
      model: values["skip-send"] ? null : model,
      saveRecord: async (record, start) => {
        captureTraffic(record, start);
        if (record.verificationStage && record.error) {
          record.actionRequests = observations
            .filter(({ requestedAt }) => requestedAt > start + record.usableMs)
            .map(({ requestedAt, ...entry }) => ({
              ...entry,
              startMs: Math.round(requestedAt - start),
            }));
        }
        if (lateServerMs !== null && record.firstSendMs !== undefined) {
          record.turnSubmissionStatuses = observations
            .filter(
              ({ path, method, requestedAt }) =>
                requestedAt >= start &&
                method === "POST" &&
                path === `/api/chats/${seeded.chatId}/turns`,
            )
            .map(({ status }) => status);
          if (
            record.turnSubmissionStatuses.length !== 1 ||
            record.turnSubmissionStatuses[0] !== 202
          ) {
            record.error ??=
              "Native startup did not submit exactly one accepted turn";
          }
        }
        records.push(record);
        await save();
      },
    });
    assert.ok(
      records.every(({ error }) => !error),
      "Native startup validation failed",
    );
  } else {
    const cdp =
      scenario === "cold-cache" ? await context.newCDPSession(page) : null;
    if (cdp) {
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await page.addInitScript(() => {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith("cantrip:project-resume.v1."))
            localStorage.removeItem(key);
        }
      });
    }
    if (workerLatencyMs) {
      await fixture.inject({ type: "faults", values: { workerLatencyMs } });
    }
    let warmRelease;
    if (testingWarmResume) {
      const protectedMessage = await page.evaluate(
        (text) => window.__qaProjectStartup.protectMessage(text),
        newResumeMessage,
      );
      await page.close();
      const mutation = await context.request.post(
        fixture.origin + "/api/chats/" + seeded.chatId + "/messages",
        {
          data: protectedMessage,
          headers: { origin: fixture.origin },
        },
      );
      assert.ok(mutation.ok(), await mutation.text());
      await rm(join(fixture.repositorySeed.repository, oldResumeFile));
      await writeFile(
        join(fixture.repositorySeed.repository, newResumeFile),
        "New project file.",
      );
      page = await context.newPage();
      page.setDefaultTimeout(readyTimeout.timeout);
      const gate = Promise.withResolvers();
      warmRelease = gate.resolve;
      await page.route("**/api/**", async (route) => {
        const { pathname } = new URL(route.request().url());
        if (
          pathname === `/api/chats/${seeded.chatId}/messages` ||
          pathname === `/api/projects/${seeded.projectId}/conversations` ||
          pathname.endsWith("/directory")
        ) {
          await gate.promise;
        }
        if (
          failResumeDirectory &&
          pathname.endsWith("/directory") &&
          resumeDirectoryAttempts < 4
        ) {
          resumeDirectoryAttempts++;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: "Controlled worker reconnect" }),
          });
          return;
        }
        await route.continue();
      });
    }
    if (startsOffline) await fixture.inject({ type: "stop-worker" });
    if (scenario === "slow-unrelated") {
      await page.route("**/api/projects/*/worktrees*", async (route) => {
        const id = new URL(route.request().url()).pathname.split("/")[3];
        if (seeded.backgroundProjects.includes(id)) await delay(2_000);
        await route.continue();
      });
    }
    if (scenario === "slow-navigation") {
      await page.route("**/api/**", async (route) => {
        const { pathname, searchParams } = new URL(route.request().url());
        if (
          pathname === "/api/settings" ||
          pathname === "/api/project-workspaces" ||
          (pathname === "/api/projects" && !searchParams.has("projectId")) ||
          pathname === `/api/projects/${seeded.projectId}/explorers` ||
          pathname.includes("/workspace-layouts/")
        )
          await delay(2_500);
        await route.continue();
      });
    }
    if (scenario === "restarted-delayed") {
      await page.route("**/api/**", async (route) => {
        const { pathname, searchParams } = new URL(route.request().url());
        if (
          pathname === "/api/settings" ||
          (pathname === "/api/projects" && !searchParams.has("projectId"))
        )
          await delay(2_500);
        await route.continue();
      });
    }
    // A reload preserves account keys and saved layout. This is a browser run.
    for (let sample = 1; sample <= samples; sample++) {
      const restartStarted = performance.now();
      if (restartsServer)
        await fixture.inject({ type: "restart", process: "server" });
      if (lateServerMs !== null) {
        await fixture.inject({
          type: "stop-server",
          portConflict: lateServerPortConflict,
          showBuild: !lateServerUnconfirmed && !lateServerPortConflict,
        });
      }
      await measure(
        page,
        seeded,
        sample,
        sample === samples && scenario !== "offline",
        restartsServer
          ? Math.round(performance.now() - restartStarted)
          : undefined,
        warmRelease,
      );
      if (sample < samples) await delay(intervalMs);
    }
    if (workerLatencyMs) {
      assert.ok(
        fixture.events.some(({ type }) => type === "fault.worker-latency"),
      );
    }
    if (testingWarmResume) {
      const snapshotKey = await page.evaluate(() =>
        Object.keys(localStorage).find((key) =>
          key.startsWith("cantrip:project-resume.v1."),
        ),
      );
      assert.ok(snapshotKey, "The closed project should have a saved snapshot");
      await page.close();
      const removal = await context.request.delete(
        `${fixture.origin}/api/projects/${seeded.projectId}`,
        {
          data: { deleteLocalFiles: false },
          headers: { origin: fixture.origin },
        },
      );
      assert.ok(removal.ok(), await removal.text());
      page = await context.newPage();
      await page.goto(fixture.origin);
      await page.waitForFunction(
        (key) => localStorage.getItem(key) === null,
        snapshotKey,
        readyTimeout,
      );
      assert.equal(
        await page.getByText(latestMessage, { exact: true }).count(),
        0,
      );
      assert.equal(
        await page.getByText(newResumeFile, { exact: true }).count(),
        0,
      );
      records.at(-1).removedProjectResumeRejected = true;
      await save();
    }
  }
  console.log(
    "PROJECT STARTUP",
    JSON.stringify({ environment, summary: summary(), output }),
  );
} catch (error) {
  errors.push(error.stack ?? String(error));
  await save();
  throw error;
} finally {
  if (native)
    await rm(join(fixture.directory, "startup-recovery.json"), { force: true });
  await context?.close();
  await browser?.close();
  await fixture.close();
  await native?.close();
  await model?.close();
}
