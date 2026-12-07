import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator, useGroupRef, usePanelRef } from "react-resizable-panels";
import * as Tooltip from "@radix-ui/react-tooltip";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Upload } from "lucide-react";
import { TopBar } from "./components/TopBar";
import { StatusBar } from "./components/StatusBar";
import { DragGhost } from "./components/DragGhost";
import { StudioSidebar } from "./components/StudioSidebar";
import { ProgramMonitor } from "./features/preview/components/ProgramMonitor";
import { Inspector } from "./features/inspector/components/Inspector";
import { Timeline } from "./features/timeline/components/Timeline";
import { EasyWorkspace } from "./features/easy-mode/components/EasyWorkspace";
import { useEditorStore } from "./stores/useEditorStore";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { ingestNativePaths, isTauriEnv } from "./engine/mediaLoader";
import { checkForAppUpdate } from "./services/updaterService";

const ExportModal = lazy(() =>
  import("./components/ExportModal").then((m) => ({ default: m.ExportModal }))
);
const ShortcutsModal = lazy(() =>
  import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal }))
);
const UpdateModal = lazy(() =>
  import("./components/UpdateModal").then((m) => ({ default: m.UpdateModal }))
);

type LayoutMode = "wide" | "medium" | "compact";

function getLayoutMode(width: number): LayoutMode {
  if (width >= 1024) return "wide";
  if (width >= 720) return "medium";
  return "compact";
}

