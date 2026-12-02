import type {
  ExplorerDirectory,
  ExplorerLastCommit,
  GitStatus,
} from "@cantrip/protocol";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { sortExplorerEntries } from "@/components/explorer/explorer-entry-metadata";
import { getExplorerDirectory, getExplorerDirectoryCommits } from "@/lib/api";
import {
  getWorktreeDirectory,
  type WorktreeDirectoryTarget,
} from "@/lib/api/files";
import { CantripApiError } from "@/lib/api-client";

// Live worktree notifications invalidate these queries immediately. Keep a
// bounded fallback for filesystems where recursive watching is unavailable.
const EXPLORER_DIRECTORY_STALE_TIME_MS = 30_000;

function sameDirectoryLocation(
  queryKey: readonly unknown[] | undefined,
  projectId: string,
  worktreeId: string,
  path: string,
  continuityKey: string,
): boolean {
  return Boolean(
    queryKey &&
    queryKey[0] === "explorer-directory" &&
    queryKey[1] === projectId &&
    queryKey[2] === worktreeId &&
    queryKey[4] === path &&
    queryKey[6] === continuityKey,
  );
}

export function useExplorerDirectory({
  directoryTarget,
  enabled,
  explorerId,
  gitStatus,
  path,
  resumedDirectory,
  preservePreviousDataKey,
  projectId,
  queryScope,
  worktreeId,
}: {
  directoryTarget?: WorktreeDirectoryTarget | null;
  enabled: boolean;
  explorerId: string;
  gitStatus: GitStatus | undefined;
  path: string;
  resumedDirectory?: ExplorerDirectory;
  preservePreviousDataKey?: string | null;
  projectId: string;
  queryScope: string;
  worktreeId: string;
}) {
  const directory = useQuery<ExplorerDirectory>({
    enabled,
    placeholderData:
      resumedDirectory ??
      (preservePreviousDataKey
        ? (previousData, previousQuery) =>
            sameDirectoryLocation(
              previousQuery?.queryKey,
              projectId,
              worktreeId,
              path,
              preservePreviousDataKey,
            )
              ? previousData
              : undefined
        : undefined),
    queryFn: ({ signal }) =>
      directoryTarget
        ? getWorktreeDirectory(directoryTarget, path, signal)
        : getExplorerDirectory(explorerId, path),
    queryKey: [
      "explorer-directory",
      projectId,
      worktreeId,
      explorerId,
      path,
      queryScope,
      ...(preservePreviousDataKey ? [preservePreviousDataKey] : []),
    ],
    // Directory reads are safe to retry while the worker channel recovers.
    // The application default excludes 503, which otherwise latches a brief
    // disconnect into a permanent sidebar error until the user clicks Retry.
    retry: (failureCount, error) =>
      failureCount < 3 &&
      (!(error instanceof CantripApiError) || error.status >= 500),
    staleTime: EXPLORER_DIRECTORY_STALE_TIME_MS,
  });
  const commits = useQuery({
    enabled:
      enabled &&
      !directoryTarget &&
      directory.isSuccess &&
      gitStatus !== undefined,
    queryFn: () => getExplorerDirectoryCommits(explorerId, path),
    queryKey: [
      "explorer-directory-commits",
      projectId,
      worktreeId,
      explorerId,
      path,
      gitStatus?.head,
      queryScope,
    ],
    retry: false,
    staleTime: EXPLORER_DIRECTORY_STALE_TIME_MS,
  });
  // React Query drops placeholder data once a refresh fails. A temporary
  // transport failure does not invalidate a verified resume snapshot.
  const cachedAfterFailure =
    resumedDirectory &&
    directory.error instanceof CantripApiError &&
    [502, 503, 504].includes(directory.error.status)
      ? resumedDirectory
      : undefined;
  const displayDirectory = directory.data ?? cachedAfterFailure;
  const showingCachedDirectory =
    Boolean(resumedDirectory && directory.isPlaceholderData) ||
    Boolean(!directory.data && cachedAfterFailure);
  const entries = useMemo(
    () => sortExplorerEntries(displayDirectory?.entries ?? []),
    [displayDirectory?.entries],
  );
  const commitByPath = useMemo<ReadonlyMap<string, ExplorerLastCommit | null>>(
    () =>
      new Map(
        (commits.data?.entries ?? []).map((entry) => [
          entry.path,
          entry.lastCommit,
        ]),
      ),
    [commits.data?.entries],
  );
  return { commitByPath, commits, directory, entries, showingCachedDirectory };
}
