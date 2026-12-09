import { useEffect, useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ArrowUpCircle,
  Check,
  ChevronDown,
  Download,
  FolderOpen,
  Keyboard,
  LayoutTemplate,
  Layers,
  PanelLeft,
  PanelRight,
  Redo2,
  Save,
  Undo2,
  Upload,
  Wand2,
} from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";
import { ASPECT_PRESETS } from "../constants/editor";
import {
  ACCEPT_MEDIA_STRING,
  importMediaWithNativeDialog,
  ingestFiles,
  isTauriEnv,
} from "../engine/mediaLoader";
import { StudioTheme } from "../types/editor";
import { KromaTooltip } from "./KromaTooltip";

const isMac =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";

const menuContentCls =
  "z-50 min-w-[216px] bg-[var(--panel-header)]/98 backdrop-blur-md border border-[var(--panel-border-strong)] rounded-lg p-1 shadow-2xl text-[11px] text-zinc-200 select-none";
const menuItemCls =
  "flex items-center justify-between gap-4 px-2 py-1.5 rounded-[5px] outline-none cursor-pointer hover:bg-[var(--accent)] hover:text-white data-[disabled]:opacity-35 data-[disabled]:pointer-events-none transition-colors";
const menuSepCls = "h-[1px] bg-[var(--panel-border)] my-1";
const menuLabelCls =
  "px-2 py-1 text-[9px] font-semibold uppercase tracking-wider text-zinc-500";

const THEMES: Array<{ id: StudioTheme; label: string; dot: string }> = [
  { id: "obsidian", label: "Studio Rose", dot: "#e54868" },
  { id: "cyan", label: "Studio Cyan", dot: "#0ea5c9" },
  { id: "ember", label: "DaVinci Amber", dot: "#e07a24" },
];

interface TopBarProps {
  layoutMode?: "wide" | "medium" | "compact";
  showLeftDock?: boolean;
  showRightDock?: boolean;
  onToggleLeftDock?: () => void;
  onToggleRightDock?: () => void;
}

