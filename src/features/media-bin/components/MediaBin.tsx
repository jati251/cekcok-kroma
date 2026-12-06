import { useRef, useState } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  AlertCircle,
  Film,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  Music,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import {
  ACCEPT_MEDIA_STRING,
  generateDemoAssets,
  importMediaWithNativeDialog,
  ingestFiles,
  isTauriEnv,
} from "../../../engine/mediaLoader";
import { MediaAsset } from "../../../types/editor";

function formatShortDuration(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatResBadge(w: number, h: number): string | null {
  if (!w || !h) return null;
  const maxDim = Math.max(w, h);
  if (maxDim >= 3800) return "4K";
  if (maxDim >= 2500) return "2.5K";
  if (maxDim >= 1900) return "1080p";
  if (maxDim >= 1200) return "720p";
  return `${Math.min(w, h)}p`;
}

const ctxContentCls =
  "z-50 min-w-[180px] bg-[var(--panel-header)]/98 backdrop-blur-md border border-[var(--panel-border-strong)] rounded-lg p-1 shadow-2xl text-[11px] text-zinc-200 select-none";
const ctxItemCls =
  "flex items-center justify-between gap-3 px-2 py-1.5 rounded-[5px] outline-none cursor-pointer hover:bg-[var(--accent)] hover:text-white transition-colors";

type MediaFilter = "all" | "video" | "audio" | "image";

const DRAG_THRESHOLD_PX = 5;

export function MediaBin() {
  const assets = useEditorStore((s) => s.assets);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const removeAsset = useEditorStore((s) => s.removeAsset);
  const setDragPayload = useEditorStore((s) => s.setDragPayload);
  const setDragCursor = useEditorStore((s) => s.setDragCursor);
  const addAssetAtPlayhead = useEditorStore((s) => s.addAssetAtPlayhead);
  const appendAssetToTimeline = useEditorStore((s) => s.appendAssetToTimeline);
  const editorMode = useEditorStore((s) => s.editorMode);
  const lowResProxyMode = useEditorStore((s) => s.lowResProxyMode);
  const toggleLowResProxyMode = useEditorStore((s) => s.toggleLowResProxyMode);
  const upsertBackgroundTask = useEditorStore((s) => s.upsertBackgroundTask);
  const removeBackgroundTask = useEditorStore((s) => s.removeBackgroundTask);
  const showToast = useEditorStore((s) => s.showToast);

  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [filterKind, setFilterKind] = useState<MediaFilter>("all");
  const [query, setQuery] = useState("");
  const [isDragOver, setIsDragOver] = useState(false);
  const [isGeneratingDemo, setIsGeneratingDemo] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const placeAsset = (asset: MediaAsset) => {
    appendAssetToTimeline(asset);
    showToast(`Appended "${asset.name}" to timeline`);
  };

  const handleImportClick = async () => {
    if (isTauriEnv()) {
      const taskId = `import-dialog-${Date.now()}`;
      try {
        const loaded = await importMediaWithNativeDialog(
          (id, patch) => updateAsset(id, patch),
          (msg) => {
            setImportStatus(msg);
            if (msg) upsertBackgroundTask({ id: taskId, label: msg });
            else removeBackgroundTask(taskId);
          },
          lowResProxyMode
        );
        if (loaded && loaded.length > 0) {
          addAssets(loaded);
          if (editorMode === "easy") {
            for (const asset of loaded) appendAssetToTimeline(asset);
          }
          showToast(
            `Imported ${loaded.length} media file${loaded.length > 1 ? "s" : ""}${
              lowResProxyMode ? " (540p proxy)" : ""
            }`
          );
        }
      } finally {
        setImportStatus(null);
        removeBackgroundTask(taskId);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    const taskId = `import-files-${Date.now()}`;
    setImportStatus(`Importing ${files.length} file${files.length > 1 ? "s" : ""}...`);
    upsertBackgroundTask({
      id: taskId,
      label: `Importing ${files.length} file${files.length > 1 ? "s" : ""}...`,
    });
    try {
      const loaded = await ingestFiles(files, (id, patch) => updateAsset(id, patch));
      if (loaded.length > 0) {
        addAssets(loaded);
        if (editorMode === "easy") {
          for (const asset of loaded) appendAssetToTimeline(asset);
        }
        showToast(`Imported ${loaded.length} media file${loaded.length > 1 ? "s" : ""}`);
      } else {
        showToast("Unsupported file format");
      }
    } finally {
      setImportStatus(null);
      removeBackgroundTask(taskId);
    }
  };

  const handleLoadDemo = async () => {
    if (isGeneratingDemo) return;
    setIsGeneratingDemo(true);
    try {
      const demo = await generateDemoAssets((id, patch) => updateAsset(id, patch));
      if (demo.length > 0) {
        addAssets(demo);
        showToast("Loaded demo clips — double-click or drag to timeline");
      }
    } finally {
      setIsGeneratingDemo(false);
    }
  };

  const filteredAssets = assets.filter((a) => {
    const matchesKind = filterKind === "all" || a.kind === filterKind;
    const matchesQuery = a.name.toLowerCase().includes(query.trim().toLowerCase());
    return matchesKind && matchesQuery;
  });

  // Require a 5px pointer move before activating DragGhost so double-clicks never flash a ghost
  const handlePointerDownAsset = (e: React.PointerEvent, asset: MediaAsset) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let activated = false;

    const onMove = (ev: PointerEvent) => {
      if (activated) return;
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (dist >= DRAG_THRESHOLD_PX) {
        activated = true;
        setDragPayload({ type: "asset", asset });
        setDragCursor({ x: ev.clientX, y: ev.clientY });
        cleanup();
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const renderAssetMenu = (asset: MediaAsset) => (
    <ContextMenu.Portal>
      <ContextMenu.Content className={ctxContentCls}>
        <ContextMenu.Item
          className={ctxItemCls}
          onSelect={() => {
            addAssetAtPlayhead(asset);
            showToast(`Inserted "${asset.name}" at playhead`);
          }}
        >
          <span>Insert at Playhead</span>
        </ContextMenu.Item>
        <ContextMenu.Item
          className={ctxItemCls}
          onSelect={() => {
            appendAssetToTimeline(asset);
            showToast(`Appended "${asset.name}" to timeline`);
          }}
        >
          <span>Append to Timeline</span>
        </ContextMenu.Item>
        <ContextMenu.Separator className="h-[1px] bg-[var(--panel-border)] my-1" />
        <ContextMenu.Item
          className="flex items-center gap-2 px-2 py-1.5 rounded-[5px] outline-none cursor-pointer text-rose-400 hover:bg-rose-600 hover:text-white transition-colors"
          onSelect={() => {
            removeAsset(asset.id);
            showToast(`Removed "${asset.name}"`);
          }}
        >
          <Trash2 size={11} aria-hidden="true" />
          <span>Remove from Project</span>
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );

  return (
    <div
      className={`flex flex-col h-full overflow-hidden transition-colors ${
        isDragOver ? "ring-1 ring-inset ring-[var(--accent)] bg-[var(--accent-soft)]" : ""
      }`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setIsDragOver(true);
        }
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer.files?.length) void handleFiles(e.dataTransfer.files);
      }}
    >
      {/* Compact Desktop Panel Header */}
      <div className="h-[30px] px-2.5 bg-[var(--panel-header)] border-b border-[var(--panel-border)] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <FolderOpen size={12} className="text-zinc-400 shrink-0" aria-hidden="true" />
          <h2 className="text-[11px] font-semibold text-zinc-100 truncate">
            Media{" "}
            <span className="font-mono text-[10px] font-normal text-zinc-500">
              {assets.length}
            </span>
          </h2>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isTauriEnv() && (
            <button
              type="button"
              onClick={toggleLowResProxyMode}
              title="Auto-create 540p fast-decode proxies on import (exports still use full original quality)"
              aria-pressed={lowResProxyMode}
              className={`h-[20px] px-1.5 rounded-[4px] border text-[9px] font-mono font-semibold transition-colors cursor-pointer ${
                lowResProxyMode
                  ? "bg-amber-500/20 border-amber-400/50 text-amber-300"
                  : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Proxy
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleImportClick()}
            disabled={importStatus !== null}
            className="h-[20px] px-2 rounded-[4px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-[10px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
          >
            {importStatus ? (
              <Loader2 size={10} className="animate-spin" aria-hidden="true" />
            ) : (
              <Upload size={10} aria-hidden="true" />
            )}
            <span>Import</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="px-2 py-1.5 border-b border-[var(--panel-border)] space-y-1.5 shrink-0">
        {importStatus && (
          <div className="px-2 py-1 rounded-[4px] bg-[var(--accent-soft)] text-[10px] text-[var(--accent-hover)] truncate flex items-center gap-1.5">
            <Loader2 size={10} className="animate-spin shrink-0" aria-hidden="true" />
            <span className="truncate">{importStatus}</span>
          </div>
        )}

        <div className="flex items-center gap-1">
          <div className="flex-1 flex items-center gap-1.5 px-2 h-[24px] bg-[var(--panel-input)] border border-[var(--panel-border)] focus-within:border-[var(--accent)] rounded-[4px]">
            <Search size={10.5} className="text-zinc-500 shrink-0" aria-hidden="true" />
            <input
              type="text"
              aria-label="Search project media"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search media..."
              className="bg-transparent text-[10.5px] text-zinc-200 placeholder:text-zinc-500 outline-none w-full select-text"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
              >
                <X size={10} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex items-center bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[4px] overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              aria-label="Grid view"
              aria-pressed={viewMode === "grid"}
              className={`w-[22px] h-[22px] flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === "grid"
                  ? "bg-white/[0.1] text-white"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              <LayoutGrid size={11} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              aria-label="List view"
              aria-pressed={viewMode === "list"}
              className={`w-[22px] h-[22px] flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === "list"
                  ? "bg-white/[0.1] text-white"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              <List size={11} aria-hidden="true" />
            </button>
          </div>
        </div>

        {assets.length > 0 && (
          <div className="flex items-center gap-0.5">
            {(["all", "video", "audio", "image"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={filterKind === k}
                onClick={() => setFilterKind(k)}
                className={`px-2 py-0.5 rounded-[4px] text-[9.5px] font-medium capitalize transition-colors cursor-pointer ${
                  filterKind === k
                    ? "bg-white/[0.12] text-white"
                    : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                {k}
              </button>
            ))}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPT_MEDIA_STRING}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {/* Media Items */}
      <div className="flex-1 overflow-y-auto p-2">
        {filteredAssets.length > 0 ? (
          viewMode === "grid" ? (
            <div className="grid grid-cols-2 gap-1.5">
              {filteredAssets.map((asset) => {
                const Icon =
                  asset.kind === "audio"
                    ? Music
                    : asset.kind === "image"
                    ? ImageIcon
                    : Film;
                const kindBar =
                  asset.kind === "audio"
                    ? "bg-emerald-500"
                    : asset.kind === "image"
                    ? "bg-amber-500"
                    : "bg-blue-500";
                const resBadge =
                  asset.kind !== "audio" ? formatResBadge(asset.width, asset.height) : null;

                return (
                  <ContextMenu.Root key={asset.id}>
                    <ContextMenu.Trigger asChild>
                      <div
                        onPointerDown={(e) => handlePointerDownAsset(e, asset)}
                        onDoubleClick={() => placeAsset(asset)}
                        title={`${asset.name} — Double-click or drag to timeline`}
                        className="group bg-[var(--panel-input)] border border-[var(--panel-border)] hover:border-[var(--accent)] rounded-[5px] overflow-hidden cursor-grab active:cursor-grabbing transition-colors"
                      >
                        <div className="aspect-video bg-[#08090c] relative flex items-center justify-center overflow-hidden">
                          {asset.thumbnail ? (
                            <img
                              src={asset.thumbnail}
                              alt={asset.name}
                              draggable={false}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Icon size={16} className="text-zinc-600" aria-hidden="true" />
                          )}

                          {/* Kind indicator strip */}
                          <span className={`absolute top-0 inset-x-0 h-[2px] ${kindBar}`} />

                          {/* Top-left Status / Proxy / Resolution badges */}
                          <div className="absolute top-1.5 left-1 flex items-center gap-1">
                            {asset.status === "loading" && (
                              <span className="px-1 py-0.5 rounded-[3px] bg-black/80 text-zinc-200 flex items-center">
                                <Loader2 size={9} className="animate-spin" aria-hidden="true" />
                              </span>
                            )}
                            {asset.status === "error" && (
                              <span
                                title="Media warning"
                                className="px-1 py-0.5 rounded-[3px] bg-rose-950/90 text-rose-300 flex items-center"
                              >
                                <AlertCircle size={9} aria-hidden="true" />
                              </span>
                            )}
                            {asset.isProxy && (
                              <span className="px-1 py-[1px] rounded-[3px] bg-amber-500/85 text-[8px] font-mono font-bold text-black leading-none">
                                PXY
                              </span>
                            )}
                            {resBadge && !asset.isProxy && (
                              <span className="px-1 py-[1px] rounded-[3px] bg-black/75 text-[8px] font-mono text-zinc-300 leading-none">
                                {resBadge}
                              </span>
                            )}
                          </div>

                          {/* Duration */}
                          <span className="absolute bottom-1 right-1 px-1 py-[1px] bg-black/80 text-[8.5px] font-mono tabular-nums text-zinc-200 rounded-[3px] leading-none">
                            {formatShortDuration(asset.duration)}
                          </span>

                          {/* Quick Add Button */}
                          <button
                            type="button"
                            onClick={() => placeAsset(asset)}
                            aria-label={`Add ${asset.name} to timeline`}
                            title="Append to Timeline"
                            className="absolute top-1.5 right-1 w-[19px] h-[19px] rounded-[4px] bg-black/80 hover:bg-[var(--accent)] text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <Plus size={11} aria-hidden="true" />
                          </button>
                        </div>

                        <div className="px-1.5 py-1 text-[10px] text-zinc-300 truncate bg-[var(--panel-elevated)] border-t border-[var(--panel-border)]">
                          {asset.name}
                        </div>
                      </div>
                    </ContextMenu.Trigger>
                    {renderAssetMenu(asset)}
                  </ContextMenu.Root>
                );
              })}
            </div>
          ) : (
            <div className="space-y-1">
              {filteredAssets.map((asset) => {
                const Icon =
                  asset.kind === "audio"
                    ? Music
                    : asset.kind === "image"
                    ? ImageIcon
                    : Film;
                const iconColor =
                  asset.kind === "audio"
                    ? "text-emerald-400"
                    : asset.kind === "image"
                    ? "text-amber-400"
                    : "text-blue-400";
                const resBadge =
                  asset.kind !== "audio" ? formatResBadge(asset.width, asset.height) : null;

                return (
                  <ContextMenu.Root key={asset.id}>
                    <ContextMenu.Trigger asChild>
                      <div
                        onPointerDown={(e) => handlePointerDownAsset(e, asset)}
                        onDoubleClick={() => placeAsset(asset)}
                        className="group flex items-center justify-between gap-2 px-1.5 py-1 rounded-[5px] bg-[var(--panel-input)] hover:bg-[var(--panel-elevated)] border border-[var(--panel-border)] hover:border-[var(--panel-border-strong)] cursor-grab active:cursor-grabbing text-[10px] transition-colors"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {asset.thumbnail ? (
                            <img
                              src={asset.thumbnail}
                              alt=""
                              draggable={false}
                              className="w-7 h-4 rounded-[3px] object-cover bg-black shrink-0"
                            />
                          ) : (
                            <div className="w-7 h-4 rounded-[3px] bg-black/60 flex items-center justify-center shrink-0">
                              <Icon size={10} className={iconColor} aria-hidden="true" />
                            </div>
                          )}
                          <span className="truncate text-zinc-200">{asset.name}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {asset.status === "loading" && (
                            <Loader2 size={9} className="animate-spin text-zinc-400" />
                          )}
                          {resBadge && (
                            <span className="font-mono text-[8.5px] text-zinc-500">
                              {resBadge}
                            </span>
                          )}
                          <span className="font-mono tabular-nums text-[9.5px] text-zinc-400">
                            {formatShortDuration(asset.duration)}
                          </span>
                          <button
                            type="button"
                            onClick={() => placeAsset(asset)}
                            aria-label={`Add ${asset.name} to timeline`}
                            className="w-4 h-4 rounded-[3px] bg-white/[0.06] hover:bg-[var(--accent)] text-zinc-300 hover:text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <Plus size={10} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </ContextMenu.Trigger>
                    {renderAssetMenu(asset)}
                  </ContextMenu.Root>
                );
              })}
            </div>
          )
        ) : (
          <div className="h-full flex flex-col items-center justify-center text-center px-3 gap-2.5">
            <div className="w-9 h-9 rounded-md bg-[var(--panel-elevated)] border border-dashed border-[var(--panel-border-strong)] flex items-center justify-center text-zinc-400">
              <Upload size={15} aria-hidden="true" />
            </div>
            <div className="space-y-0.5">
              <p className="text-[11px] font-medium text-zinc-200">
                {assets.length > 0 ? "No matching media" : "Drop media files here"}
              </p>
              <p className="text-[10px] text-zinc-500">
                {assets.length > 0
                  ? "Try clearing your search or filter"
                  : "Video, audio, or images from Finder"}
              </p>
            </div>
            {assets.length === 0 && (
              <div className="flex flex-col w-full max-w-[176px] gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => void handleImportClick()}
                  className="h-[26px] rounded-[5px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[10.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Upload size={11} aria-hidden="true" />
                  <span>Import Media</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleLoadDemo()}
                  disabled={isGeneratingDemo}
                  className="h-[26px] rounded-[5px] bg-[var(--panel-elevated)] hover:bg-white/[0.09] border border-[var(--panel-border)] text-zinc-200 text-[10px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {isGeneratingDemo ? (
                    <Loader2 size={11} className="animate-spin text-[var(--accent-hover)]" />
                  ) : (
                    <Sparkles size={11} className="text-amber-400" />
                  )}
                  <span>{isGeneratingDemo ? "Generating..." : "Load Demo Clips"}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
