import { useState } from "react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { LeftDrawerTab } from "../../../types/editor";
import { StudioSidebar } from "../../../components/StudioSidebar";
import { EasyStage } from "./EasyStage";
import { EasyStoryboard } from "./EasyStoryboard";
import { EasyDock, EasyOverlayDrawer } from "./EasyDock";

/**
 * Lightweight desktop storyboard workspace for Easy Mode.
 * Shares the unified TopBar and StatusBar chrome from App.tsx so switching
 * Easy <-> Pro feels seamless, zero-clutter, and preserves all project state.
 */
export function EasyWorkspace() {
  const setLeftDrawerTab = useEditorStore((s) => s.setLeftDrawerTab);
  const [drawerTab, setDrawerTab] = useState<LeftDrawerTab | null>(null);

  const handleOpenDrawer = (tab: LeftDrawerTab) => {
    if (drawerTab === tab) {
      setDrawerTab(null);
      return;
    }
    setLeftDrawerTab(tab);
    setDrawerTab(tab);
  };

  return (
    <main className="flex-1 min-h-0 flex flex-col bg-[var(--background)] text-[var(--foreground)] overflow-hidden relative">
      {/* 1. Matte Studio Video Stage + Scrub Bar */}
      <EasyStage onOpenTemplates={() => handleOpenDrawer("templates")} />

      {/* 2. Draggable Visual Storyboard Strip */}
      <EasyStoryboard />

      {/* 3. Compact Desktop Tool Dock + Contextual Quick-Edit Tray */}
      <EasyDock activeDrawer={drawerTab} onOpenDrawer={handleOpenDrawer} />

      {/* On-Demand Left Slide-Over Drawer for Media Library / Templates */}
      {drawerTab && (
        <EasyOverlayDrawer title={drawerTab} onClose={() => setDrawerTab(null)}>
          <StudioSidebar hideRail />
        </EasyOverlayDrawer>
      )}
    </main>
  );
}
