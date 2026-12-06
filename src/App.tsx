import { useEffect, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import * as Tooltip from "@radix-ui/react-tooltip";
import { TopBar } from "./components/TopBar";
import { StatusBar } from "./components/StatusBar";
import { DragGhost } from "./components/DragGhost";
import { ExportModal } from "./components/ExportModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { MediaBin } from "./features/media-bin/components/MediaBin";
import { ProgramMonitor } from "./features/preview/components/ProgramMonitor";
import { Inspector } from "./features/inspector/components/Inspector";
import { Toolbar } from "./features/toolbar/components/Toolbar";
import { Timeline } from "./features/timeline/components/Timeline";
import { useEditorStore } from "./stores/useEditorStore";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";

type LayoutMode = "wide" | "medium" | "compact";

function getLayoutMode(width: number): LayoutMode {
  if (width >= 1024) return "wide";
  if (width >= 700) return "medium";
  return "compact";
}

export function App() {
  const dragPayload = useEditorStore((s) => s.dragPayload);
  const setDragPayload = useEditorStore((s) => s.setDragPayload);
  const setDragCursor = useEditorStore((s) => s.setDragCursor);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);

  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() =>
    getLayoutMode(typeof window !== "undefined" ? window.innerWidth : 1280)
  );
  const [showLeftDock, setShowLeftDock] = useState(true);
  const [showRightDock, setShowRightDock] = useState(true);
  const [sideTab, setSideTab] = useState<"media" | "inspector">("media");
  const [compactTab, setCompactTab] = useState<"program" | "media" | "inspector">("program");

  useKeyboardShortcuts();

  // Track window width for responsive desktop breakpoints
  useEffect(() => {
    const onResize = () => setLayoutMode(getLayoutMode(window.innerWidth));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // In medium mode, auto-switch left side dock to Inspector when selecting a clip
  useEffect(() => {
    if (layoutMode === "medium" && selectedClipId) {
      setSideTab("inspector");
    }
  }, [selectedClipId, layoutMode]);

  // Global pointer tracker while dragging an asset from Media Bin
  useEffect(() => {
    if (!dragPayload) return;

    const onMove = (e: PointerEvent) => {
      setDragCursor({ x: e.clientX, y: e.clientY });
    };
    const onUp = () => {
      setTimeout(() => {
        setDragPayload(null);
        setDragCursor(null);
      }, 40);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragPayload, setDragPayload, setDragCursor]);

  return (
    <Tooltip.Provider delayDuration={350}>
      <div className="flex flex-col h-screen w-screen overflow-hidden bg-[var(--background)] text-[var(--foreground)] select-none">
        {/* Native-Style Desktop Menu Bar */}
        <TopBar
          layoutMode={layoutMode}
          showLeftDock={showLeftDock}
          showRightDock={showRightDock}
          onToggleLeftDock={() => setShowLeftDock((v) => !v)}
          onToggleRightDock={() => setShowRightDock((v) => !v)}
        />

        {/* Docked Resizable Workspace */}
        <div className="flex-1 min-h-0 p-[3px] bg-[#0f0f11]">
          <Group orientation="vertical" className="h-full w-full">
            {/* Upper Workspace Row */}
            <Panel defaultSize="62%" minSize="30%">
              {layoutMode === "wide" && (
                <Group key="wide-group" orientation="horizontal" className="h-full w-full">
                  {showLeftDock && (
                    <>
                      <Panel id="left-dock" defaultSize="22%" minSize="15%" maxSize="40%">
                        <MediaBin />
                      </Panel>
                      <Separator className="w-[3px] cursor-col-resize" />
                    </>
                  )}

                  <Panel id="center-dock" defaultSize="54%" minSize="28%">
                    <ProgramMonitor />
                  </Panel>

                  {showRightDock && (
                    <>
                      <Separator className="w-[3px] cursor-col-resize" />
                      <Panel id="right-dock" defaultSize="24%" minSize="16%" maxSize="42%">
                        <Inspector />
                      </Panel>
                    </>
                  )}
                </Group>
              )}

              {layoutMode === "medium" && (
                <Group key="medium-group" orientation="horizontal" className="h-full w-full">
                  {showLeftDock && (
                    <>
                      <Panel id="medium-side" defaultSize="34%" minSize="24%" maxSize="50%">
                        <div className="flex flex-col h-full overflow-hidden">
                          {/* Compact Dock Mode Switcher */}
                          <div className="h-6 flex bg-[#16161a] border-x border-t border-[var(--panel-border)] shrink-0">
                            <button
                              onClick={() => setSideTab("media")}
                              className={`flex-1 text-[10px] font-medium border-r border-[var(--panel-border)] ${
                                sideTab === "media"
                                  ? "bg-[#222229] text-white"
                                  : "text-zinc-500 hover:text-zinc-300"
                              }`}
                            >
                              Media &amp; Effects
                            </button>
                            <button
                              onClick={() => setSideTab("inspector")}
                              className={`flex-1 text-[10px] font-medium ${
                                sideTab === "inspector"
                                  ? "bg-[#222229] text-white"
                                  : "text-zinc-500 hover:text-zinc-300"
                              }`}
                            >
                              Effect Controls
                            </button>
                          </div>
                          <div className="flex-1 min-h-0">
                            {sideTab === "media" ? <MediaBin /> : <Inspector />}
                          </div>
                        </div>
                      </Panel>
                      <Separator className="w-[3px] cursor-col-resize" />
                    </>
                  )}

                  <Panel id="medium-program" defaultSize="66%" minSize="40%">
                    <ProgramMonitor />
                  </Panel>
                </Group>
              )}

              {layoutMode === "compact" && (
                <div className="flex flex-col h-full w-full overflow-hidden">
                  <div className="h-6 flex bg-[#16161a] border-x border-t border-[var(--panel-border)] shrink-0">
                    {(
                      [
                        { id: "program", label: "Program" },
                        { id: "media", label: "Project Media" },
                        { id: "inspector", label: "Effect Controls" },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        onClick={() => setCompactTab(t.id)}
                        className={`flex-1 text-[10px] font-medium border-r last:border-r-0 border-[var(--panel-border)] ${
                          compactTab === t.id
                            ? "bg-[#222229] text-white border-t-2 border-t-[#3b82f6]"
                            : "text-zinc-500 hover:text-zinc-300"
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex-1 min-h-0">
                    {compactTab === "program" && <ProgramMonitor />}
                    {compactTab === "media" && <MediaBin />}
                    {compactTab === "inspector" && <Inspector />}
                  </div>
                </div>
              )}
            </Panel>

            <Separator className="h-[3px] cursor-row-resize" />

            {/* Lower Dock: Tools + Multi-Track Timeline */}
            <Panel defaultSize="38%" minSize="22%">
              <div className="flex h-full w-full overflow-hidden border border-[var(--panel-border)] bg-[var(--panel-bg)]">
                <Toolbar />
                <Timeline />
              </div>
            </Panel>
          </Group>
        </div>

        {/* Native-Style Bottom Status Bar */}
        <StatusBar />

        {/* Floating Overlays & Dialogs */}
        <DragGhost />
        <ExportModal />
        <ShortcutsModal />
      </div>
    </Tooltip.Provider>
  );
}

export default App;
