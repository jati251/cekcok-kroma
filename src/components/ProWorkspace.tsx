import { useCallback, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator, useGroupRef, usePanelRef } from "react-resizable-panels";
import { StudioSidebar } from "./StudioSidebar";
import { ProgramMonitor } from "../features/preview/components/ProgramMonitor";
import { Inspector } from "../features/inspector/components/Inspector";
import { Timeline } from "../features/timeline/components/Timeline";
import { useEditorStore } from "../stores/useEditorStore";

export type LayoutMode = "wide" | "medium" | "compact";

interface ProWorkspaceProps {
  layoutMode: LayoutMode;
}

export function ProWorkspace({ layoutMode }: ProWorkspaceProps) {
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const isLeftDrawerOpen = useEditorStore((s) => s.isLeftDrawerOpen);
  const setLeftDrawerOpen = useEditorStore((s) => s.setLeftDrawerOpen);
  const isInspectorOpen = useEditorStore((s) => s.isInspectorOpen);
  const setInspectorOpen = useEditorStore((s) => s.setInspectorOpen);

  const [sideTab, setSideTab] = useState<"studio" | "inspector">("studio");
  const [compactTab, setCompactTab] = useState<"program" | "studio" | "inspector">("program");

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

  // Sync imperative collapsible panels when store drawer flags change (TopBar toggle or setLeftDrawerTab)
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

  return (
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
  );
}
