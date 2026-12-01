import type {
  ExplorerDirectory,
  ExplorerEntry,
  ExplorerSummary,
  ProjectFolderSetupJobSummary,
  ProjectSummary,
  ProjectReplicaJobSummary,
} from "@cantrip/protocol";

import {
  ProjectSidebarFileTree,
  type ExplorerFileMutationAuthorization,
} from "@/components/sidebar/project-sidebar-file-tree";
import type { SidebarFileLocation } from "@/lib/os-file-placement";
import type { WorktreeDirectoryTarget } from "@/lib/api/files";
import type { SidebarFileImporter } from "./sidebar-file-drop";

export function ProjectChatList({
  filesVisible = true,
  fileExplorer,
  fileDirectoryTarget,
  resumedDirectory,
  onDirectoryObserved,
  getFileExplorer,
  onFileActionError,
  filePreviewPath,
  fileTreeError,
  fileGraphAvailable,
  fileTreeLoading,
  fileTreePinningPath,
  fileTreeWorkerId,
  fileTreeWorkerOnline,
  fileRevealLabel,
  overviewSelected,
  onFilePin,
  onFileCreateFolder,
  onFileCreateFile,
  onFileImport,
  onFileDelete,
  onFileOpenGraph,
  onFileOpenNative,
  onFileOpenNativeRoot,
  onFileOpenTerminal,
  onFilePreview,
  onFileOpenAs,
  onFileRename,
  onFileTreeRetry,
  onOpenProjectSettings,
  onRevealProject,
  onRemoveProject,
  onSelectProject,
  folderSetupJobs,
  projects,
  projectSetupJobs,
  projectRevealLabel,
  selectedProjectId,
}: {
  filesVisible?: boolean;
  onFileImport?: (
    explorer: ExplorerSummary,
    ...args: Parameters<SidebarFileImporter>
  ) => Promise<void>;
  fileExplorer: ExplorerSummary | null;
  fileDirectoryTarget?: WorktreeDirectoryTarget | null;
  resumedDirectory?: ExplorerDirectory;
  onDirectoryObserved?(value: {
    target: WorktreeDirectoryTarget;
    data: ExplorerDirectory;
  }): void;
  getFileExplorer?(): Promise<ExplorerSummary>;
  onFileActionError?(error: unknown): void;
  filePreviewPath: string | null;
  fileTreeError?: string | null;
  fileGraphAvailable: boolean;
  fileTreeLoading: boolean;
  fileTreePinningPath?: string | null;
  fileTreeWorkerId: string | null;
  fileTreeWorkerOnline: boolean;
  fileRevealLabel?: string;
  overviewSelected: boolean;
  onFilePin(explorer: SidebarFileLocation, entry: ExplorerEntry): void;
  onFileCreateFolder(
    explorer: ExplorerSummary,
    parentPath: string,
    authorization: ExplorerFileMutationAuthorization,
  ): Promise<ExplorerEntry>;
  onFileCreateFile(
    explorer: ExplorerSummary,
    parentPath: string,
    name: string,
    authorization: ExplorerFileMutationAuthorization,
  ): Promise<ExplorerEntry>;
  onFileDelete(
    explorer: ExplorerSummary,
    entry: ExplorerEntry,
    authorization: ExplorerFileMutationAuthorization,
  ): Promise<void>;
  onFileOpenGraph(explorer: ExplorerSummary, entry: ExplorerEntry): void;
  onFileOpenNative(
    explorer: SidebarFileLocation,
    entry: ExplorerEntry,
    localFolder: boolean,
  ): void;
  onFileOpenNativeRoot(
    explorer: SidebarFileLocation,
    localFolder: boolean,
  ): void;
  onFileOpenTerminal(explorer: SidebarFileLocation, entry: ExplorerEntry): void;
  onFilePreview(explorer: SidebarFileLocation, entry: ExplorerEntry): void;
  onFileOpenAs?(
    explorer: SidebarFileLocation,
    entry: ExplorerEntry,
    viewer: string | null,
  ): void;
  onFileRename(
    explorer: ExplorerSummary,
    entry: ExplorerEntry,
    name: string,
    authorization: ExplorerFileMutationAuthorization,
  ): Promise<void>;
  onFileTreeRetry?(): void;
  onOpenProjectSettings(projectId: string): void;
  onRevealProject?: (
    project: ProjectSummary,
    localFolder: boolean,
  ) => Promise<void>;
  onRemoveProject(projectId: string, deleteLocalFiles: boolean): Promise<void>;
  onSelectProject(projectId: string): void;
  folderSetupJobs: ReadonlyMap<string, ProjectFolderSetupJobSummary>;
  projects: ProjectSummary[];
  projectSetupJobs: ReadonlyMap<string, ProjectReplicaJobSummary>;
  projectRevealLabel?: string;
  selectedProjectId: string | null;
}) {
  const actionsAvailable = Boolean(
    fileExplorer || (fileDirectoryTarget && getFileExplorer),
  );
  const location: SidebarFileLocation | null = fileDirectoryTarget
    ? { ...fileDirectoryTarget, activeWorkerId: fileDirectoryTarget.workerId }
    : fileExplorer;
  const resolveExplorer = async () => {
    if (fileDirectoryTarget && getFileExplorer) return getFileExplorer();
    if (fileExplorer) return fileExplorer;
    throw new Error("The project file explorer is unavailable.");
  };
  const runFileAction = (action: (explorer: ExplorerSummary) => void) => {
    void resolveExplorer()
      .then(action)
      .catch(onFileActionError ?? (() => undefined));
  };
  return (
    <>
      <div className="contents">
        {projects.map((project) => {
          const active = project.id === selectedProjectId;
          if (!active) return null;
          return (
            <div key={project.id} className="flex min-h-full flex-col">
              {active ? (
                <div className="flex min-h-8 flex-1 flex-col rounded-md transition-colors">
                  <ProjectSidebarFileTree
                    visible={filesVisible}
                    activePath={filePreviewPath}
                    error={fileTreeError}
                    explorer={fileExplorer}
                    loading={fileTreeLoading}
                    directoryTarget={fileDirectoryTarget}
                    resumedDirectory={resumedDirectory}
                    onDirectoryObserved={onDirectoryObserved}
                    onImportFiles={
                      actionsAvailable && onFileImport
                        ? async (...args) =>
                            onFileImport(await resolveExplorer(), ...args)
                        : undefined
                    }
                    onCreateFile={async (parentPath, name, authorization) =>
                      onFileCreateFile(
                        await resolveExplorer(),
                        parentPath,
                        name,
                        authorization,
                      )
                    }
                    onCreateFolder={async (parentPath, authorization) =>
                      onFileCreateFolder(
                        await resolveExplorer(),
                        parentPath,
                        authorization,
                      )
                    }
                    onDelete={async (entry, authorization) =>
                      onFileDelete(
                        await resolveExplorer(),
                        entry,
                        authorization,
                      )
                    }
                    onOpenGraph={
                      fileGraphAvailable && actionsAvailable
                        ? (entry) =>
                            runFileAction((explorer) =>
                              onFileOpenGraph(explorer, entry),
                            )
                        : undefined
                    }
                    onOpenNative={
                      fileRevealLabel && location
                        ? (entry, localFolder) =>
                            onFileOpenNative(location, entry, localFolder)
                        : undefined
                    }
                    onOpenNativeRoot={
                      fileRevealLabel && location
                        ? (localFolder) =>
                            onFileOpenNativeRoot(location, localFolder)
                        : undefined
                    }
                    onOpenTerminal={
                      location
                        ? (entry) => onFileOpenTerminal(location, entry)
                        : undefined
                    }
                    onPin={(entry) => {
                      if (location) onFilePin(location, entry);
                    }}
                    onOpenAs={
                      onFileOpenAs && location
                        ? (entry, viewer) =>
                            onFileOpenAs(location, entry, viewer)
                        : undefined
                    }
                    onPreview={(entry) => {
                      if (location) onFilePreview(location, entry);
                    }}
                    onRename={async (entry, name, authorization) =>
                      onFileRename(
                        await resolveExplorer(),
                        entry,
                        name,
                        authorization,
                      )
                    }
                    onRetry={onFileTreeRetry}
                    pinningPath={fileTreePinningPath}
                    revealLabel={fileRevealLabel}
                    workerId={fileTreeWorkerId}
                    workerOnline={fileTreeWorkerOnline}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}
