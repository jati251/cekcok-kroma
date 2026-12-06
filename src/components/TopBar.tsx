import { useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Download, PanelLeft, PanelRight, Redo2, Undo2 } from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";
import { ASPECT_PRESETS } from "../constants/editor";
import { ingestFiles } from "../engine/mediaLoader";

const menuContentCls =
  "z-50 min-w-[190px] bg-[#1e1e23] border border-[#32323a] rounded-[3px] p-1 shadow-2xl text-[11px] text-zinc-200 select-none";
const menuItemCls =
  "flex items-center justify-between gap-4 px-2 py-1 rounded-[2px] outline-none cursor-default hover:bg-[#2d5da8] hover:text-white data-[disabled]:opacity-35 data-[disabled]:pointer-events-none";
const menuSepCls = "h-[1px] bg-[#2c2c34] my-1";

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
  const setExportOpen = useEditorStore((s) => s.setExportOpen);
  const setShortcutsOpen = useEditorStore((s) => s.setShortcutsOpen);
  const newProject = useEditorStore((s) => s.newProject);
  const exportProjectJSON = useEditorStore((s) => s.exportProjectJSON);
  const importProjectJSON = useEditorStore((s) => s.importProjectJSON);
  const showToast = useEditorStore((s) => s.showToast);

  const [editingTitle, setEditingTitle] = useState(false);
  const projectFileRef = useRef<HTMLInputElement>(null);
  const mediaFileRef = useRef<HTMLInputElement>(null);

  const handleSaveProject = () => {
    const json = exportProjectJSON();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.name.replace(/[^a-z0-9_-]/gi, "_") || "project"}.kroma.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Saved project JSON");
  };

  const handleOpenProject = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const ok = importProjectJSON(String(reader.result || ""));
      showToast(ok ? `Opened "${file.name}"` : "Invalid project file");
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleImportMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    const loaded = await ingestFiles(e.target.files, (id, patch) => updateAsset(id, patch));
    if (loaded.length > 0) {
      addAssets(loaded);
      showToast(`Imported ${loaded.length} media file(s)`);
    }
    e.target.value = "";
  };

  const triggerCls =
    "px-2 h-6 flex items-center text-[11px] text-zinc-300 hover:bg-[#2a2a32] hover:text-white data-[state=open]:bg-[#2a2a32] data-[state=open]:text-white rounded-[2px] outline-none cursor-default";

  return (
    <header className="h-7 px-2 flex items-center justify-between bg-[#1b1b1f] border-b border-[var(--panel-border)] shrink-0">
      {/* Left: Desktop Application Menu Bar */}
      <div className="flex items-center gap-0.5">
        {/* Compact NLE App Mark */}
        <div className="w-4 h-4 mr-1.5 rounded-[2px] bg-[#2b5ea8] border border-[#4a80cf]/60 flex items-center justify-center text-[9px] font-bold text-white tracking-tighter">
          Ck
        </div>

        {/* File Menu */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger className={triggerCls}>File</DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={2} className={menuContentCls}>
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => {
                  newProject();
                  showToast("New project created");
                }}
              >
                <span>New Project</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+N</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => projectFileRef.current?.click()}
              >
                <span>Open Project...</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+O</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className={menuItemCls} onSelect={handleSaveProject}>
                <span>Save Project</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+S</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => mediaFileRef.current?.click()}
              >
                <span>Import Media...</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+I</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => setExportOpen(true)}
              >
                <span>Export Media...</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+M</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Edit Menu */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger className={triggerCls}>Edit</DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={2} className={menuContentCls}>
              <DropdownMenu.Item
                disabled={!canUndo}
                className={menuItemCls}
                onSelect={undo}
              >
                <span>Undo</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+Z</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                disabled={!canRedo}
                className={menuItemCls}
                onSelect={redo}
              >
                <span>Redo</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+Shift+Z</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Item className={menuItemCls} onSelect={splitAtPlayhead}>
                <span>Split at Playhead</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+K</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                disabled={!selectedClipId}
                className={menuItemCls}
                onSelect={() => selectedClipId && duplicateClip(selectedClipId)}
              >
                <span>Duplicate Clip</span>
                <span className="text-[10px] text-zinc-500 font-mono">Ctrl+D</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Item
                disabled={!selectedClipId}
                className={menuItemCls}
                onSelect={() => selectedClipId && deleteClip(selectedClipId)}
              >
                <span>Delete</span>
                <span className="text-[10px] text-zinc-500 font-mono">Del</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                disabled={!selectedClipId}
                className={menuItemCls}
                onSelect={() => selectedClipId && rippleDeleteClip(selectedClipId)}
              >
                <span>Ripple Delete</span>
                <span className="text-[10px] text-zinc-500 font-mono">Shift+Del</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Sequence Menu */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger className={triggerCls}>Sequence</DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={2} className={menuContentCls}>
              <DropdownMenu.Label className="px-2 py-0.5 text-[9px] uppercase tracking-wider text-zinc-500">
                Canvas Format
              </DropdownMenu.Label>
              {ASPECT_PRESETS.map((p) => {
                const active = project.width === p.width && project.height === p.height;
                return (
                  <DropdownMenu.Item
                    key={p.id}
                    className={menuItemCls}
                    onSelect={() => {
                      setProject({ width: p.width, height: p.height });
                      showToast(`Sequence set to ${p.label}`);
                    }}
                  >
                    <span>
                      {active ? "● " : "   "}
                      {p.label}
                    </span>
                    <span className="text-[10px] text-zinc-500 font-mono">
                      {p.width}×{p.height}
                    </span>
                  </DropdownMenu.Item>
                );
              })}
              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Item className={menuItemCls} onSelect={() => addTrack("video")}>
                <span>Add Video Track</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className={menuItemCls} onSelect={() => addTrack("audio")}>
                <span>Add Audio Track</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className={menuItemCls} onSelect={() => addTextClip()}>
                <span>Insert Title Overlay</span>
                <span className="text-[10px] text-zinc-500 font-mono">T</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className={menuSepCls} />
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => {
                  setInPoint(null);
                  setOutPoint(null);
                }}
              >
                <span>Clear In / Out Points</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Help Menu */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger className={triggerCls}>Help</DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={2} className={menuContentCls}>
              <DropdownMenu.Item
                className={menuItemCls}
                onSelect={() => setShortcutsOpen(true)}
              >
                <span>Keyboard Shortcuts</span>
                <span className="text-[10px] text-zinc-500 font-mono">?</span>
              </DropdownMenu.Item>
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
          accept="video/*,audio/*,image/*"
          className="hidden"
          onChange={handleImportMedia}
        />
      </div>

      {/* Center: Quiet Native Window Title & Sequence Spec */}
      <div className="hidden md:flex items-center gap-1.5 text-[11px] text-zinc-400">
        {editingTitle ? (
          <input
            autoFocus
            type="text"
            value={project.name}
            onChange={(e) => setProject({ name: e.target.value })}
            onBlur={() => setEditingTitle(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape") setEditingTitle(false);
            }}
            className="bg-[#111114] text-zinc-100 px-1.5 py-0 border border-blue-500 rounded-[2px] outline-none text-center w-44 text-[11px]"
          />
        ) : (
          <button
            onClick={() => setEditingTitle(true)}
            title="Click to rename sequence"
            className="text-zinc-200 hover:text-white px-1.5 rounded-[2px] hover:bg-[#26262e] cursor-default"
          >
            {project.name}
          </button>
        )}
        <span className="text-zinc-600">—</span>
        <span className="font-mono text-[10px] text-zinc-500">
          {project.width}×{project.height} · {project.fps}fps
        </span>
      </div>

      {/* Right: Compact Utility Strip */}
      <div className="flex items-center gap-1 shrink-0">
        {layoutMode !== "compact" && (
          <div className="flex items-center bg-[#141417] border border-[#2a2a31] rounded-[2px] overflow-hidden mr-0.5">
            <button
              onClick={onToggleLeftDock}
              title="Toggle Left Panel"
              className={`px-1.5 h-5 ${
                showLeftDock
                  ? "text-blue-400 bg-[#2563eb]/15"
                  : "text-zinc-500 hover:text-white hover:bg-[#26262e]"
              }`}
            >
              <PanelLeft size={11} />
            </button>
            {layoutMode === "wide" && (
              <>
                <div className="w-[1px] h-3 bg-[#2a2a31]" />
                <button
                  onClick={onToggleRightDock}
                  title="Toggle Effect Controls Panel"
                  className={`px-1.5 h-5 ${
                    showRightDock
                      ? "text-blue-400 bg-[#2563eb]/15"
                      : "text-zinc-500 hover:text-white hover:bg-[#26262e]"
                  }`}
                >
                  <PanelRight size={11} />
                </button>
              </>
            )}
          </div>
        )}

        <div className="flex items-center bg-[#141417] border border-[#2a2a31] rounded-[2px] overflow-hidden">
          <button
            onClick={undo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            className="px-1.5 h-5 text-zinc-300 hover:bg-[#26262e] hover:text-white disabled:opacity-30 disabled:pointer-events-none"
          >
            <Undo2 size={11} />
          </button>
          <div className="w-[1px] h-3 bg-[#2a2a31]" />
          <button
            onClick={redo}
            disabled={!canRedo}
            title="Redo (Ctrl+Shift+Z)"
            className="px-1.5 h-5 text-zinc-300 hover:bg-[#26262e] hover:text-white disabled:opacity-30 disabled:pointer-events-none"
          >
            <Redo2 size={11} />
          </button>
        </div>

        <button
          onClick={() => setExportOpen(true)}
          className="h-5 px-2.5 rounded-[2px] bg-[#2563eb] hover:bg-[#3b82f6] active:bg-[#1d4ed8] text-white text-[10px] font-medium flex items-center gap-1 transition-colors"
        >
          <Download size={10} />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}
