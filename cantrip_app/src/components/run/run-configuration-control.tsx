import { linuxRunDefinitionApi } from "@/lib/run-definition-source";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { WorkerSummary } from "@cantrip/protocol";
import type { RunConfigurationRuntime } from "@cantrip/protocol/run-configuration-runtime";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Boxes,
  Coffee,
  Check,
  ChevronDown,
  CircleAlert,
  FileCode2,
  GitBranch,
  ListVideo,
  Loader2,
  MoreHorizontal,
  Package,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Smartphone,
  Square,
  SquareTerminal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { RunConfigurationCatalogEditor } from "./run-configuration-catalog-editor";
import {
  buildRunConfigurationCatalogModel,
  reconcileCatalogSelection,
  runConfigurationCatalogKey,
  type RunConfigurationCatalog,
  type CatalogRunConfigurationItem,
} from "@/lib/run-configuration-catalog";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineAlert } from "@/components/ui/inline-alert";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipButton,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  StyledDropdownMenuContent,
  StyledDropdownMenuItem,
} from "@/components/ui/styled-menu";
import {
  operateRunConfigurationRuntime,
  deleteRunConfiguration,
  type RunConfigurationListInventory,
} from "@/lib/run-configuration-api";
import {
  runConfigurationPrimaryOperation,
  type RunConfigurationTargetControl,
  type RunConfigurationWorktree,
} from "@/lib/run-configuration-control-model";
import {
  readRunConfigurationSelection,
  writeRunConfigurationSelection,
} from "@/lib/run-configuration-selection";
import { scopedClientStorageKey } from "@/lib/client-session";
import { runConfigurationRuntimeIsActive } from "@/lib/run-terminal-model";
import { cn } from "@/lib/utils";

type LifecycleInput = {
  item: CatalogRunConfigurationItem;
  operation: "start" | "restart" | "stop";
  target: RunConfigurationTargetControl;
};

function ProviderIcon({ provider }: { provider?: string | null }) {
  if (provider === "dart") {
    return <FileCode2 className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (provider === "flutter") {
    return <Smartphone className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (provider === "java") {
    return <Coffee className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (provider === "rust") {
    return <Boxes className="size-4 shrink-0 text-muted-foreground" />;
  }
  return provider === "node" ? (
    <Package className="size-4 shrink-0 text-muted-foreground" />
  ) : (
    <SquareTerminal className="size-4 shrink-0 text-muted-foreground" />
  );
}

function LifecycleButtons({
  compact = false,
  disabled,
  disabledReason,
  pending,
  runtime,
  stopDisabled = disabled,
  stopDisabledReason = disabledReason,
  onOperate,
}: {
  compact?: boolean;
  disabled: boolean;
  disabledReason?: string | null;
  pending: boolean;
  runtime: RunConfigurationRuntime | null | undefined;
  stopDisabled?: boolean;
  stopDisabledReason?: string | null;
  onOperate(operation: "start" | "restart" | "stop"): void;
}) {
  const [tooltipsSuppressed, setTooltipsSuppressed] = useState(false);
  const uncertain = Boolean(runtime?.osDefinition && runtime.state === "lost");
  const active = runConfigurationRuntimeIsActive(runtime) || uncertain;
  const stopping = runtime?.state === "stopping";
  const operate = (operation: "start" | "restart" | "stop") => {
    setTooltipsSuppressed(true);
    onOperate(operation);
  };
  const lifecycleGroupProps = {
    className: "flex shrink-0 items-center",
    onFocusCapture: () => setTooltipsSuppressed(false),
    onPointerLeave: () => setTooltipsSuppressed(false),
  };
  if (!active) {
    return (
      <span {...lifecycleGroupProps}>
        <TooltipButton
          aria-label="Run"
          className={cn(
            "grid shrink-0 place-items-center rounded text-emerald-600 hover:bg-emerald-500/10 disabled:pointer-events-none disabled:opacity-40 dark:text-emerald-400",
            compact ? "size-7" : "size-8",
          )}
          disabled={disabled || pending}
          onClick={(event) => {
            event.stopPropagation();
            operate("start");
          }}
          size="icon"
          tooltip={disabledReason ?? "Run"}
          tooltipDisabled={tooltipsSuppressed}
          type="button"
          variant="ghost"
        >
          {pending ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Play className="size-4 fill-current" />
          )}
        </TooltipButton>
      </span>
    );
  }
  return (
    <span {...lifecycleGroupProps}>
      <TooltipButton
        aria-label="Restart"
        className={cn(
          "grid place-items-center rounded text-emerald-600 hover:bg-emerald-500/10 disabled:pointer-events-none disabled:opacity-40 dark:text-emerald-400",
          compact ? "size-7" : "size-8",
        )}
        disabled={disabled || pending || stopping || uncertain}
        onClick={(event) => {
          event.stopPropagation();
          operate("restart");
        }}
        size="icon"
        tooltip={disabledReason ?? "Restart"}
        tooltipDisabled={tooltipsSuppressed}
        type="button"
        variant="ghost"
      >
        {pending && !stopping ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <RotateCw className="size-4" />
        )}
      </TooltipButton>
      <TooltipButton
        aria-label="Stop"
        className={cn(
          "grid place-items-center rounded text-red-600 hover:bg-red-500/10 disabled:pointer-events-none disabled:opacity-40 dark:text-red-400",
          compact ? "size-7" : "size-8",
        )}
        disabled={
          stopDisabled || pending || (stopping && !runtime?.osDefinition)
        }
        onClick={(event) => {
          event.stopPropagation();
          operate("stop");
        }}
        size="icon"
        tooltip={stopDisabledReason ?? "Stop"}
        tooltipDisabled={tooltipsSuppressed}
        type="button"
        variant="ghost"
      >
        {stopping ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Square className="size-3.5 fill-current" />
        )}
      </TooltipButton>
    </span>
  );
}

