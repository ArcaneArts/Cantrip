import {
  useCallback,
  useEffect,
  useRef,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { workspacePaneViews } from "@cantrip/protocol";
import type { AppLiveClientStatus, AppLiveEvent } from "@/lib/app-live-client";
import { useAppLiveEvent, useAppLiveStatus } from "@/lib/app-live-react";
import { bootstrapWorkspace } from "@/lib/workspace-bootstrap";
import {
  getClientSessionIdentitySnapshot,
  onClientSessionIdentityChanged,
} from "@/lib/client-session";
import {
  emptyWorkspaceSelection,
  type WorkspaceSelection,
} from "@/lib/workspace-selection";
import type { WorkspacePresentationState } from "@/lib/workspace-presentation-store";

type Connection = Awaited<ReturnType<typeof bootstrapWorkspace>>;
const emptyPresentation: WorkspacePresentationState = {
  presentation: null,
  loadingLabels: false,
  error: null,
};
const subscribeSession = (listener: () => void) =>
  onClientSessionIdentityChanged(listener);
const sessionKey = () => JSON.stringify(getClientSessionIdentitySnapshot());
const noSubscription = () => () => {};
const emptySnapshot = () => emptyPresentation;
const noController = () => null;
export const WORKSPACE_REFRESH_INTERVAL_MS = 5_000;

/** Owns exactly one project/window/session connection. Selection is only a seed
 * observation; changing tabs or responsive layout must not reconnect ownership. */
export function useWorkspaceConnection(
  projectId: string | null,
  selection: WorkspaceSelection,
  {
    nativeWindowId,
    connect = bootstrapWorkspace,
    supportsLiveUpdates = false,
  }: {
    nativeWindowId?: string;
    connect?: typeof bootstrapWorkspace;
    supportsLiveUpdates?: boolean;
  } = {},
) {
  const identity = useSyncExternalStore(
    subscribeSession,
    sessionKey,
    sessionKey,
  );
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([projectId, nativeWindowId, identity, attempt]);
  const activeKey = useRef(key);
  activeKey.current = key;
  const seedSelection = useRef(selection);
  seedSelection.current = selection;
  const [state, setState] = useState<{
    key: string;
    connection?: Connection;
    error?: unknown;
  }>({ key });
  useEffect(() => {
    let cancelled = false;
    let connection: Connection | undefined;
    setState({ key });
    if (projectId && identity !== "null") {
      void connect(projectId, seedSelection.current, nativeWindowId).then(
        (result) => {
          if (cancelled || sessionKey() !== identity) {
            result.dispose();
            return;
          }
          connection = result;
          setState({ key, connection: result });
        },
        (error: unknown) => {
          if (!cancelled && sessionKey() === identity) setState({ key, error });
        },
      );
    }
    return () => {
      cancelled = true;
      connection?.dispose();
    };
  }, [key, projectId, nativeWindowId, identity, connect]);
  // Do not expose the old connection for one render while effect cleanup waits.
  const current = state.key === key ? state : undefined;
  const connection = current?.connection;
  const presentation = useSyncExternalStore(
    connection?.presentation.subscribe ?? noSubscription,
    connection?.presentation.getSnapshot ?? emptySnapshot,
    connection?.presentation.getSnapshot ?? emptySnapshot,
  );
  const controllerState = useSyncExternalStore(
    connection?.controller.subscribe ?? noSubscription,
    connection?.controller.getSnapshot ?? noController,
    connection?.controller.getSnapshot ?? noController,
  );
  const refresh = useCallback(() => {
    if (activeKey.current !== key || sessionKey() !== identity) return;
    void connection?.controller.refresh().catch(() => {
      // Read errors leave the last authoritative layout available.
    });
  }, [connection, identity, key]);
  const receiveLiveStatus = useCallback(
    (status: AppLiveClientStatus) => {
      // This also runs after a replay or snapshot recovery, even if React batches
      // the intermediate status with the transition back to live.
      if (supportsLiveUpdates && status === "live") refresh();
    },
    [refresh, supportsLiveUpdates],
  );
  const liveStatus = useAppLiveStatus(receiveLiveStatus);
  const poll =
    !supportsLiveUpdates ||
    liveStatus !== "live" ||
    Boolean(controllerState?.refreshError);
  const receiveLiveUpdate = useCallback(
    (event: AppLiveEvent) => {
      if (
        !supportsLiveUpdates ||
        !connection ||
        activeKey.current !== key ||
        sessionKey() !== identity ||
        event.resource !== "project-tab-layout"
      )
        return;
      const layout = connection.controller.getSnapshot().authoritative;
      if (
        event.scope.kind === "project" &&
        event.scope.projectId === projectId
      ) {
        if (event.payload?.kind !== "workspace-ownership") {
          refresh();
        } else if (event.entityId === layout.id && event.revision !== null) {
          void connection.controller
            .refreshToRevision(event.revision)
            .catch(() => {
              // A failed read returns the connection to the fallback interval.
            });
        }
      } else if (
        event.scope.kind === "current-user" &&
        event.entityId !== null &&
        layout.windows.some((window) =>
          window.panes.some((pane) =>
            workspacePaneViews(pane).some(
              ({ resource }) =>
                resource.kind === "entity" &&
                resource.resourceId === event.entityId,
            ),
          ),
        )
      ) {
        // Removing an open resource can revise ownership without a layout command.
        refresh();
      }
    },
    [connection, identity, key, projectId, refresh, supportsLiveUpdates],
  );
  useAppLiveEvent(receiveLiveUpdate);
  useEffect(() => {
    if (!connection || controllerState?.disposed) return;
    const timer = poll
      ? setInterval(refresh, WORKSPACE_REFRESH_INTERVAL_MS)
      : null;
    if (typeof window !== "undefined") {
      window.addEventListener("focus", refresh);
      window.addEventListener("online", refresh);
    }
    return () => {
      if (timer !== null) clearInterval(timer);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", refresh);
        window.removeEventListener("online", refresh);
      }
    };
  }, [connection, controllerState?.disposed, poll, refresh]);
  const workspaceSelection = useMemo(
    () =>
      presentation.presentation?.selection ??
      emptyWorkspaceSelection(projectId),
    [presentation.presentation, projectId],
  );
  const setSelection = useCallback(
    (
      update:
        | WorkspaceSelection
        | ((current: WorkspaceSelection) => WorkspaceSelection),
    ) => {
      // Event handlers can outlive a render or be retained by native listeners.
      // Fence before executing functional updates, not only before transport.
      if (activeKey.current !== key || sessionKey() !== identity)
        return Promise.reject(
          new Error("Workspace selection context changed."),
        );
      if (!connection)
        return Promise.reject(new Error("Workspace connection is not ready."));
      return connection.controller.updateSelection(update);
    },
    [connection, identity, key],
  );
  const retry = useCallback(() => {
    if (activeKey.current !== key || sessionKey() !== identity) return;
    if (connection && !connection.controller.getSnapshot().disposed) {
      // Preserve uncertain sent operations and their idempotency IDs.
      connection.controller.retry();
      connection.presentation.retryLabels();
      void connection.controller.refresh().catch(() => {});
    } else setAttempt((value) => value + 1);
  }, [connection, identity, key]);
  const retryCommand = useCallback(() => {
    if (activeKey.current !== key || sessionKey() !== identity) return;
    connection?.controller.retry();
  }, [connection, identity, key]);
  const retryLabels = useCallback(() => {
    if (activeKey.current !== key || sessionKey() !== identity) return;
    connection?.presentation.retryLabels();
  }, [connection, identity, key]);
  return {
    connection,
    presentation,
    controllerState,
    workspaceSelection,
    setSelection,
    error: current?.error ?? null,
    loading: Boolean(
      projectId && identity !== "null" && !connection && !current?.error,
    ),
    retry,
    refresh,
    retryCommand,
    retryLabels,
  };
}