export function TopBar({
  layoutMode = "wide",
  showLeftDock = true,
  showRightDock = true,
  onToggleLeftDock,
  onToggleRightDock,
}: TopBarProps) {
  const project = useEditorStore((s) => s.project);
  const setProject = useEditorStore((s) => s.setProject);
  const editorMode = useEditorStore((s) => s.editorMode);
  const setEditorMode = useEditorStore((s) => s.setEditorMode);
  const studioTheme = useEditorStore((s) => s.studioTheme);
  const setStudioTheme = useEditorStore((s) => s.setStudioTheme);
  const setLeftDrawerTab = useEditorStore((s) => s.setLeftDrawerTab);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const canUndo = useEditorStore((s) => s.past.length > 0);
  const canRedo = useEditorStore((s) => s.future.length > 0);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const duplicateClip = useEditorStore((s) => s.duplicateClip);
  const deleteClip = useEditorStore((s) => s.deleteClip);
  const rippleDeleteClip = useEditorStore((s) => s.rippleDeleteClip);
  const addTrack = useEditorStore((s) => s.addTrack);
  const addTextClip = useEditorStore((s) => s.addTextClip);
  const setInPoint = useEditorStore((s) => s.setInPoint);
  const setOutPoint = useEditorStore((s) => s.setOutPoint);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const appendAssetToTimeline = useEditorStore((s) => s.appendAssetToTimeline);
  const setExportOpen = useEditorStore((s) => s.setExportOpen);
  const setShortcutsOpen = useEditorStore((s) => s.setShortcutsOpen);
  const setUpdateOpen = useEditorStore((s) => s.setUpdateOpen);
  const newProject = useEditorStore((s) => s.newProject);
  const exportProjectJSON = useEditorStore((s) => s.exportProjectJSON);
  const importProjectJSON = useEditorStore((s) => s.importProjectJSON);
  const showToast = useEditorStore((s) => s.showToast);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const projectFileRef = useRef<HTMLInputElement>(null);
  const mediaFileRef = useRef<HTMLInputElement>(null);

  const isEasy = editorMode === "easy";

  const activeAspect =
    ASPECT_PRESETS.find((p) => p.width === project.width && p.height === project.height) ??
    ASPECT_PRESETS[0];

  const handleStartTitleEdit = () => {
    setTitleDraft(project.name);
    setEditingTitle(true);
  };

  const handleCommitTitleEdit = () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim() || "Untitled Sequence";
    if (trimmed !== project.name) {
      setProject({ name: trimmed });
    }
  };

  const handleCancelTitleEdit = () => {
    setEditingTitle(false);
  };

  const handleSaveProject = () => {
    const json = exportProjectJSON();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.name.replace(/[^a-z0-9_-]/gi, "_") || "project"}.kroma.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Saved project JSON");
  };

  const handleOpenProject = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const ok = importProjectJSON(String(reader.result || ""));
      showToast(ok ? `Opened "${file.name}"` : "Invalid or corrupted project file");
    };
    reader.onerror = () => showToast("Failed to read project file");
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleTriggerImport = async () => {
    if (isTauriEnv()) {
      const loaded = await importMediaWithNativeDialog(
        (id, patch) => updateAsset(id, patch),
        (msg) => msg && showToast(msg),
        useEditorStore.getState().lowResProxyMode
      );
      if (loaded && loaded.length > 0) {
        addAssets(loaded);
        if (isEasy) {
          for (const asset of loaded) appendAssetToTimeline(asset);
        } else {
          setLeftDrawerTab("media");
        }
        showToast(`Imported ${loaded.length} media file${loaded.length > 1 ? "s" : ""}`);
      }
      return;
    }
    mediaFileRef.current?.click();
  };

  const handleImportMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    const loaded = await ingestFiles(e.target.files, (id, patch) => updateAsset(id, patch));
    if (loaded.length > 0) {
      addAssets(loaded);
      if (isEasy) {
        for (const asset of loaded) appendAssetToTimeline(asset);
      } else {
        setLeftDrawerTab("media");
      }
      showToast(`Imported ${loaded.length} media file${loaded.length > 1 ? "s" : ""}`);
    } else {
      showToast("Unsupported file format");
    }
    e.target.value = "";
  };

  // Wire native OS menu bar File actions (Open, Save, Save As, Import Media)
  const menuHandlersRef = useRef({
    openProject: () => projectFileRef.current?.click(),
    saveProject: handleSaveProject,
    importMedia: () => void handleTriggerImport(),
  });
  menuHandlersRef.current = {
    openProject: () => projectFileRef.current?.click(),
    saveProject: handleSaveProject,
    importMedia: () => void handleTriggerImport(),
  };

  useEffect(() => {
    const onMenuAction = (e: Event) => {
      const action = (e as CustomEvent<string>).detail;
      if (action === "open_project") menuHandlersRef.current.openProject();
      else if (action === "save_project" || action === "save_project_as")
        menuHandlersRef.current.saveProject();
      else if (action === "import_media") menuHandlersRef.current.importMedia();
    };
    window.addEventListener("kroma:menu-action", onMenuAction);
    return () => window.removeEventListener("kroma:menu-action", onMenuAction);
  }, []);

  return (
    <header className="h-[38px] px-2.5 flex items-center justify-between gap-2 bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
      {/* Left: App Brand Menu + Editable Project Name + Canvas Format */}
      <div className="flex items-center gap-1.5 min-w-0">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label="Application menu"
              className="h-[26px] pl-1.5 pr-2 rounded-[5px] flex items-center gap-1.5 bg-[var(--panel-elevated)] hover:bg-white/[0.09] border border-[var(--panel-border)] text-zinc-100 transition-colors cursor-pointer shrink-0"
            >
              <span className="w-4 h-4 rounded-[4px] bg-[var(--accent)] flex items-center justify-center text-[9.5px] font-bold text-white leading-none">
                K
              </span>
              <span className="font-semibold text-[11px] tracking-tight hidden sm:inline">
                Kroma
              </span>
              <ChevronDown size={10} className="text-zinc-400" aria-hidden="true" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={5} className={menuContentCls}>
              <DropdownMenu.Label className={menuLabelCls}>Project</DropdownMenu.Label>
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => {
                  newProject();
                  showToast("New project created");
                }}
              >
                <span>New Blank Project</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => void handleTriggerImport()}
              >
                <span className="flex items-center gap-1.5">
                  <Upload size={11} /> Import Media...
                </span>
              </DropdownMenu.Item>
              {!isEasy && (
                <DropdownMenu.Item
                  className={menuItemCls}
                  onSelect={() => setLeftDrawerTab("templates")}
                >
                  <span className="flex items-center gap-1.5">
                    <LayoutTemplate size={11} /> Browse Templates
                  </span>
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => projectFileRef.current?.click()}
              >
                <span className="flex items-center gap-1.5">
                  <FolderOpen size={11} /> Open Project JSON...
                </span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className={menuItemCls} onSelect={handleSaveProject}>
                <span className="flex items-center gap-1.5">
                  <Save size={11} /> Save Project JSON
                </span>
              </DropdownMenu.Item>

              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Label className={menuLabelCls}>Edit</DropdownMenu.Label>
              <DropdownMenu.Item className={menuItemCls} onSelect={splitAtPlayhead}>
                <span>Split at Playhead</span>
                <span className="text-[10px] opacity-60 font-mono">{MOD}B</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className={menuItemCls} onSelect={() => addTextClip()}>
                <span>Insert Title Overlay</span>
                <span className="text-[10px] opacity-60 font-mono">T</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                disabled={!selectedClipId}
                className={menuItemCls}
                onSelect={() => selectedClipId && duplicateClip(selectedClipId)}
              >
                <span>Duplicate Clip</span>
                <span className="text-[10px] opacity-60 font-mono">{MOD}D</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                disabled={!selectedClipId}
                className={menuItemCls}
                onSelect={() => selectedClipId && deleteClip(selectedClipId)}
              >
                <span>Delete Clip</span>
                <span className="text-[10px] opacity-60 font-mono">Del</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                disabled={!selectedClipId}
                className={menuItemCls}
                onSelect={() => selectedClipId && rippleDeleteClip(selectedClipId)}
              >
                <span>Ripple Delete</span>
                <span className="text-[10px] opacity-60 font-mono">⇧Del</span>
              </DropdownMenu.Item>

              {!isEasy && (
                <>
                  <DropdownMenu.Separator className={menuSepCls} />
                  <DropdownMenu.Label className={menuLabelCls}>Timeline</DropdownMenu.Label>
                  <DropdownMenu.Item className={menuItemCls} onSelect={() => addTrack("video")}>
                    <span>Add Video Track</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className={menuItemCls} onSelect={() => addTrack("audio")}>
                    <span>Add Audio Track</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className={menuItemCls}
                    onSelect={() => {
                      setInPoint(null);
                      setOutPoint(null);
                      showToast("Cleared In/Out points");
                    }}
                  >
                    <span>Clear In / Out Range</span>
                  </DropdownMenu.Item>
                </>
              )}

              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Label className={menuLabelCls}>Accent Theme</DropdownMenu.Label>
              {THEMES.map((t) => (
                <DropdownMenu.Item
                  key={t.id}
                  className={menuItemCls}
                  onSelect={() => setStudioTheme(t.id)}
                >
                  <span className="flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: t.dot }}
                    />
                    <span>{t.label}</span>
                  </span>
                  {studioTheme === t.id && <Check size={11} aria-hidden="true" />}
                </DropdownMenu.Item>
              ))}

              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => setShortcutsOpen(true)}
              >
                <span>Keyboard Shortcuts</span>
                <span className="text-[10px] opacity-60 font-mono">?</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => setUpdateOpen(true)}
              >
                <span className="flex items-center gap-1.5">
                  <ArrowUpCircle size={11} /> Check for Updates...
                </span>
                <span className="text-[10px] opacity-60 font-mono">v{__APP_VERSION__}</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        <div className="w-[1px] h-3.5 bg-[var(--panel-border)] hidden sm:block" />

        {/* Inline Editable Project Name (local draft commits once -> zero undo spam) */}
        {editingTitle ? (
          <input
            autoFocus
            type="text"
            aria-label="Project name"
            value={titleDraft}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={handleCommitTitleEdit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") handleCommitTitleEdit();
              if (e.key === "Escape") handleCancelTitleEdit();
            }}
            className="h-[26px] bg-[var(--panel-input)] text-zinc-100 px-2 border border-[var(--accent)] rounded-[5px] outline-none w-36 sm:w-44 text-[11px] font-medium select-text"
          />
        ) : (
          <button
            type="button"
            onClick={handleStartTitleEdit}
            title="Click to rename project"
            className="h-[26px] px-2 rounded-[5px] text-[11px] font-medium text-zinc-200 hover:text-white hover:bg-white/[0.06] truncate max-w-[120px] sm:max-w-[180px] transition-colors cursor-text"
          >
            {project.name || "Untitled Sequence"}
          </button>
        )}

        {/* Compact Canvas Format / FPS Popover */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label="Change canvas aspect ratio and frame rate"
              className="hidden sm:flex items-center gap-1 h-[24px] px-2 rounded-[5px] bg-[var(--panel-input)] hover:bg-white/[0.07] border border-[var(--panel-border)] text-[10px] font-mono text-zinc-300 transition-colors cursor-pointer shrink-0"
            >
              <span className="font-semibold text-zinc-100">{activeAspect.id}</span>
              <span className="text-zinc-500 hidden md:inline">· {project.fps}fps</span>
              <ChevronDown size={9} className="text-zinc-500" aria-hidden="true" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={5} className={menuContentCls}>
              <DropdownMenu.Label className={menuLabelCls}>Canvas Aspect Ratio</DropdownMenu.Label>
              {ASPECT_PRESETS.map((p) => {
                const isActive = project.width === p.width && project.height === p.height;
                return (
                  <DropdownMenu.Item
                    key={p.id}
                    className={menuItemCls}
                    onSelect={() => {
                      setProject({ width: p.width, height: p.height });
                      showToast(`Canvas set to ${p.label}`);
                    }}
                  >
                    <span className="flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          isActive ? "bg-[var(--accent)]" : "bg-transparent"
                        }`}
                      />
                      {p.label}
                    </span>
                    <span className="text-[10px] opacity-60 font-mono">
                      {p.width}×{p.height}
                    </span>
                  </DropdownMenu.Item>
                );
              })}
              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Label className={menuLabelCls}>Frame Rate</DropdownMenu.Label>
              {[24, 30, 60].map((fps) => (
                <DropdownMenu.Item
                  key={fps}
                  className={menuItemCls}
                  onSelect={() => {
                    setProject({ fps });
                    showToast(`Frame rate set to ${fps}fps`);
                  }}
                >
                  <span className="flex items-center gap-1.5">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        project.fps === fps ? "bg-[var(--accent)]" : "bg-transparent"
                      }`}
                    />
                    {fps} FPS
                  </span>
                  <span className="text-[10px] opacity-60">
                    {fps === 24 ? "Cinema" : fps === 30 ? "Standard" : "Smooth"}
                  </span>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        <input
          ref={projectFileRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={handleOpenProject}
        />
        <input
          ref={mediaFileRef}
          type="file"
          multiple
          accept={ACCEPT_MEDIA_STRING}
          className="hidden"
          onChange={handleImportMedia}
        />
      </div>

      {/* Center: Native Desktop Segmented Mode Switch (Pro | Easy) */}
      <div
        role="group"
        aria-label="Editor workspace mode"
        className="flex items-center p-[2px] rounded-[6px] bg-[var(--panel-input)] border border-[var(--panel-border)] shrink-0"
      >
        <button
          type="button"
          aria-pressed={!isEasy}
          onClick={() => {
            if (!isEasy) return;
            setEditorMode("pro");
            showToast("Pro Studio — Multi-track timeline");
          }}
          className={`h-[22px] px-2.5 rounded-[4px] text-[10.5px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
            !isEasy
              ? "bg-[var(--panel-elevated)] text-white border border-[var(--panel-border-strong)]"
              : "text-zinc-400 hover:text-zinc-200 border border-transparent"
          }`}
        >
          <Layers size={11} className={!isEasy ? "text-[var(--accent-hover)]" : ""} aria-hidden="true" />
          <span>Pro</span>
        </button>
        <button
          type="button"
          aria-pressed={isEasy}
          onClick={() => {
            if (isEasy) return;
            setEditorMode("easy");
            showToast("Easy Mode — Quick storyboard editor");
          }}
          className={`h-[22px] px-2.5 rounded-[4px] text-[10.5px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
            isEasy
              ? "bg-[var(--panel-elevated)] text-white border border-[var(--panel-border-strong)]"
              : "text-zinc-400 hover:text-zinc-200 border border-transparent"
          }`}
        >
          <Wand2 size={11} className={isEasy ? "text-[var(--accent-hover)]" : ""} aria-hidden="true" />
          <span>Easy</span>
        </button>
      </div>

      {/* Right: Undo/Redo, Dock Toggles, Shortcuts, Primary Export */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Undo / Redo */}
        <div className="flex items-center bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] overflow-hidden">
          <KromaTooltip label="Undo" shortcut={`${MOD}Z`}>
            <button
              type="button"
              onClick={undo}
              disabled={!canUndo}
              aria-label="Undo"
              className="w-[26px] h-[24px] flex items-center justify-center text-zinc-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Undo2 size={12} aria-hidden="true" />
            </button>
          </KromaTooltip>
          <div className="w-[1px] h-3 bg-[var(--panel-border)]" />
          <KromaTooltip label="Redo" shortcut={`${MOD}⇧Z`}>
            <button
              type="button"
              onClick={redo}
              disabled={!canRedo}
              aria-label="Redo"
              className="w-[26px] h-[24px] flex items-center justify-center text-zinc-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Redo2 size={12} aria-hidden="true" />
            </button>
          </KromaTooltip>
        </div>

        {/* Panel Layout Toggles (Pro Mode) */}
        {!isEasy && layoutMode !== "compact" && (
          <div className="flex items-center bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] overflow-hidden">
            <KromaTooltip label={showLeftDock ? "Hide Library Dock" : "Show Library Dock"}>
              <button
                type="button"
                aria-label="Toggle Left Studio Panel"
                aria-pressed={showLeftDock}
                onClick={onToggleLeftDock}
                className={`w-[26px] h-[24px] flex items-center justify-center transition-colors cursor-pointer ${
                  showLeftDock
                    ? "text-zinc-100 bg-white/[0.08]"
                    : "text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.04]"
                }`}
              >
                <PanelLeft size={12} aria-hidden="true" />
              </button>
            </KromaTooltip>
            {layoutMode === "wide" && (
              <>
                <div className="w-[1px] h-3 bg-[var(--panel-border)]" />
                <KromaTooltip label={showRightDock ? "Hide Inspector" : "Show Inspector"}>
                  <button
                    type="button"
                    aria-label="Toggle Inspector Panel"
                    aria-pressed={showRightDock}
                    onClick={onToggleRightDock}
                    className={`w-[26px] h-[24px] flex items-center justify-center transition-colors cursor-pointer ${
                      showRightDock
                        ? "text-zinc-100 bg-white/[0.08]"
                        : "text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.04]"
                    }`}
                  >
                    <PanelRight size={12} aria-hidden="true" />
                  </button>
                </KromaTooltip>
              </>
            )}
          </div>
        )}

        <KromaTooltip label="Keyboard Shortcuts" shortcut="?">
          <button
            type="button"
            aria-label="Keyboard Shortcuts"
            onClick={() => setShortcutsOpen(true)}
            className="hidden sm:flex w-[26px] h-[26px] rounded-[5px] items-center justify-center bg-[var(--panel-input)] border border-[var(--panel-border)] text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Keyboard size={12} aria-hidden="true" />
          </button>
        </KromaTooltip>

        {/* Crisp Primary Desktop Export Button */}
        <button
          type="button"
          onClick={() => setExportOpen(true)}
          className="h-[26px] px-3 rounded-[5px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Download size={11} aria-hidden="true" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}
