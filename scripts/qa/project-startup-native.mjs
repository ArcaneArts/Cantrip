import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  latestMessage,
  secondChatMessage,
  startupChats,
  startupFile,
  startupProject,
} from "./project-startup-fixture.mjs";

const exec = promisify(execFile);
const draft = "Startup QA draft";

// This function runs inside the native fixture WebView. It waits on the actual
// interface, including the tab switching needed to observe both sidebar lists.
async function observeProjectStartup({ project, file, latest, draft, chatId }) {
  const visible = (element) => Boolean(element?.getClientRects().length);
  const text = (selector, value) =>
    [...document.querySelectorAll(selector)].find(
      (element) => visible(element) && element.textContent.trim() === value,
    );
  const tab = (title) => text('[role="tab"]', title);
  const waitFor = (fn, stage) =>
    new Promise((resolve, reject) => {
      const watcher = new MutationObserver(check);
      const timeout = setTimeout(() => {
        watcher.disconnect();
        reject(new Error("Native startup timed out at " + stage));
      }, 30_000);
      function check() {
        const value = fn();
        if (!value) return;
        clearTimeout(timeout);
        watcher.disconnect();
        resolve(value);
      }
      watcher.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      check();
    });
  const record = {};
  const mark = (key) => {
    record[key] = performance.timeOrigin + performance.now();
  };
  const composer = () => {
    const message = text("p,span", latest);
    if (!message) return null;
    const pane = message.closest("[data-project-pane-id]");
    const input = (pane ?? document).querySelector(
      'textarea[aria-autocomplete="list"]:enabled',
    );
    return visible(input) ? input : null;
  };
  const setDraft = (input, value) => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    ).set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  await Promise.all([
    waitFor(
      () =>
        document
          .querySelector('button[aria-label="Switch project"]')
          ?.textContent.includes(project),
      "project",
    ).then(() => mark("projectMs")),
    waitFor(() => text("p,span", latest), "saved transcript").then(() =>
      mark("transcriptMs"),
    ),
    waitFor(composer, "composer").then(async (input) => {
      setDraft(input, draft);
      await waitFor(() => {
        const current = composer();
        // The textarea's controlled value has committed after the input event.
        return current?.value === draft && current.defaultValue === draft;
      }, "draft accepted");
      mark("composerMs");
    }),
    (async () => {
      const files = await waitFor(() => tab("Files"), "Files tab");
      if (files.getAttribute("aria-selected") !== "true") files.click();
      await waitFor(() => text("span,button", file), "first file");
      mark("firstFileMs");
      (await waitFor(() => tab("Chats"), "Chats tab")).click();
      await waitFor(
        () =>
          visible(
            document.querySelector(
              `[aria-label="Active chats"] button[data-conversation-id="${CSS.escape(chatId)}"]`,
            ),
          ),
        "first chat",
      );
      mark("firstChatMs");
    })(),
  ]);
  mark("usableMs");
  setDraft(await waitFor(composer, "clear draft"), "");
  (await waitFor(() => tab("Files"), "restore Files tab")).click();
  const latestResponse = () =>
    performance
      .getEntriesByType("resource")
      .find(
        (entry) =>
          new URL(entry.name).pathname ===
            "/api/chats/" + chatId + "/messages" && entry.responseEnd > 0,
      );
  if (!latestResponse()) {
    await new Promise((resolve) => {
      const observer = new PerformanceObserver(() => {
        if (latestResponse()) finish();
      });
      const timer = setTimeout(finish, 10_000);
      function finish() {
        clearTimeout(timer);
        observer.disconnect();
        resolve();
      }
      observer.observe({ entryTypes: ["resource"] });
    });
  }
  const response = latestResponse();
  if (response)
    record.freshMessagesMs = performance.timeOrigin + response.responseEnd;
  record.marks = Object.fromEntries(
    performance
      .getEntriesByType("mark")
      .filter((entry) => entry.name.startsWith("cantrip."))
      .map((entry) => [entry.name, Math.round(entry.startTime)]),
  );
  return record;
}

