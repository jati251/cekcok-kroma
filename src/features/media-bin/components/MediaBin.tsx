import { useRef, useState } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  Film,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  Music,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { COLOR_PRESETS } from "../../../constants/editor";
import { generateDemoAssets, ingestFiles } from "../../../engine/mediaLoader";
import { MediaAsset } from "../../../types/editor";
import { KromaTooltip } from "../../../components/KromaTooltip";

function formatShortDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

const ctxContentCls =
  "z-50 min-w-[160px] bg-[#1e1e23] border border-[#32323a] rounded-[3px] p-1 shadow-2xl text-[11px] text-zinc-200 select-none";
const ctxItemCls =
  "flex items-center justify-between gap-3 px-2 py-1 rounded-[2px] outline-none cursor-default hover:bg-[#2d5da8] hover:text-white";

export function MediaBin() {
  const assets = useEditorStore((s) => s.assets);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const removeAsset = useEditorStore((s) => s.removeAsset);
  const setDragPayload = useEditorStore((s) => s.setDragPayload);
  const setDragCursor = useEditorStore((s) => s.setDragCursor);
  const addAssetAtPlayhead = useEditorStore((s) => s.addAssetAtPlayhead);
  const addTextClip = useEditorStore((s) => s.addTextClip);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const updateClipColor = useEditorStore((s) => s.updateClipColor);
  const updateClipTransition = useEditorStore((s) => s.updateClipTransition);
  const showToast = useEditorStore((s) => s.showToast);

  const [tab, setTab] = useState<"project" | "effects">("project");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [query, setQuery] = useState("");
  const [isDragOver, setIsDragOver] = useState(false);
  const [isGeneratingDemo, setIsGeneratingDemo] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    const loaded = await ingestFiles(files, (id, patch) => updateAsset(id, patch));
    if (loaded.length > 0) {
      addAssets(loaded);
      showToast(`Imported ${loaded.length} media file${loaded.length > 1 ? "s" : ""}`);
    } else {
      showToast("Unsupported file format");
    }
  };

  const handleLoadDemo = async () => {
    if (isGeneratingDemo) return;
    setIsGeneratingDemo(true);
    try {
      const demo = await generateDemoAssets((id, patch) => updateAsset(id, patch));
      if (demo.length > 0) {
        addAssets(demo);
        showToast("Loaded demo media clips");
      }
    } finally {
      setIsGeneratingDemo(false);
    }
  };

  const filteredAssets = assets.filter((a) =>
    a.name.toLowerCase().includes(query.trim().toLowerCase())
  );

  const handlePointerDownAsset = (e: React.PointerEvent, asset: MediaAsset) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    setDragPayload({ type: "asset", asset });
    setDragCursor({ x: e.clientX, y: e.clientY });
  };

  return (
    <aside
      className={`flex flex-col bg-[var(--panel-bg)] border border-[var(--panel-border)] h-full overflow-hidden ${
        isDragOver ? "ring-1 ring-inset ring-blue-500 bg-blue-500/5" : ""
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer.files?.length) handleFiles(e.dataTransfer.files);
      }}
    >
      {/* Docked Panel Tab Strip */}
      <div className="h-[26px] flex items-end bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
        <button
          onClick={() => setTab("project")}
          className={`h-full px-3 text-[11px] font-medium border-r border-[var(--panel-border)] transition-colors ${
            tab === "project"
              ? "bg-[var(--panel-bg)] text-zinc-100 border-t-2 border-t-[#3b82f6]"
              : "text-zinc-500 hover:text-zinc-300 border-t-2 border-t-transparent"
          }`}
        >
          Project ({assets.length})
        </button>
        <button
          onClick={() => setTab("effects")}
          className={`h-full px-3 text-[11px] font-medium border-r border-[var(--panel-border)] transition-colors ${
            tab === "effects"
              ? "bg-[var(--panel-bg)] text-zinc-100 border-t-2 border-t-[#3b82f6]"
              : "text-zinc-500 hover:text-zinc-300 border-t-2 border-t-transparent"
          }`}
        >
          Effects
        </button>
        <div className="flex-1" />
        <div className="flex items-center gap-0.5 px-1.5 h-full">
          <KromaTooltip label="Insert Title Overlay" shortcut="T">
            <button
              onClick={() => {
                addTextClip();
                showToast("Inserted Title clip at playhead");
              }}
              className="p-1 rounded-[2px] text-zinc-400 hover:text-violet-300 hover:bg-[#2a2a32]"
            >
              <Type size={12} />
            </button>
          </KromaTooltip>
          <KromaTooltip label="Import Media" shortcut="Ctrl+I">
            <button
              onClick={() => fileInputRef.current?.click()}
              className="p-1 rounded-[2px] text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
            >
              <Upload size={12} />
            </button>
          </KromaTooltip>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="video/*,audio/*,image/*"
          className="hidden"
          onChange={(e) => {
            if (e.target.files) handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {tab === "project" ? (
        <>
          {/* Compact Bin Sub-toolbar */}
          <div className="h-7 px-1.5 flex items-center gap-1 bg-[#151518] border-b border-[var(--panel-border)] shrink-0">
            <div className="flex-1 flex items-center gap-1 px-1.5 h-[20px] bg-[#101013] border border-[#27272e] focus-within:border-[#3b82f6] rounded-[2px]">
              <Search size={10} className="text-zinc-500 shrink-0" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search bin..."
                className="bg-transparent text-[10px] text-zinc-200 placeholder:text-zinc-600 outline-none w-full"
              />
            </div>

            <div className="flex items-center bg-[#101013] border border-[#27272e] rounded-[2px]">
              <button
                onClick={() => setViewMode("grid")}
                title="Icon View"
                className={`p-1 ${
                  viewMode === "grid" ? "bg-[#282832] text-white" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                <LayoutGrid size={10} />
              </button>
              <button
                onClick={() => setViewMode("list")}
                title="List View"
                className={`p-1 ${
                  viewMode === "list" ? "bg-[#282832] text-white" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                <List size={10} />
              </button>
            </div>
          </div>

          {/* Media Bin Content */}
          <div className="flex-1 overflow-y-auto p-1.5">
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
                    const dotColor =
                      asset.kind === "audio"
                        ? "bg-emerald-500"
                        : asset.kind === "image"
                        ? "bg-amber-500"
                        : "bg-blue-500";

                    return (
                      <ContextMenu.Root key={asset.id}>
                        <ContextMenu.Trigger asChild>
                          <div
                            onPointerDown={(e) => handlePointerDownAsset(e, asset)}
                            onDoubleClick={() => addAssetAtPlayhead(asset)}
                            className="group bg-[#121215] border border-[#26262c] hover:border-[#3b82f6] rounded-[2px] overflow-hidden cursor-grab active:cursor-grabbing"
                          >
                            <div className="aspect-video bg-[#0a0a0c] relative flex items-center justify-center overflow-hidden">
                              {asset.thumbnail ? (
                                <img
                                  src={asset.thumbnail}
                                  alt={asset.name}
                                  draggable={false}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <Icon size={16} className="text-zinc-600" />
                              )}
                              <span
                                className={`absolute top-1 left-1 w-1.5 h-1.5 rounded-full ${dotColor}`}
                              />
                              <span className="absolute bottom-0.5 right-0.5 px-1 bg-black/80 text-[9px] font-mono text-zinc-200 rounded-[1px]">
                                {formatShortDuration(asset.duration)}
                              </span>
                              <button
                                onClick={() => addAssetAtPlayhead(asset)}
                                title="Insert at Playhead"
                                className="absolute top-0.5 right-0.5 p-0.5 rounded-[2px] bg-black/75 hover:bg-[#2563eb] text-zinc-200 opacity-0 group-hover:opacity-100 transition-opacity"
                              >
                                <Plus size={10} />
                              </button>
                            </div>
                            <div className="px-1.5 py-0.5 text-[10px] text-zinc-300 truncate bg-[#1b1b20] border-t border-[#23232a]">
                              {asset.name}
                            </div>
                          </div>
                        </ContextMenu.Trigger>
                        <ContextMenu.Portal>
                          <ContextMenu.Content className={ctxContentCls}>
                            <ContextMenu.Item
                              className={ctxItemCls}
                              onSelect={() => addAssetAtPlayhead(asset)}
                            >
                              <span>Insert at Playhead</span>
                            </ContextMenu.Item>
                            <ContextMenu.Separator className="h-[1px] bg-[#2c2c34] my-1" />
                            <ContextMenu.Item
                              className="flex items-center gap-2 px-2 py-1 rounded-[2px] outline-none cursor-default text-red-400 hover:bg-red-600 hover:text-white"
                              onSelect={() => removeAsset(asset.id)}
                            >
                              <Trash2 size={11} />
                              <span>Remove from Project</span>
                            </ContextMenu.Item>
                          </ContextMenu.Content>
                        </ContextMenu.Portal>
                      </ContextMenu.Root>
                    );
                  })}
                </div>
              ) : (
                <div className="divide-y divide-[#222228] border border-[#24242b] bg-[#131316]">
                  {filteredAssets.map((asset) => {
                    const Icon =
                      asset.kind === "audio"
                        ? Music
                        : asset.kind === "image"
                        ? ImageIcon
                        : Film;
                    return (
                      <div
                        key={asset.id}
                        onPointerDown={(e) => handlePointerDownAsset(e, asset)}
                        onDoubleClick={() => addAssetAtPlayhead(asset)}
                        className="flex items-center justify-between gap-2 px-2 py-1 hover:bg-[#23232c] cursor-grab text-[10px]"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Icon size={11} className="text-blue-400 shrink-0" />
                          <span className="truncate text-zinc-200">{asset.name}</span>
                        </div>
                        <span className="font-mono text-zinc-500 shrink-0">
                          {formatShortDuration(asset.duration)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center px-3 gap-2 text-zinc-500">
                <p className="text-[11px] text-zinc-400">Import media to start</p>
                <p className="text-[10px] text-zinc-600">
                  Drag &amp; drop files here or use buttons below
                </p>
                <div className="flex items-center gap-1.5 mt-1">
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2.5 py-1 rounded-[2px] bg-[#2563eb] hover:bg-[#3b82f6] text-white text-[10px] font-medium"
                  >
                    Import Files
                  </button>
                  <button
                    onClick={handleLoadDemo}
                    disabled={isGeneratingDemo}
                    className="px-2.5 py-1 rounded-[2px] bg-[#24242b] hover:bg-[#2e2e37] border border-[#32323c] text-zinc-200 text-[10px] font-medium flex items-center gap-1 disabled:opacity-50"
                  >
                    {isGeneratingDemo ? (
                      <Loader2 size={10} className="animate-spin text-blue-400" />
                    ) : (
                      <Sparkles size={10} className="text-amber-400" />
                    )}
                    <span>Load Demo Clips</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        /* Effects & Presets Browser */
        <div className="flex-1 overflow-y-auto p-2 space-y-3">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5">
              Lumetri Color Presets
            </div>
            <div className="grid grid-cols-2 gap-1">
              {COLOR_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  onClick={() => {
                    if (!selectedClipId) {
                      showToast("Select a clip on the timeline first");
                      return;
                    }
                    updateClipColor(selectedClipId, preset.grade, true);
                    showToast(`Applied "${preset.name}" look`);
                  }}
                  className="p-1 rounded-[2px] bg-[#131317] border border-[#26262e] hover:border-[#3b82f6] text-left"
                >
                  <div
                    className="h-4 rounded-[1px] mb-1"
                    style={{ background: preset.swatch }}
                  />
                  <div className="text-[10px] text-zinc-300 truncate">{preset.name}</div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5">
              Video &amp; Audio Transitions
            </div>
            <div className="border border-[#24242c] divide-y divide-[#222229] bg-[#131316]">
              {[
                { label: "Cross Dissolve (0.5s In/Out)", fadeIn: 0.5, fadeOut: 0.5 },
                { label: "Dip to Black Slow (1.2s)", fadeIn: 1.2, fadeOut: 1.2 },
                { label: "Fade In Only (0.6s)", fadeIn: 0.6, fadeOut: 0 },
                { label: "Fade Out Only (0.8s)", fadeIn: 0, fadeOut: 0.8 },
                { label: "Clear Transitions", fadeIn: 0, fadeOut: 0 },
              ].map((t) => (
                <button
                  key={t.label}
                  onClick={() => {
                    if (!selectedClipId) {
                      showToast("Select a clip on the timeline first");
                      return;
                    }
                    updateClipTransition(
                      selectedClipId,
                      { fadeIn: t.fadeIn, fadeOut: t.fadeOut },
                      true
                    );
                    showToast(`Applied ${t.label}`);
                  }}
                  className="w-full px-2 py-1 text-left text-[10px] text-zinc-300 hover:bg-[#252530] hover:text-white"
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