export function App() {
  const editorMode = useEditorStore((s) => s.editorMode);
  const dragPayload = useEditorStore((s) => s.dragPayload);
  const setDragPayload = useEditorStore((s) => s.setDragPayload);
  const setDragCursor = useEditorStore((s) => s.setDragCursor);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const isLeftDrawerOpen = useEditorStore((s) => s.isLeftDrawerOpen);
  const setLeftDrawerOpen = useEditorStore((s) => s.setLeftDrawerOpen);
  const isInspectorOpen = useEditorStore((s) => s.isInspectorOpen);
  const setInspectorOpen = useEditorStore((s) => s.setInspectorOpen);
  const isExportOpen = useEditorStore((s) => s.isExportOpen);
  const isShortcutsOpen = useEditorStore((s) => s.isShortcutsOpen);
  const isUpdateOpen = useEditorStore((s) => s.isUpdateOpen);

  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() =>
    getLayoutMode(typeof window !== "undefined" ? window.innerWidth : 1280)
  );
  const [sideTab, setSideTab] = useState<"studio" | "inspector">("studio");
  const [compactTab, setCompactTab] = useState<"program" | "studio" | "inspector">("program");
  const [isNativeFileDragOver, setIsNativeFileDragOver] = useState(false);

  const wideGroupRef = useGroupRef();
  const leftPanelRef = usePanelRef();
  const rightPanelRef = usePanelRef();
  const mediumSidePanelRef = usePanelRef();
  const lastLeftPctRef = useRef(21.5);
  const lastRightPctRef = useRef(21);

  const applyWideDockState = useCallback(
    (side: "left" | "right", open: boolean) => {
      const group = wideGroupRef.current;
      if (!group) {
        const panel = side === "left" ? leftPanelRef.current : rightPanelRef.current;
        if (panel) {
          if (open) panel.expand();
          else panel.collapse();
        }
        return;
      }

      const layout = group.getLayout();
      const leftCur = layout["left-dock"] ?? 0;
      const centerCur = layout["center-dock"] ?? 100;
      const rightCur = layout["right-dock"] ?? 0;

      if (side === "left") {
        if (!open) {
          if (leftCur > 1) lastLeftPctRef.current = leftCur;
          group.setLayout({
            "left-dock": 0,
            "center-dock": centerCur + leftCur,
            "right-dock": rightCur,
          });
        } else if (leftCur <= 1) {
          const target = Math.min(lastLeftPctRef.current || 21.5, Math.max(15, centerCur - 30));
          group.setLayout({
            "left-dock": target,
            "center-dock": Math.max(25, centerCur - target),
            "right-dock": rightCur,
          });
        }
      } else {
        if (!open) {
          if (rightCur > 1) lastRightPctRef.current = rightCur;
          group.setLayout({
            "left-dock": leftCur,
            "center-dock": centerCur + rightCur,
            "right-dock": 0,
          });
        } else if (rightCur <= 1) {
          const target = Math.min(lastRightPctRef.current || 21, Math.max(15, centerCur - 30));
          group.setLayout({
            "left-dock": leftCur,
            "center-dock": Math.max(25, centerCur - target),
            "right-dock": target,
          });
        }
      }
    },
    [wideGroupRef, leftPanelRef, rightPanelRef]
  );

  useKeyboardShortcuts();

  // Auto-check for app updates silently 1.5s after startup (same behavior as CekcokDraw)
  useEffect(() => {
    if (!isTauriEnv()) return;
    const timer = setTimeout(() => {
      checkForAppUpdate()
        .then((info) => {
          if (info.available) {
            useEditorStore.getState().setUpdateOpen(true);
          }
        })
        .catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  // Track responsive breakpoint for window resizing
  useEffect(() => {
    const onResize = () => setLayoutMode(getLayoutMode(window.innerWidth));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Sync imperative collapsible panels when store drawer flags change externally (e.g. setLeftDrawerTab)
  useEffect(() => {
    if (layoutMode === "wide") {
      const panel = leftPanelRef.current;
      if (!panel) return;
      const collapsed = panel.isCollapsed();
      if (isLeftDrawerOpen && collapsed) applyWideDockState("left", true);
      else if (!isLeftDrawerOpen && !collapsed) applyWideDockState("left", false);
      return;
    }
    const panel = mediumSidePanelRef.current;
    if (!panel) return;
    const collapsed = panel.isCollapsed();
    if (isLeftDrawerOpen && collapsed) panel.expand();
    else if (!isLeftDrawerOpen && !collapsed) panel.collapse();
  }, [isLeftDrawerOpen, layoutMode, leftPanelRef, mediumSidePanelRef, applyWideDockState]);

  useEffect(() => {
    if (layoutMode !== "wide") return;
    const panel = rightPanelRef.current;
    if (!panel) return;
    const collapsed = panel.isCollapsed();
    if (isInspectorOpen && collapsed) applyWideDockState("right", true);
    else if (!isInspectorOpen && !collapsed) applyWideDockState("right", false);
  }, [isInspectorOpen, layoutMode, rightPanelRef, applyWideDockState]);

  // Native Tauri v2 OS / Finder file drag-and-drop onto the application window
  useEffect(() => {
    if (!isTauriEnv()) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    void getCurrentWindow()
      .onDragDropEvent(async (event) => {
        if (!active) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsNativeFileDragOver(true);
        } else if (payload.type === "leave") {
          setIsNativeFileDragOver(false);
        } else if (payload.type === "drop") {
          setIsNativeFileDragOver(false);
          if (!payload.paths?.length) return;
          const store = useEditorStore.getState();
          const taskId = `import-drop-${Date.now()}`;
          store.upsertBackgroundTask({
            id: taskId,
            label: `Importing ${payload.paths.length} file${payload.paths.length > 1 ? "s" : ""}...`,
          });
          try {
            const loaded = await ingestNativePaths(
              payload.paths,
              (id, patch) => useEditorStore.getState().updateAsset(id, patch),
              (msg) => {
                if (msg) {
                  useEditorStore.getState().upsertBackgroundTask({ id: taskId, label: msg });
                }
              },
              store.lowResProxyMode
            );
            const latest = useEditorStore.getState();
            if (loaded.length > 0) {
              latest.addAssets(loaded);
              if (latest.editorMode === "easy") {
                for (const asset of loaded) latest.appendAssetToTimeline(asset);
              } else {
                latest.setLeftDrawerTab("media");
              }
              latest.showToast(`Imported ${loaded.length} media file${loaded.length > 1 ? "s" : ""}`);
            } else {
              latest.showToast("No supported media files found");
            }
          } finally {
            useEditorStore.getState().removeBackgroundTask(taskId);
          }
        }
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {
        // Ignore if window listener unavailable
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  // Global pointer tracker while dragging an asset from Media Bin to Timeline
  useEffect(() => {
    if (!dragPayload) return;

    const onMove = (e: PointerEvent) => {
      setDragCursor({ x: e.clientX, y: e.clientY });
    };
    const onStopImmediate = () => {
      setDragPayload(null);
      setDragCursor(null);
    };
    const onPointerUp = () => {
      // Allow Timeline's pointerup listener to consume dragPayload synchronously first
      requestAnimationFrame(() => {
        setDragPayload(null);
        setDragCursor(null);
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onStopImmediate();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onStopImmediate);
    window.addEventListener("blur", onStopImmediate);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onStopImmediate);
      window.removeEventListener("blur", onStopImmediate);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [dragPayload, setDragPayload, setDragCursor]);

  const handleToggleLeftDock = () => {
    const next = !isLeftDrawerOpen;
    setLeftDrawerOpen(next);
    if (layoutMode === "wide") {
      applyWideDockState("left", next);
    } else {
      const panel = mediumSidePanelRef.current;
      if (panel) {
        if (next) panel.expand();
        else panel.collapse();
      }
    }
  };

  const handleToggleRightDock = () => {
    const next = !isInspectorOpen;
    setInspectorOpen(next);
    if (layoutMode === "wide") {
      applyWideDockState("right", next);
    }
  };

  return (
    <Tooltip.Provider delayDuration={320}>
      <div className="flex flex-col h-dvh w-dvw overflow-hidden bg-[var(--background)] text-[var(--foreground)] select-none relative">
        {/* Shared Crisp Desktop Studio Header (unified across Pro & Easy modes) */}
        <TopBar
          layoutMode={layoutMode}
          showLeftDock={isLeftDrawerOpen}
          showRightDock={isInspectorOpen}
          onToggleLeftDock={handleToggleLeftDock}
          onToggleRightDock={handleToggleRightDock}
        />

        {editorMode === "easy" ? (
          <EasyWorkspace />
        ) : (
          <main className="flex-1 min-h-0 bg-[var(--background)] relative overflow-hidden">
            <Group id="pro-vertical" orientation="vertical" className="h-full w-full">
              {/* Upper Dock: Studio Sidebar | Program Monitor | Inspector */}
              <Panel id="pro-upper" defaultSize="62%" minSize="30%">
                {layoutMode === "wide" && (
                  <Group
                    id="pro-wide-horizontal"
                    groupRef={wideGroupRef}
                    orientation="horizontal"
                    className="h-full w-full"
                  >
                    <Panel
                      id="left-dock"
                      panelRef={leftPanelRef}
                      defaultSize={276}
                      minSize={220}
                      maxSize={440}
                      collapsible
                      collapsedSize={0}
                      onResize={(size) => {
                        const collapsed = size.inPixels <= 2;
                        if (!collapsed && size.asPercentage > 1) {
                          lastLeftPctRef.current = size.asPercentage;
                        }
                        if (collapsed === isLeftDrawerOpen) {
                          setLeftDrawerOpen(!collapsed);
                        }
                      }}
                    >
                      <StudioSidebar />
                    </Panel>

                    <Separator className="w-[1px] cursor-col-resize" />

                    <Panel id="center-dock" minSize={320}>
                      <ProgramMonitor />
                    </Panel>

                    <Separator className="w-[1px] cursor-col-resize" />

                    <Panel
                      id="right-dock"
                      panelRef={rightPanelRef}
                      defaultSize={270}
                      minSize={220}
                      maxSize={390}
                      collapsible
                      collapsedSize={0}
                      onResize={(size) => {
                        const collapsed = size.inPixels <= 2;
                        if (!collapsed && size.asPercentage > 1) {
                          lastRightPctRef.current = size.asPercentage;
                        }
                        if (collapsed === isInspectorOpen) {
                          setInspectorOpen(!collapsed);
                        }
                      }}
                    >
                      <Inspector />
                    </Panel>
                  </Group>
                )}

                {layoutMode === "medium" && (
                  <Group id="pro-medium-horizontal" orientation="horizontal" className="h-full w-full">
                    <Panel
                      id="medium-side"
                      panelRef={mediumSidePanelRef}
                      defaultSize={292}
                      minSize={230}
                      maxSize={420}
                      collapsible
                      collapsedSize={0}
                      onResize={(size) => {
                        const collapsed = size.inPixels <= 2;
                        if (collapsed === isLeftDrawerOpen) {
                          setLeftDrawerOpen(!collapsed);
                        }
                      }}
                    >
                      <div className="flex flex-col h-full overflow-hidden bg-[var(--panel-bg)]">
                        <div className="h-[30px] px-1.5 flex items-center gap-1 bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
                          <button
                            type="button"
                            aria-pressed={sideTab === "studio"}
                            onClick={() => setSideTab("studio")}
                            className={`flex-1 h-[22px] rounded-[4px] text-[10px] font-medium transition-colors cursor-pointer ${
                              sideTab === "studio"
                                ? "bg-[var(--panel-elevated)] text-white border border-[var(--panel-border-strong)]"
                                : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            Library
                          </button>
                          <button
                            type="button"
                            aria-pressed={sideTab === "inspector"}
                            onClick={() => setSideTab("inspector")}
                            className={`flex-1 h-[22px] rounded-[4px] text-[10px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                              sideTab === "inspector"
                                ? "bg-[var(--panel-elevated)] text-white border border-[var(--panel-border-strong)]"
                                : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            <span>Inspector</span>
                            {selectedClipId && (
                              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                            )}
                          </button>
                        </div>
                        <div className="flex-1 min-h-0">
                          {sideTab === "studio" ? <StudioSidebar /> : <Inspector />}
                        </div>
                      </div>
                    </Panel>

                    <Separator className="w-[1px] cursor-col-resize" />

                    <Panel id="medium-program" minSize={300}>
                      <ProgramMonitor />
                    </Panel>
                  </Group>
                )}

                {layoutMode === "compact" && (
                  <div className="flex flex-col h-full w-full overflow-hidden">
                    <div className="h-[30px] px-2 flex items-center gap-1 bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
                      {(
                        [
                          { id: "program", label: "Preview" },
                          { id: "studio", label: "Library" },
                          { id: "inspector", label: "Inspector" },
                        ] as const
                      ).map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          aria-pressed={compactTab === t.id}
                          onClick={() => setCompactTab(t.id)}
                          className={`flex-1 h-[22px] rounded-[4px] text-[10px] font-medium transition-colors cursor-pointer ${
                            compactTab === t.id
                              ? "bg-[var(--panel-elevated)] text-white border border-[var(--panel-border-strong)]"
                              : "text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex-1 min-h-0">
                      {compactTab === "program" && <ProgramMonitor />}
                      {compactTab === "studio" && <StudioSidebar />}
                      {compactTab === "inspector" && <Inspector />}
                    </div>
                  </div>
                )}
              </Panel>

              <Separator className="h-[1px] cursor-row-resize" />

              {/* Lower Dock: Full-Width Multi-Track Timeline */}
              <Panel id="pro-timeline" defaultSize="38%" minSize="22%" maxSize="68%">
                <div className="flex h-full w-full overflow-hidden">
                  <Timeline />
                </div>
              </Panel>
            </Group>
          </main>
        )}

        {/* Crisp Desktop Status Bar */}
        <StatusBar />

        {/* Native OS File Drag-and-Drop Overlay */}
        {isNativeFileDragOver && (
          <div className="pointer-events-none fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-6">
            <div className="px-6 py-5 rounded-lg bg-[var(--panel-header)] border border-[var(--accent)] shadow-2xl flex flex-col items-center gap-2 text-center">
              <div className="w-9 h-9 rounded-md bg-[var(--accent-soft)] text-[var(--accent-hover)] flex items-center justify-center">
                <Upload size={18} aria-hidden="true" />
              </div>
              <div className="text-[12.5px] font-semibold text-white">
                Drop media files to import
              </div>
              <div className="text-[10.5px] text-zinc-400">
                Video, audio, and images will be added to your project library
              </div>
            </div>
          </div>
        )}

        {/* Shared Floating Overlays & Dialogs */}
        <DragGhost />
        {isExportOpen && (
          <Suspense fallback={null}>
            <ExportModal />
          </Suspense>
        )}
        {isShortcutsOpen && (
          <Suspense fallback={null}>
            <ShortcutsModal />
          </Suspense>
        )}
        {isUpdateOpen && (
          <Suspense fallback={null}>
            <UpdateModal />
          </Suspense>
        )}
      </div>
    </Tooltip.Provider>
  );
}

export default App;