async function prepareSavedWorkspace(native, environment, input) {
  environment.nativeSetupStage = "choose IDE mode";
  await native.until("main", () => {
    const mode = document.querySelector(
      'button[aria-label*="Switch Cantrip mode"]',
    );
    if (mode?.getAttribute("aria-label").startsWith("IDE.")) return true;
    const option = [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent.trim() === "Cantrip IDE",
    );
    if (option) option.click();
    else if (mode && mode.getAttribute("aria-expanded") !== "true") {
      mode.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
      );
    }
    return false;
  });
  environment.nativeSetupStage = "choose the seeded project";
  await native.until(
    "main",
    (project) => {
      const picker = document.querySelector(
        'button[aria-label="Switch project"]',
      );
      if (picker?.textContent.includes(project)) return true;
      const row = [
        ...document.querySelectorAll('[data-slot="project-switcher-project"]'),
      ].find(
        (item) =>
          item.getClientRects().length && item.textContent.includes(project),
      );
      if (row) row.click();
      else if (picker && picker.getAttribute("aria-expanded") !== "true")
        picker.click();
      return false;
    },
    input.project,
  );
  environment.nativeSetupStage = "select the saved chat";
  await native.until(
    "main",
    (chatId) => {
      const chats = [...document.querySelectorAll('[role="tab"]')].find(
        (item) => item.textContent.trim() === "Chats",
      );
      if (chats?.getAttribute("aria-selected") !== "true") {
        chats?.click();
        return false;
      }
      const row = document.querySelector(
        `[aria-label="Active chats"] button[data-conversation-id="${CSS.escape(chatId)}"]`,
      );
      if (!row?.getClientRects().length) return false;
      row.click();
      return true;
    },
    input.chatId,
  );
  environment.nativeSetupStage =
    "show the saved transcript and select its pane";
  await native.until(
    "main",
    (latest) => {
      const message = [...document.querySelectorAll("p,span")].find(
        (item) =>
          item.getClientRects().length && item.textContent.trim() === latest,
      );
      const composer = message
        ?.closest("[data-project-pane-id]")
        ?.querySelector('textarea[aria-autocomplete="list"]:enabled');
      if (!composer?.getClientRects().length) return false;
      composer.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      return true;
    },
    input.latest,
  );
  environment.nativeSetupStage = "open the Files sidebar";
  await native.until(
    "main",
    (file) => {
      const files = [...document.querySelectorAll('[role="tab"]')].find(
        (item) => item.textContent.trim() === "Files",
      );
      if (files?.getAttribute("aria-selected") !== "true") {
        files?.click();
        return false;
      }
      return [...document.querySelectorAll("span,button")].some(
        (item) =>
          item.getClientRects().length && item.textContent.trim() === file,
      );
    },
    input.file,
  );
}

