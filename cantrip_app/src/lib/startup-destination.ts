import { appDestinationSchema, type AppDestination } from "@cantrip/protocol";
import {
  getClientSessionIdentitySnapshot,
  scopedClientStorageKey,
} from "@/lib/client-session";

const storageKey = "cantrip:startup-destination";

export function readStartupDestination(): AppDestination | null {
  if (!getClientSessionIdentitySnapshot()) return null;
  try {
    const value = window.localStorage.getItem(
      scopedClientStorageKey(storageKey),
    );
    const destination = appDestinationSchema.safeParse(
      value ? JSON.parse(value) : null,
    );
    return destination.success ? destination.data : null;
  } catch {
    return null;
  }
}

export function rememberStartupDestination(destination: AppDestination): void {
  if (!getClientSessionIdentitySnapshot()) return;
  try {
    window.localStorage.setItem(
      scopedClientStorageKey(storageKey),
      JSON.stringify(destination),
    );
  } catch {
    // Browser storage is optional. Server preferences remain the fallback.
  }
}

export function readStartupProjectChat(projectId: string): string | null {
  if (!getClientSessionIdentitySnapshot()) return null;
  try {
    return window.localStorage.getItem(
      scopedClientStorageKey(`${storageKey}:chat:${projectId}`),
    );
  } catch {
    return null;
  }
}

export function rememberStartupProjectChat(
  projectId: string,
  chatId: string,
): void {
  if (!getClientSessionIdentitySnapshot()) return;
  try {
    window.localStorage.setItem(
      scopedClientStorageKey(`${storageKey}:chat:${projectId}`),
      chatId,
    );
  } catch {
    // The project layout still retains the open chat.
  }
}
