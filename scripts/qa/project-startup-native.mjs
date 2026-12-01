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
async function observeProjectStartup({
  project,
  chats,
  file,
  latest,
  draft,
  chatId,
  measure,
}) {
  const visible = (element) => Boolean(element?.getClientRects().length);
  const text = (selector, value) =>
    [...document.querySelectorAll(selector)].find(
      (element) => visible(element) && element.textContent.trim() === value,
    );
  const tab = (title) => text('[role="tab"]', title);
  const exactButton = (selector, title) => text(selector + " button", title);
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
  if (!measure) {
    await waitFor(() => {
      const mode = document.querySelector(
        'button[aria-label*="Switch Cantrip mode"]',
      );
      if (mode?.getAttribute("aria-label").startsWith("IDE.")) return true;
      const item = text('[role="menuitem"]', "Cantrip IDE");
      if (item) item.click();
      else if (mode && mode.getAttribute("aria-expanded") !== "true")
        mode.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
        );
      return false;
    }, "choose IDE mode");
    await waitFor(() => {
      const picker = document.querySelector(
        'button[aria-label="Switch project"]',
      );
      if (picker?.textContent.includes(project)) return true;
      const row = [
        ...document.querySelectorAll('[data-slot="project-switcher-project"]'),
      ].find(
        (element) => visible(element) && element.textContent.includes(project),
      );
      if (row) row.click();
      else if (picker && picker.getAttribute("aria-expanded") !== "true")
        picker.click();
      return false;
    }, "choose project");
    (await waitFor(() => tab("Chats"), "Chats tab")).click();
    (
      await waitFor(
        () => exactButton('[aria-label="Active chats"]', chats[0]),
        "saved chat",
      )
    ).click();
  }
  const composer = () => {
    const message = text("p,span", latest);
    if (!message) return null;
    const pane = message.closest("[data-project-pane-id]");
    if (!measure && !pane) return null;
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
      if (!measure) {
        // Select the actual chat pane before closing the hidden setup window.
        // Typing a synthetic draft alone does not give the pane workspace focus.
        input.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
        );
      }
      setDraft(input, draft);
      await waitFor(
        () =>
          input.value === draft &&
          document.querySelector('[data-slot="chat-composer-highlight"]'),
        "draft accepted",
      );
      mark("composerMs");
    }),
    (async () => {
      const files = await waitFor(() => tab("Files"), "Files tab");
      if (files.getAttribute("aria-selected") !== "true") files.click();
      await waitFor(() => text("span,button", file), "first file");
      mark("firstFileMs");
      (await waitFor(() => tab("Chats"), "Chats tab")).click();
      await waitFor(
        () => exactButton('[aria-label="Active chats"]', chats[0]),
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
  if (measure && !latestResponse()) {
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

export async function benchmarkNativeStartup({
  root,
  fixture,
  native,
  seeded,
  samples,
  intervalMs,
  scenario,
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
    await native.until("main", () =>
      Boolean(document.querySelector('input[type="file"]')),
    );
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
    await native.evaluate("main", observeProjectStartup, input);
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
    await stop();

    for (let number = 1; number <= samples; number++) {
      const restartStarted = performance.now();
      if (scenario === "restarted")
        await fixture.inject({ type: "restart", process: "server" });
      const start = performance.now();
      const epoch = performance.timeOrigin + start;
      appPid = launch(executable, ["--background"]).pid;
      const record = { number, scenario };
      if (scenario === "restarted")
        record.serverRestartMs = Math.round(start - restartStarted);
      try {
        const { marks, ...timestamps } = await native.evaluate(
          "main",
          observeProjectStartup,
          { ...input, measure: true },
        );
        for (const [key, timestamp] of Object.entries(timestamps))
          record[key] = Math.round(timestamp - epoch);
        record.marks = marks;
        if (record.serverRestartMs !== undefined)
          record.restartAndUsableMs = record.serverRestartMs + record.usableMs;
        await checkBackground(appPid);
        if (number === samples) {
          if (model) {
            record.verificationStage = "write first draft";
            model.reply({
              text: "The native startup prompt reached the local model.",
            });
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
        throw error;
      } finally {
        await saveRecord(record, start);
        await stop();
      }
      if (number < samples) await delay(intervalMs);
    }
  } finally {
    await stop();
    logs.end();
  }
}