export async function benchmarkNativeStartup({
  root,
  fixture,
  native,
  seeded,
  samples,
  intervalMs,
  scenario,
  lateServer,
  environment,
  model,
  saveRecord,
}) {
  assert.equal(process.platform, "darwin");
  const app = join(root, "cantrip_app");
  const identifier =
    "art.cantrip.qa.workspace" + randomUUID().replaceAll("-", "");
  const tauri = createRequire(join(app, "package.json")).resolve(
    "@tauri-apps/cli/tauri.js",
  );
  const config = JSON.parse(
    await readFile(join(app, "src-tauri", "tauri.conf.json"), "utf8"),
  );
  const overrides = {
    identifier,
    productName: "Cantrip Startup QA",
    build: { beforeDevCommand: "", devUrl: fixture.origin },
    app: {
      windows: config.app.windows.map((window) => ({
        ...window,
        focus: false,
        visible: false,
      })),
    },
  };
  const desktop = join(fixture.directory, "desktop");
  await mkdir(desktop);
  const env = {
    ...process.env,
    CANTRIP_QA_BUNDLE_ID: identifier,
    CANTRIP_QA_FIXTURE_DIR: fixture.directory,
    CANTRIP_QA_BACKGROUND: "true",
    CANTRIP_LOCAL_ONLY: "true",
    CANTRIP_DEVELOPMENT_KEY_VAULT: "1",
    CANTRIP_SERVER_URL: fixture.origin,
    CANTRIP_WORKER_ID: fixture.workerId,
    CANTRIP_WORKER_DATA_DIR: join(fixture.directory, "worker"),
    CANTRIP_DESKTOP_DATA_DIR: desktop,
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? "4",
    CARGO_INCREMENTAL: "0",
    CARGO_PROFILE_DEV_DEBUG: "0",
  };
  const logs = createWriteStream(join(fixture.directory, "native-startup.log"));
  const input = {
    project: startupProject,
    chats: startupChats,
    file: startupFile,
    latest: latestMessage,
    draft,
    chatId: seeded.chatId,
  };
  const checkBackground = async (pid) => {
    const { stdout } = await exec("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;',
    ]);
    const foreground = Number(stdout.trim());
    assert.ok(foreground > 0);
    assert.notEqual(foreground, pid, "Native startup app did not take focus");
  };
  let child, finished, appPid, executable;
  function launch(command, args) {
    child = spawn(command, args, {
      env,
      cwd: app,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.pipe(logs, { end: false });
    child.stderr.pipe(logs, { end: false });
    finished = new Promise((resolve) => {
      child.once("error", (error) => resolve({ error }));
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    return child;
  }
  async function stop() {
    if (!child) return;
    try {
      process.kill(appPid ?? -child.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    const timeout = new AbortController();
    try {
      await Promise.race([
        finished,
        delay(10_000, null, { signal: timeout.signal }).then(async () => {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
          await finished;
        }),
      ]);
    } finally {
      timeout.abort();
      child = undefined;
      appPid = undefined;
    }
  }

  try {
    const prepare = performance.now();
    const preparing = launch(process.execPath, [
      tauri,
      "dev",
      "--no-watch",
      "--runner",
      join(root, "scripts/qa/workspace-native-runner.mjs"),
      "--config",
      JSON.stringify(overrides),
    ]);
    await Promise.race([
      new Promise((resolve) =>
        createInterface({ input: preparing.stdout }).on("line", (line) => {
          if (!line.startsWith("QA_EVT ")) return;
          const event = JSON.parse(line.slice(7));
          if (event.event === "native.workspace.bundle")
            executable = join(event.bundle, "Contents", "MacOS", "cantrip-app");
          if (event.event === "native.workspace.process") {
            appPid = event.pid;
            resolve();
          }
        }),
      ),
      finished.then((status) => {
        throw new Error("Native preparation exited " + JSON.stringify(status));
      }),
    ]);
    environment.desktopPreparationMs = Math.round(performance.now() - prepare);
    environment.nativeLog = join(fixture.directory, "native-startup.log");
    await checkBackground(appPid);
    environment.nativeSetupStage = "wait for recovery import";
    await native.until("main", () =>
      Boolean(document.querySelector('input[type="file"]')),
    );
    environment.nativeSetupStage = "import the fixture recovery file";
    await native.evaluate(
      "main",
      (recovery) => {
        const field = document.querySelector('input[type="file"]');
        const transfer = new DataTransfer();
        transfer.items.add(
          new File([recovery], "startup-recovery.json", {
            type: "application/json",
          }),
        );
        field.files = transfer.files;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      },
      await readFile(seeded.recoveryPath, "utf8"),
    );
    await prepareSavedWorkspace(native, environment, input);
    environment.nativeSetupStage = "persist the saved workspace snapshot";
    await native.until(
      "main",
      async ({ id, latest, file }) => {
        const snapshot =
          await window.__qaProjectStartup.readProjectResumeSnapshot(id);
        return (
          snapshot?.directory?.data.entries.some(({ name }) => name === file) &&
          snapshot.chat.head.messages.some(({ content }) =>
            content.some(
              (part) => part.type === "text" && part.text === latest,
            ),
          )
        );
      },
      { id: seeded.projectId, latest: latestMessage, file: startupFile },
    );
    environment.encryptedResumeSeeded = true;
    delete environment.nativeSetupStage;
    await stop();

    const failures = [];
    for (let number = 1; number <= samples; number++) {
      const restartStarted = performance.now();
      if (scenario === "restarted")
        await fixture.inject({ type: "restart", process: "server" });
      if (lateServer) {
        await fixture.inject({
          type: "stop-server",
          portConflict: lateServer.portConflict,
          showBuild: !lateServer.unconfirmed && !lateServer.portConflict,
        });
      }
      const start = performance.now();
      const epoch = performance.timeOrigin + start;
      appPid = launch(executable, ["--background"]).pid;
      const record = { number, scenario };
      if (scenario === "restarted")
        record.serverRestartMs = Math.round(start - restartStarted);
      try {
        if (lateServer) {
          const building = "Building the local server…";
          const expectedLabel = lateServer.unconfirmed
            ? "Connecting to the local server…"
            : building;
          record.verificationStage = "observe startup phase";
          await native.until(
            "main",
            ({ label, portConflict }) => {
              if (portConflict) {
                return document.body.textContent.includes(
                  "port is already in use",
                );
              }
              return (
                document
                  .querySelector("[data-cantrip-loading]")
                  ?.getAttribute("aria-label") === label
              );
            },
            { label: expectedLabel, portConflict: lateServer.portConflict },
          );
          await checkBackground(appPid);
          record.initialStartupPhaseMs = Math.round(performance.now() - start);
          await delay(lateServer.holdMs);
          const expectUnavailable =
            lateServer.portConflict ||
            (lateServer.unconfirmed && lateServer.holdMs >= 120_000);
          if (expectUnavailable) {
            await native.until("main", () =>
              [...document.querySelectorAll("h1")].some(
                (heading) =>
                  heading.textContent.trim() === "Server unavailable",
              ),
            );
          }
          record.verificationStage = "observe phase before releasing server";
          const observed = await native.evaluate("main", () => ({
            unavailable: [...document.querySelectorAll("h1")].some(
              (heading) => heading.textContent.trim() === "Server unavailable",
            ),
            phase: document
              .querySelector("[data-cantrip-loading]")
              ?.getAttribute("aria-label"),
          }));
          record.unavailableBeforeRelease = observed.unavailable;
          record.buildingBeforeRelease = observed.phase === building;
          assert.equal(record.unavailableBeforeRelease, expectUnavailable);
          assert.equal(
            record.buildingBeforeRelease,
            !lateServer.unconfirmed && !lateServer.portConflict,
          );
          record.releaseServerMs = Math.round(performance.now() - start);
          await fixture.inject({ type: "restart", process: "server" });
          record.serverReadyMs = Math.round(performance.now() - start);
          record.verificationStage = "restore session after server readiness";
          const authorized = await native.until("main", () => {
            const mark = performance.getEntriesByName(
              "cantrip.session.authorized",
              "mark",
            )[0];
            return mark ? performance.timeOrigin + mark.startTime : null;
          });
          record.sessionReadyMs = Math.round(authorized - epoch);
          record.verificationStage = "restore saved project";
        }
        const { marks, ...timestamps } = await native.evaluate(
          "main",
          observeProjectStartup,
          input,
        );
        for (const [key, timestamp] of Object.entries(timestamps))
          record[key] = Math.round(timestamp - epoch);
        record.marks = marks;
        if (record.serverRestartMs !== undefined)
          record.restartAndUsableMs = record.serverRestartMs + record.usableMs;
        if (record.serverReadyMs !== undefined)
          record.usableAfterServerMs = record.usableMs - record.serverReadyMs;
        await checkBackground(appPid);
        if (number === samples) {
          if (model) {
            record.verificationStage = "write first draft";
            const answer = "The native startup prompt reached the local model.";
            const reply = model.reply({ text: answer });
            await native.evaluate(
              "main",
              ({ value, latest }) => {
                const message = [...document.querySelectorAll("p,span")].find(
                  (item) =>
                    item.getClientRects().length &&
                    item.textContent.trim() === latest,
                );
                const input = message
                  ?.closest("[data-project-pane-id]")
                  ?.querySelector('textarea[aria-autocomplete="list"]:enabled');
                if (!input)
                  throw new Error("The restored chat composer is unavailable");
                Object.getOwnPropertyDescriptor(
                  HTMLTextAreaElement.prototype,
                  "value",
                ).set.call(input, value);
                input.dispatchEvent(new Event("input", { bubbles: true }));
              },
              { value: draft, latest: latestMessage },
            );
            record.verificationStage = "submit first draft";
            await native.until(
              "main",
              (value) => {
                const composer = [
                  ...document.querySelectorAll(
                    'textarea[aria-autocomplete="list"]',
                  ),
                ].find(
                  (item) =>
                    item.value === value && item.getClientRects().length,
                );
                const pane = composer?.closest("[data-project-pane-id]");
                const send =
                  pane &&
                  [...pane.querySelectorAll("button:enabled")].find(
                    (button) => button.textContent.trim() === "Send prompt",
                  );
                if (!send) return false;
                send.click();
                return true;
              },
              draft,
            );
            record.verificationStage = "first draft accepted";
            const accepted = await native.until("main", () => {
              const mark = performance.getEntriesByName(
                "cantrip.chat.first-send-accepted",
                "mark",
              )[0];
              return mark ? performance.timeOrigin + mark.startTime : null;
            });
            record.firstSendMs = Math.round(accepted - epoch);
            record.verificationStage = "first reply visible";
            const received = await native.until(
              "main",
              (message) => {
                const visible = [...document.querySelectorAll("p,span")].some(
                  (row) =>
                    row.getClientRects().length &&
                    row.textContent.trim() === message,
                );
                return visible
                  ? performance.timeOrigin + performance.now()
                  : null;
              },
              answer,
            );
            assert.ok(reply.request.completed);
            record.firstReplyMs = Math.round(received - epoch);
          }
          record.verificationStage = "open Chats sidebar";
          await native.until("main", () => {
            const chats = [...document.querySelectorAll('[role="tab"]')].find(
              (tab) => tab.textContent.trim() === "Chats",
            );
            if (!chats) return false;
            chats.click();
            return true;
          });
          record.verificationStage = "choose second chat";
          await native.until(
            "main",
            (title) => {
              const row = [
                ...document.querySelectorAll(
                  '[aria-label="Active chats"] button',
                ),
              ].find((button) => button.textContent.trim() === title);
              if (!row) return false;
              row.click();
              return true;
            },
            startupChats[1],
          );
          record.verificationStage = "second chat transcript";
          await native.until(
            "main",
            (message) =>
              [...document.querySelectorAll("p,span")].some(
                (row) =>
                  row.getClientRects().length > 0 &&
                  row.textContent.trim() === message,
              ),
            secondChatMessage,
          );
          record.verificationStage = "open startup file";
          await native.until(
            "main",
            (file) => {
              const files = [...document.querySelectorAll('[role="tab"]')].find(
                (tab) => tab.textContent.trim() === "Files",
              );
              if (!files) return false;
              if (files.getAttribute("aria-selected") !== "true") files.click();
              const row = [...document.querySelectorAll("span")].find(
                (element) =>
                  element.getClientRects().length &&
                  element.textContent.trim() === file,
              );
              if (!row) return false;
              row.click();
              return true;
            },
            startupFile,
          );
          await native.until(
            "main",
            (file) =>
              [...document.querySelectorAll('[role="tab"]')].some(
                (tab) => tab.textContent.trim() === file,
              ),
            startupFile,
          );
          record.fileAndChatInteractionMs = Math.round(
            performance.now() - start,
          );
          record.verificationStage = "complete";
        }
      } catch (error) {
        record.error = error.message;
        failures.push(error);
      } finally {
        await saveRecord(record, start);
        await stop();
      }
      if (number < samples) await delay(intervalMs);
    }
    if (failures.length) {
      throw new AggregateError(
        failures,
        `${failures.length} native startup samples failed`,
      );
    }
  } finally {
    await stop();
    logs.end();
  }
}
