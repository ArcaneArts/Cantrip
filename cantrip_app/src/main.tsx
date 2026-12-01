import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import {
  clientLogger,
  installClientLogCapture,
  initializeClientLogPersistence,
  operationalErrorMetadata,
} from "@/lib/client-log-relay";
import {
  desktopWindowThemeOverride,
  isSyntheticBuildProgressWindow,
  parseDesktopStandaloneChatFileTarget,
  updateDesktopWindowTheme,
} from "@/lib/desktop-popout";
import { installNativeTooltipSuppression } from "@/lib/native-tooltip-suppression";
import { readStartupThemePreference } from "@/lib/startup-theme";
import { installDesktopQuit } from "@/lib/desktop-quit";
import { scheduleWhenIdle } from "@/lib/schedule-when-idle";

import "./index.css";

installClientLogCapture();
installNativeTooltipSuppression(document);

async function start(): Promise<void> {
  performance.mark("cantrip.boot.script");
  const startedAt =
    performance.getEntriesByName("cantrip.boot.entry", "mark")[0]?.startTime ??
    performance.now();
  const desktopQuitReady = installDesktopQuit();
  scheduleWhenIdle(() => {
    void initializeClientLogPersistence().catch(() => undefined);
    void import("@/lib/retire-legacy-editor-worker")
      .then(({ retireLegacyEditorWorker }) => retireLegacyEditorWorker())
      .catch(() => undefined);
  });
  const startupThemePreference = readStartupThemePreference();
  if (startupThemePreference) {
    void updateDesktopWindowTheme(
      desktopWindowThemeOverride(startupThemePreference),
    ).catch((error: unknown) => {
      clientLogger.warn("Cached desktop window theme could not be restored", {
        ...operationalErrorMetadata(error),
        event: "window.theme.startup.failed",
        operation: "restore-theme",
        reasonCode: "native-window-error",
        status: "failed",
        subsystem: "desktop-window",
      });
    });
  }
  if (isSyntheticBuildProgressWindow(window.location.search)) {
    const [, { SyntheticBuildProgressWindow }] = await Promise.all([
      desktopQuitReady,
      import("@/components/settings/synthetic-build-progress-window"),
    ]);
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <TooltipProvider>
          <SyntheticBuildProgressWindow />
        </TooltipProvider>
      </StrictMode>,
    );
    return;
  }
  // Legacy file links (including old broker launch IDs) use authenticated
  // startup. Their project/Explorer/path route is imported into ownership by
  // ExplorerFilePopout; a launch token is not resource authority.
  const standaloneChatFileTarget = parseDesktopStandaloneChatFileTarget(
    window.location.search,
  );
  const tauriRuntime = "__TAURI_INTERNALS__" in window;
  clientLogger.info("Cantrip client boot started", {
    event: "client.boot.started",
    operation: "boot",
    runtime: tauriRuntime ? "tauri" : "browser",
    subsystem: "bootstrap",
  });
  if (tauriRuntime) {
    void import("@tauri-apps/api/app")
      .then(async ({ getVersion }) => {
        clientLogger.info("Cantrip desktop runtime identified", {
          event: "client.runtime.identified",
          operation: "identify-runtime",
          runtime: "tauri",
          subsystem: "bootstrap",
          version: await getVersion(),
        });
      })
      .catch(() => {
        clientLogger.warn("Cantrip desktop version could not be resolved", {
          event: "client.runtime.identification.failed",
          operation: "identify-runtime",
          reasonCode: "version-unavailable",
          runtime: "tauri",
          subsystem: "bootstrap",
        });
      });
  }
  const connectionsStartedAt = performance.now();
  const connectionsReady = import("@/lib/server-connections").then(
    async ({ initializeServerConnections }) => {
      await initializeServerConnections();
      performance.mark("cantrip.boot.server-state-ready");
      clientLogger.debug("Cantrip server state hydrated", {
        durationMs: Math.round(performance.now() - connectionsStartedAt),
        event: "client.boot.server-state-ready",
        operation: "hydrate",
        subsystem: "bootstrap",
      });
    },
  );
  const sessionModule = import("@/components/auth/application-session").then(
    (module) => {
      performance.mark("cantrip.boot.session-module-ready");
      return module;
    },
  );
  const standaloneFileModule = standaloneChatFileTarget
    ? import("@/components/chat/standalone-chat-files-panel")
    : null;
  const [, { ApplicationSession }, fileModule] = await Promise.all([
    connectionsReady,
    sessionModule,
    standaloneFileModule,
    desktopQuitReady,
  ]);
  let authenticatedContent: ReactNode;
  if (standaloneChatFileTarget && fileModule) {
    const { StandaloneChatFileWindow } = fileModule;
    authenticatedContent = (
      <StandaloneChatFileWindow
        chatId={standaloneChatFileTarget.chatId}
        path={standaloneChatFileTarget.path}
      />
    );
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <TooltipProvider>
        <ApplicationSession authenticatedContent={authenticatedContent} />
      </TooltipProvider>
    </StrictMode>,
  );
  requestAnimationFrame(() => {
    performance.mark("cantrip.boot.frame");
    clientLogger.info("Cantrip client shell rendered", {
      durationMs: Math.round(performance.now() - startedAt),
      event: "client.boot.rendered",
      operation: "boot",
      status: "ready",
      subsystem: "bootstrap",
    });
  });
}

void start().catch((error: unknown) => {
  clientLogger.fatal("Cantrip client boot failed", {
    ...operationalErrorMetadata(error),
    event: "client.boot.failed",
    operation: "boot",
    status: "failed",
    subsystem: "bootstrap",
  });
});