export function RunConfigurationControl({
  compact = false,
  additionalCatalogs = [],
  editorConfigurationId,
  error,
  inventory,
  loading,
  projectId,
  renderEditor = true,
  runtimes,
  workers,
  worktrees,
  onEditorConfigurationChange,
  onFocusTerminal,
  onPickerOpenChange,
}: {
  compact?: boolean;
  additionalCatalogs?: readonly RunConfigurationCatalog[];
  editorConfigurationId: string | "new" | null;
  error?: string | null;
  inventory: RunConfigurationListInventory | null | undefined;
  loading: boolean;
  projectId: string;
  renderEditor?: boolean;
  runtimes: readonly RunConfigurationRuntime[];
  workers: readonly WorkerSummary[];
  worktrees: readonly RunConfigurationWorktree[];
  onEditorConfigurationChange(configurationId: string | "new" | null): void;
  onFocusTerminal(terminalId: string): void;
  onPickerOpenChange?(open: boolean): void;
}) {
  const queryClient = useQueryClient();
  const selectionScopeId = projectId;
  const catalogs: RunConfigurationCatalog[] = useMemo(
    () => [
      {
        key: "host",
        label: "Host",
        inventory,
        runtimes,
        worktrees,
        available: true,
        loading,
        error,
      },
      ...additionalCatalogs,
    ],
    [inventory, runtimes, worktrees, loading, error, additionalCatalogs],
  );
  const model = useMemo(
    () => buildRunConfigurationCatalogModel(catalogs, workers),
    [catalogs, workers],
  );
  const inventoryReady = catalogs.some((catalog) => catalog.inventory != null);
  const [menuOpen, setMenuOpenState] = useState(false);
  const setMenuOpen = (open: boolean) => {
    setMenuOpenState(open);
    onPickerOpenChange?.(open);
  };
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const preferred = readRunConfigurationSelection(
      selectionScopeId,
      scopedClientStorageKey,
    );
    return inventoryReady
      ? reconcileCatalogSelection(
          preferred,
          model.configurations.map(({ id }) => id),
        )
      : preferred;
  });
  const [worktreeConfigurationId, setWorktreeConfigurationId] = useState<
    string | null
  >(null);
  const [deleteConfigurationId, setDeleteConfigurationId] = useState<
    string | null
  >(null);

  const ids = model.configurations.map(({ id }) => id);
  const idsKey = ids.join("\0");
  const selectionProjectRef = useRef(selectionScopeId);
  useEffect(() => {
    if (!inventoryReady) return;
    const projectChanged = selectionProjectRef.current !== selectionScopeId;
    const preferred = projectChanged
      ? readRunConfigurationSelection(selectionScopeId, scopedClientStorageKey)
      : selectedId;
    selectionProjectRef.current = selectionScopeId;
    const reconciled = reconcileCatalogSelection(preferred, ids);
    if (reconciled !== selectedId) setSelectedId(reconciled);
    writeRunConfigurationSelection(
      selectionScopeId,
      reconciled,
      scopedClientStorageKey,
    );
    // The joined identity list is the stable inventory dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, inventoryReady, selectionScopeId, selectedId]);

  const selected =
    model.configurations.find(({ id }) => id === selectedId) ?? null;
  const worktreeItem =
    model.configurations.find(({ id }) => id === worktreeConfigurationId) ??
    null;
  const deleteItem =
    model.configurations.find(({ id }) => id === deleteConfigurationId) ?? null;

  const refreshConfigurations = () =>
    queryClient.invalidateQueries({
      queryKey: ["run-configurations", projectId],
    });
  const refresh = async () => {
    await Promise.all([
      refreshConfigurations(),
      queryClient.invalidateQueries({
        queryKey: ["run-configuration-runtimes", projectId],
      }),
      queryClient.invalidateQueries({ queryKey: ["terminals", projectId] }),
      queryClient.invalidateQueries({
        queryKey: ["project-tab-layout", projectId],
      }),
    ]);
  };
  const lifecycle = useMutation({
    mutationFn: ({ item, operation, target }: LifecycleInput) =>
      operateRunConfigurationRuntime({
        operation,
        projectId,
        configurationId: item.configurationId,
        ...(item.catalog.selection
          ? {
              osSource:
                operation === "stop" && target.runtime
                  ? { kind: "runtime" as const, runtimeId: target.runtime.id }
                  : item.catalog.selection,
            }
          : {}),
        targetWorktreeId: target.worktree.isPrimary ? null : target.worktree.id,
      }),
    onSuccess: async (result, { operation, item, target }) => {
      if (result.runtime) {
        const title = target.worktree.isPrimary
          ? item.name
          : `${item.name} · ${target.label}`;
        queryClient.setQueryData<Record<string, string>>(
          ["run-terminal-titles", projectId],
          (current = {}) => ({ ...current, [result.runtime!.id]: title }),
        );
        queryClient.setQueryData<RunConfigurationRuntime[]>(
          item.catalog.key === "host"
            ? ["run-configuration-runtimes", projectId]
            : ["run-configuration-runtimes", projectId, item.catalog.key],
          (current = []) => [
            ...current.filter(({ id }) => id !== result.runtime!.id),
            result.runtime!,
          ],
        );
      }
      if (operation !== "stop" && result.runtime?.terminalId)
        onFocusTerminal(result.runtime.terminalId);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: async (item: CatalogRunConfigurationItem) => {
      const remove = item.catalog.binding
        ? linuxRunDefinitionApi(item.catalog.binding).deleteRunConfiguration
        : deleteRunConfiguration;
      const result = await remove(
        projectId,
        item.configurationId,
        item.revision,
      );
      if (result.outcome === "revision-mismatch") {
        throw new Error(
          "The shared configuration changed. Reload and confirm deletion again.",
        );
      }
      if (result.outcome === "not-found") {
        throw new Error("The shared configuration was already deleted.");
      }
      return result;
    },
    onSuccess: async (_result, item) => {
      // A confirmed deletion is distinct from an unavailable captured epoch.
      // Remove only this definition's cache entry and select a remaining row.
      queryClient.setQueryData<RunConfigurationListInventory>(
        item.catalog.key === "host"
          ? ["run-configurations", projectId]
          : ["run-configurations", projectId, item.catalog.key],
        (current) =>
          current
            ? {
                ...current,
                entries: current.entries.filter(
                  (entry) => entry.id !== item.configurationId,
                ),
                validations: current.validations.filter(
                  (entry) => entry.configurationId !== item.configurationId,
                ),
              }
            : current,
      );
      setDeleteConfigurationId(null);
      await refresh();
      setSelectedId((current) =>
        current === item.id
          ? (model.configurations.find(
              (candidate) =>
                candidate.id !== item.id && candidate.catalog.available,
            )?.id ?? null)
          : current,
      );
    },
  });
  const operate = (
    item: CatalogRunConfigurationItem,
    target: RunConfigurationTargetControl | null,
    operation: LifecycleInput["operation"],
  ) => {
    if (!target) return;
    setSelectedId(item.id);
    lifecycle.mutate({ item, operation, target });
  };
  const selectAndRunPrimary = (item: CatalogRunConfigurationItem) => {
    setSelectedId(item.id);
    setMenuOpen(false);
    if (item.primary?.available) {
      operate(item, item.primary, runConfigurationPrimaryOperation(item));
    }
  };
  const pendingFor = (
    item: CatalogRunConfigurationItem,
    target: RunConfigurationTargetControl | null,
  ) =>
    lifecycle.isPending &&
    lifecycle.variables.item.id === item.id &&
    lifecycle.variables.target.worktree.id === target?.worktree.id;
  const filteredWorktrees =
    worktreeItem?.targets.filter(({ worktree }) => !worktree.isPrimary) ?? [];
  const emptyRepository =
    model.configurations.length === 0 &&
    model.invalidConfigurations.length === 0 &&
    !error;

  const selectorContent = (
    <>
      {loading ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : selected ? (
        <ProviderIcon provider={selected.provider} />
      ) : (
        <ListVideo className="size-4" />
      )}
      <span className={cn("truncate", compact && "max-[28rem]:sr-only")}>
        {selected?.name ??
          (selectedId?.startsWith("linux:")
            ? "Run configuration unavailable"
            : "Run Configurations")}
      </span>
      {selected?.catalog.binding ? (
        <span
          className={cn(
            "truncate text-xs text-muted-foreground",
            compact && "max-[28rem]:sr-only",
          )}
        >
          CantripOS
        </span>
      ) : null}
      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
    </>
  );

  return (
    <div
      className="flex min-w-0 items-center gap-0.5"
      data-run-configuration-control="true"
    >
      <LifecycleButtons
        compact
        disabled={!selected?.primary?.available}
        disabledReason={
          selected?.primary?.reason ??
          (loading
            ? "Run configurations are loading."
            : "Choose a Run configuration to run.")
        }
        pending={selected ? pendingFor(selected, selected.primary) : false}
        runtime={selected?.primary?.runtime}
        stopDisabled={!selected?.primary?.stopAvailable}
        stopDisabledReason={selected?.primary?.stopReason}
        onOperate={(operation) => {
          if (selected) operate(selected, selected.primary, operation);
        }}
      />
      <Popover
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuOpen(open);
          if (open) void refreshConfigurations();
          if (!open) setSearch("");
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex min-w-0 shrink-0">
              <PopoverTrigger asChild>
                <Button
                  className={cn(
                    "min-w-0 justify-between px-2",
                    compact ? "max-w-36" : "max-w-64",
                  )}
                  size="sm"
                  variant="ghost"
                >
                  {selectorContent}
                </Button>
              </PopoverTrigger>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {selected
              ? `${selected.name} · ${selected.targetLabel}`
              : "Run Configurations"}
          </TooltipContent>
        </Tooltip>
        <PopoverContent
          align="end"
          className="w-[min(34rem,calc(100vw-1rem))] p-0"
        >
          <Command shouldFilter>
            <div className="flex items-center border-b pr-1">
              <div className="min-w-0 flex-1">
                <CommandInput
                  placeholder="Search Run configurations…"
                  value={search}
                  onValueChange={setSearch}
                />
              </div>
              <TooltipButton
                aria-label="New Run configuration"
                onClick={() => {
                  setMenuOpen(false);
                  onEditorConfigurationChange("new");
                }}
                size="icon"
                tooltip="New Run configuration"
                variant="ghost"
              >
                <Plus className="size-4" />
              </TooltipButton>
            </div>
            <CommandList className="max-h-[28rem]">
              <CommandEmpty>
                {loading
                  ? "Loading Run configurations…"
                  : emptyRepository
                    ? "No Run configurations yet."
                    : "No matching Run configurations."}
              </CommandEmpty>
              <CommandGroup heading="Run configurations">
                {model.configurations.map((item) => (
                  <div className="py-0.5" key={item.id}>
                    <CommandItem
                      className="min-h-12 px-1"
                      onSelect={() => selectAndRunPrimary(item)}
                      value={item.searchValue}
                    >
                      <LifecycleButtons
                        disabled={!item.primary?.available}
                        disabledReason={
                          item.primary?.reason ??
                          "Primary worktree unavailable."
                        }
                        pending={pendingFor(item, item.primary)}
                        runtime={item.primary?.runtime}
                        stopDisabled={!item.primary?.stopAvailable}
                        stopDisabledReason={item.primary?.stopReason}
                        onOperate={(operation) =>
                          operate(item, item.primary, operation)
                        }
                      />
                      <ProviderIcon provider={item.provider} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium">
                            {item.name}
                          </span>
                          {item.catalog.binding ? (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {item.catalog.label}
                            </span>
                          ) : null}
                          {item.id === selectedId ? (
                            <Check className="size-3.5 shrink-0" />
                          ) : null}
                        </div>
                        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="capitalize">{item.provider}</span>
                          <span>·</span>
                          <span>
                            {item.primary?.reason ??
                              item.primary?.runtime?.state ??
                              (item.primary
                                ? "Primary idle"
                                : "Primary worktree unavailable")}
                          </span>
                          {item.activeAlternates.length ? (
                            <>
                              <span>·</span>
                              <span>
                                {item.activeAlternates.length} alternate active
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger asChild>
                          <button
                            aria-label={`More options for ${item.name}`}
                            className="grid size-8 shrink-0 place-items-center rounded hover:bg-muted"
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                            type="button"
                          >
                            <MoreHorizontal className="size-4" />
                          </button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <StyledDropdownMenuContent
                            align="end"
                            className="z-[70]"
                            // Portal events still bubble through the selectable Run row.
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                            sideOffset={4}
                          >
                            <StyledDropdownMenuItem
                              disabled={
                                !item.targets.some(
                                  ({ worktree }) => !worktree.isPrimary,
                                )
                              }
                              onSelect={() => {
                                setMenuOpen(false);
                                setWorktreeConfigurationId(item.id);
                              }}
                            >
                              <GitBranch className="size-4" /> Run in Worktree…
                            </StyledDropdownMenuItem>
                            <StyledDropdownMenuItem
                              onSelect={() => {
                                setMenuOpen(false);
                                onEditorConfigurationChange(item.id);
                              }}
                            >
                              <Pencil className="size-4" /> Edit
                            </StyledDropdownMenuItem>
                            <StyledDropdownMenuItem
                              disabled={!item.catalog.available}
                              className="text-destructive focus:text-destructive"
                              onSelect={() => {
                                setMenuOpen(false);
                                setDeleteConfigurationId(item.id);
                              }}
                            >
                              <Trash2 className="size-4" /> Delete
                            </StyledDropdownMenuItem>
                          </StyledDropdownMenuContent>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    </CommandItem>
                    {item.activeAlternates.map((target) => (
                      <CommandItem
                        className="ml-10 min-h-10 border-l pl-3"
                        key={target.worktree.id}
                        value={`${item.searchValue} ${target.label.toLocaleLowerCase()}`}
                        onSelect={() =>
                          target.runtime?.terminalId &&
                          onFocusTerminal(target.runtime.terminalId)
                        }
                      >
                        <LifecycleButtons
                          compact
                          disabled={!target.available}
                          disabledReason={target.reason}
                          pending={pendingFor(item, target)}
                          runtime={target.runtime}
                          stopDisabled={!target.stopAvailable}
                          stopDisabledReason={target.stopReason}
                          onOperate={(operation) =>
                            operate(item, target, operation)
                          }
                        />
                        <GitBranch className="size-3.5 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium">
                            {target.label}
                          </div>
                          <div className="text-[11px] capitalize text-muted-foreground">
                            {target.runtime?.state}
                          </div>
                        </div>
                      </CommandItem>
                    ))}
                  </div>
                ))}
              </CommandGroup>
              {model.invalidConfigurations.length ? (
                <CommandGroup heading="Needs attention">
                  {model.invalidConfigurations.map((item) => (
                    <CommandItem
                      disabled
                      key={item.relativePath}
                      value={item.searchValue}
                    >
                      <SquareTerminal className="size-4" />
                      <div className="min-w-0">
                        <div className="truncate text-sm">{item.label}</div>
                        <div className="truncate text-xs text-destructive">
                          {item.diagnostic}
                        </div>
                      </div>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </CommandList>
            {error || lifecycle.error ? (
              <InlineAlert className="m-2" tone="error">
                {error ?? lifecycle.error?.message}
              </InlineAlert>
            ) : null}
          </Command>
        </PopoverContent>
      </Popover>
      {error || lifecycle.error ? (
        <TooltipButton
          aria-label="Run configuration problem"
          className="grid size-7 shrink-0 place-items-center rounded text-destructive hover:bg-destructive/10"
          onClick={() => setMenuOpen(true)}
          size="icon"
          tooltip={error ?? lifecycle.error?.message}
          type="button"
          variant="ghost"
        >
          <CircleAlert className="size-4" />
        </TooltipButton>
      ) : null}

      {renderEditor && editorConfigurationId !== null ? (
        <RunConfigurationCatalogEditor
          key={editorConfigurationId}
          catalogs={catalogs}
          configurationKey={editorConfigurationId}
          projectId={projectId}
          onClose={() => onEditorConfigurationChange(null)}
          onSaved={(catalog, saved) => {
            queryClient.setQueryData<RunConfigurationListInventory>(
              catalog.key === "host"
                ? ["run-configurations", projectId]
                : ["run-configurations", projectId, catalog.key],
              (current) => ({
                directory: current?.directory ?? ".cantrip/run-configurations",
                diagnostics: current?.diagnostics ?? [],
                entries: [
                  ...(current?.entries ?? []).filter(
                    ({ id }) => id !== saved.id,
                  ),
                  saved,
                ],
                validations:
                  current?.validations.filter(
                    ({ configurationId }) => configurationId !== saved.id,
                  ) ?? [],
              }),
            );
            if (saved.id) {
              const key = runConfigurationCatalogKey(catalog.key, saved.id);
              setSelectedId(key);
              writeRunConfigurationSelection(
                selectionScopeId,
                key,
                scopedClientStorageKey,
              );
            }
            void refresh();
          }}
        />
      ) : null}
      <Dialog
        open={worktreeItem !== null}
        onOpenChange={(open) => {
          if (!open) setWorktreeConfigurationId(null);
        }}
      >
        <DialogContent className="max-w-lg p-0">
          <DialogHeader className="p-5 pb-0">
            <DialogTitle>Run {worktreeItem?.name} in Worktree</DialogTitle>
            <DialogDescription>
              Choose an exact alternate worktree. Running instances restart in
              place.
            </DialogDescription>
          </DialogHeader>
          <Command>
            <CommandInput placeholder="Search branches and worktrees…" />
            <CommandList className="max-h-80">
              <CommandEmpty>No alternate worktrees found.</CommandEmpty>
              <CommandGroup>
                {filteredWorktrees.map((target) => (
                  <CommandItem
                    disabled={!target.available}
                    key={target.worktree.id}
                    value={`${target.label} ${target.worktree.name}`}
                    onSelect={() => {
                      if (!worktreeItem) return;
                      operate(
                        worktreeItem,
                        target,
                        runConfigurationRuntimeIsActive(target.runtime)
                          ? "restart"
                          : "start",
                      );
                      setWorktreeConfigurationId(null);
                    }}
                  >
                    <GitBranch className="size-4" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{target.label}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {target.reason ?? target.worktree.displayPath}
                      </div>
                    </div>
                    {runConfigurationRuntimeIsActive(target.runtime) ? (
                      <span className="text-xs capitalize text-emerald-600">
                        {target.runtime?.state}
                      </span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        confirmLabel="Stop instances and delete"
        confirmPendingLabel="Deleting…"
        description={
          <>
            Delete <strong>{deleteItem?.name}</strong> from the shared project?
            Any active Primary or worktree instances will stop and their managed
            terminal tabs will close.
          </>
        }
        error={remove.error?.message}
        onConfirm={() => {
          if (deleteItem) remove.mutate(deleteItem);
        }}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteConfigurationId(null);
            remove.reset();
          }
        }}
        open={deleteItem !== null}
        pending={remove.isPending}
        title="Delete Run configuration?"
      />
    </div>
  );
}
