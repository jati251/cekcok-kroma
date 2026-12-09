import { lazy, Suspense, useEffect, useState } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Upload } from "lucide-react";
import { TopBar } from "./components/TopBar";
import { StatusBar } from "./components/StatusBar";
import { DragGhost } from "./components/DragGhost";
import type { LayoutMode } from "./components/ProWorkspace";
import { useEditorStore } from "./stores/useEditorStore";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { ingestNativePaths, isTauriEnv } from "./engine/mediaLoader";
import { checkForAppUpdate } from "./services/updaterService";

const ProWorkspace = lazy(() =>
  import("./components/ProWorkspace").then((m) => ({ default: m.ProWorkspace }))
);
const EasyWorkspace = lazy(() =>
  import("./features/easy-mode/components/EasyWorkspace").then((m) => ({
    default: m.EasyWorkspace,
  }))
);
const ExportModal = lazy(() =>
  import("./components/ExportModal").then((m) => ({ default: m.ExportModal }))
);
const ShortcutsModal = lazy(() =>
  import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal }))
);
const UpdateModal = lazy(() =>
  import("./components/UpdateModal").then((m) => ({ default: m.UpdateModal }))
);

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
  const [isNativeFileDragOver, setIsNativeFileDragOver] = useState(false);

  useKeyboardShortcuts();

  // Auto-check for app updates silently 1.5s after startup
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

  // Global drag-cancel cleanup while dragging an asset from Media Bin to Timeline
  // (Pointer coordinates are tracked directly in DragGhost's DOM without Zustand writes)
  useEffect(() => {
    if (!dragPayload) return;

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

    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onStopImmediate);
    window.addEventListener("blur", onStopImmediate);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onStopImmediate);
      window.removeEventListener("blur", onStopImmediate);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [dragPayload, setDragPayload, setDragCursor]);

  const handleToggleLeftDock = () => setLeftDrawerOpen(!isLeftDrawerOpen);
  const handleToggleRightDock = () => setInspectorOpen(!isInspectorOpen);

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

        <Suspense fallback={<main className="flex-1 min-h-0 bg-[var(--background)]" />}>
          {editorMode === "easy" ? (
            <EasyWorkspace />
          ) : (
            <ProWorkspace layoutMode={layoutMode} />
          )}
        </Suspense>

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
