import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useEditorStore } from "../stores/useEditorStore";
import { sharedAudioEngine } from "../engine/audioEngine";
import { isTauriEnv } from "../engine/mediaLoader";
import { getLivePlayhead } from "../engine/playbackClock";

const SHUTTLE_FORWARD = [1, 2, 4] as const;
const SHUTTLE_REVERSE = [-1, -2, -4] as const;

function togglePlayPause(): void {
  const st = useEditorStore.getState();
  const totalDur = st.sequenceDuration;
  if (!st.isPlaying && totalDur <= 0.01) {
    st.showToast("Add media or choose a template first");
    return;
  }
  sharedAudioEngine.resume();
  if (!st.isPlaying) {
    st.setPlaybackRate(1);
    if (getLivePlayhead() >= totalDur - 0.05) {
      st.setPlayheadPosition(st.inPoint ?? 0);
    }
    st.setIsPlaying(true);
  } else {
    st.setIsPlaying(false);
  }
}

export function useKeyboardShortcuts() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const st = useEditorStore.getState();

      // Block timeline/editing shortcuts while a modal dialog is open
      if (st.isExportOpen || st.isShortcutsOpen || st.isUpdateOpen) {
        if (e.key === "?" && st.isShortcutsOpen) {
          st.setShortcutsOpen(false);
        }
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      // Escape: reset tool to selection or clear clip selection
      if (e.key === "Escape") {
        if (st.dragPayload) {
          st.setDragPayload(null);
          st.setDragCursor(null);
          return;
        }
        if (st.activeTool !== "selection") {
          st.setActiveTool("selection");
        } else if (st.selectedClipId || st.selectedClipIds.length > 0) {
          st.setSelectedClipId(null);
        }
        return;
      }

      // Undo / Redo
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
        return;
      }
      if (mod && key === "y") {
        e.preventDefault();
        st.redo();
        return;
      }

      // Select All Clips (Cmd/Ctrl+A)
      if (mod && key === "a" && st.editorMode === "pro") {
        e.preventDefault();
        st.selectAllClips();
        return;
      }

      // Split at Playhead (Cmd/Ctrl+K or Cmd/Ctrl+B)
      if (mod && (key === "k" || key === "b")) {
        e.preventDefault();
        st.splitAtPlayhead();
        return;
      }

      // Duplicate Clip (Cmd/Ctrl+D)
      if (mod && key === "d") {
        e.preventDefault();
        if (st.selectedClipId) st.duplicateClip(st.selectedClipId);
        return;
      }

      // Play / Pause (Space)
      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
        return;
      }

      // J / K / L Shuttle Controls (standard NLE transport)
      if (!mod && !e.shiftKey && !e.altKey && key === "k") {
        e.preventDefault();
        st.setPlaybackRate(1);
        st.setIsPlaying(false);
        return;
      }
      if (!mod && !e.shiftKey && !e.altKey && key === "l") {
        e.preventDefault();
        const totalDur = st.sequenceDuration;
        if (totalDur <= 0.01) {
          st.showToast("Add media or choose a template first");
          return;
        }
        sharedAudioEngine.resume();
        if (!st.isPlaying || st.playbackRate < 0) {
          if (getLivePlayhead() >= totalDur - 0.05) {
            st.setPlayheadPosition(st.inPoint ?? 0);
          }
          st.setPlaybackRate(1);
          st.setIsPlaying(true);
        } else {
          const idx = SHUTTLE_FORWARD.indexOf(
            st.playbackRate as (typeof SHUTTLE_FORWARD)[number]
          );
          const nextRate =
            idx >= 0 && idx < SHUTTLE_FORWARD.length - 1
              ? SHUTTLE_FORWARD[idx + 1]
              : SHUTTLE_FORWARD[SHUTTLE_FORWARD.length - 1];
          st.setPlaybackRate(nextRate);
          st.showToast(`Shuttle ${nextRate}x`);
        }
        return;
      }
      if (!mod && !e.shiftKey && !e.altKey && key === "j") {
        e.preventDefault();
        const totalDur = st.sequenceDuration;
        if (totalDur <= 0.01) return;
        sharedAudioEngine.resume();
        if (!st.isPlaying || st.playbackRate > 0) {
          st.setPlaybackRate(-1);
          st.setIsPlaying(true);
          st.showToast("Shuttle -1x");
        } else {
          const idx = SHUTTLE_REVERSE.indexOf(
            st.playbackRate as (typeof SHUTTLE_REVERSE)[number]
          );
          const nextRate =
            idx >= 0 && idx < SHUTTLE_REVERSE.length - 1
              ? SHUTTLE_REVERSE[idx + 1]
              : SHUTTLE_REVERSE[SHUTTLE_REVERSE.length - 1];
          st.setPlaybackRate(nextRate);
          st.showToast(`Shuttle ${nextRate}x`);
        }
        return;
      }

      // Shift+L: Toggle Linked Selection
      if (!mod && e.shiftKey && key === "l") {
        st.toggleLinkedSelection();
        st.showToast(`Linked Selection ${!st.linkedSelection ? "ON" : "OFF"}`);
        return;
      }

      // Shift+Z (without mod) or \: Zoom Timeline to Fit
      if ((!mod && e.shiftKey && key === "z") || (!mod && e.key === "\\")) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("kroma:timeline-fit"));
        return;
      }

      // Tools (Pro mode supports Razor/Hand; Easy mode keeps selection simple)
      if (!mod && !e.shiftKey && key === "v") {
        st.setActiveTool("selection");
        return;
      }
      if (!mod && !e.shiftKey && (key === "c" || key === "b") && st.editorMode === "pro") {
        st.setActiveTool("razor");
        return;
      }
      if (!mod && !e.shiftKey && key === "h" && st.editorMode === "pro") {
        st.setActiveTool("hand");
        return;
      }
      if (!mod && !e.shiftKey && key === "t") {
        e.preventDefault();
        st.addTextClip();
        st.showToast("Added Title overlay at playhead");
        return;
      }
      if (!mod && !e.shiftKey && key === "q") {
        e.preventDefault();
        st.trimToPlayhead("left", true);
        return;
      }
      if (!mod && !e.shiftKey && key === "w") {
        e.preventDefault();
        st.trimToPlayhead("right", true);
        return;
      }
      if (!mod && !e.shiftKey && key === "s") {
        st.toggleSnapping();
        st.showToast(`Snapping ${!st.isSnapping ? "ON" : "OFF"}`);
        return;
      }

      // Mark In / Out (Pro mode) & Alt+X to clear
      if (!mod && !e.shiftKey && key === "i" && st.editorMode === "pro") {
        st.setInPoint(getLivePlayhead());
        return;
      }
      if (!mod && !e.shiftKey && key === "o" && st.editorMode === "pro") {
        st.setOutPoint(getLivePlayhead());
        return;
      }
      if (e.altKey && key === "x" && st.editorMode === "pro") {
        st.setInPoint(null);
        st.setOutPoint(null);
        st.showToast("Cleared In/Out points");
        return;
      }

      // Delete / Ripple Delete
      if (e.key === "Delete" || e.key === "Backspace") {
        if (st.selectedClipIds.length > 0 || st.selectedClipId) {
          e.preventDefault();
          st.deleteSelectedClips(e.shiftKey || st.editorMode === "easy");
        }
        return;
      }

      // Frame Stepping (Arrow = 1 frame, Shift+Arrow = 1 second jump)
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        const fps = Math.max(12, Math.round(st.project.fps || 30));
        st.stepFrame(e.shiftKey ? -fps : -1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        const fps = Math.max(12, Math.round(st.project.fps || 30));
        st.stepFrame(e.shiftKey ? fps : 1);
        return;
      }
      if (e.key === "Home") {
        e.preventDefault();
        st.setPlayheadPosition(0);
        return;
      }
      if (e.key === "End") {
        e.preventDefault();
        st.setPlayheadPosition(st.sequenceDuration);
        return;
      }

      // Zoom
      if (!mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        st.setZoomLevel(st.zoomLevel * 1.25);
        return;
      }
      if (!mod && e.key === "-") {
        e.preventDefault();
        st.setZoomLevel(st.zoomLevel / 1.25);
        return;
      }

      // Shortcuts modal
      if (e.key === "?") {
        st.setShortcutsOpen(!st.isShortcutsOpen);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Wire up native OS menu bar actions emitted by Tauri backend
  useEffect(() => {
    if (!isTauriEnv()) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    void listen<string>("native-menu-action", (event) => {
      const st = useEditorStore.getState();
      switch (event.payload) {
        case "new_project":
          st.newProject();
          st.showToast("New project created");
          break;
        case "open_project":
        case "save_project":
        case "save_project_as":
        case "import_media":
          window.dispatchEvent(new CustomEvent("kroma:menu-action", { detail: event.payload }));
          break;
        case "undo_action":
          st.undo();
          break;
        case "redo_action":
          st.redo();
          break;
        case "delete_clip":
          if (st.selectedClipIds.length > 0 || st.selectedClipId) {
            st.deleteSelectedClips(st.editorMode === "easy");
          }
          break;
        case "razor_cut":
          st.splitAtPlayhead();
          break;
        case "mark_in":
          st.setInPoint(getLivePlayhead());
          break;
        case "mark_out":
          st.setOutPoint(getLivePlayhead());
          break;
        case "play_pause":
          togglePlayPause();
          break;
        case "export_frame":
          st.setExportOpen(true);
          break;
        case "check_updates":
          st.setUpdateOpen(true);
          break;
        case "about_app":
          st.showToast(`Cekcok Kroma v${__APP_VERSION__} — Desktop Video Editor`);
          break;
      }
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Ignore if Tauri event bridge is unavailable
      });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);
}
