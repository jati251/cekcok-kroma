import { useEffect } from "react";
import { getSequenceDuration, useEditorStore } from "../stores/useEditorStore";
import { sharedAudioEngine } from "../engine/audioEngine";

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
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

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

      // Split at Playhead (Ctrl+K)
      if (mod && key === "k") {
        e.preventDefault();
        st.splitAtPlayhead();
        return;
      }

      // Duplicate Clip (Ctrl+D)
      if (mod && key === "d") {
        e.preventDefault();
        if (st.selectedClipId) st.duplicateClip(st.selectedClipId);
        return;
      }

      // Play / Pause
      if (e.code === "Space") {
        e.preventDefault();
        sharedAudioEngine.resume();
        st.setIsPlaying(!st.isPlaying);
        return;
      }

      // Tools
      if (!mod && key === "v") {
        st.setActiveTool("selection");
        return;
      }
      if (!mod && key === "c") {
        st.setActiveTool("razor");
        return;
      }
      if (!mod && key === "h") {
        st.setActiveTool("hand");
        return;
      }
      if (!mod && key === "t") {
        e.preventDefault();
        st.addTextClip();
        st.showToast("Added Title overlay at playhead");
        return;
      }
      if (!mod && key === "s") {
        st.toggleSnapping();
        st.showToast(`Snapping ${!st.isSnapping ? "ON" : "OFF"}`);
        return;
      }
      if (!mod && key === "l") {
        st.toggleLinkedSelection();
        st.showToast(`Linked Selection ${!st.linkedSelection ? "ON" : "OFF"}`);
        return;
      }

      // Mark In / Out
      if (!mod && key === "i") {
        st.setInPoint(st.playheadPosition);
        return;
      }
      if (!mod && key === "o") {
        st.setOutPoint(st.playheadPosition);
        return;
      }

      // Delete / Ripple Delete
      if (e.key === "Delete" || e.key === "Backspace") {
        if (st.selectedClipId) {
          e.preventDefault();
          if (e.shiftKey) st.rippleDeleteClip(st.selectedClipId);
          else st.deleteClip(st.selectedClipId);
        }
        return;
      }

      // Frame Stepping
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        st.stepFrame(e.shiftKey ? -10 : -1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        st.stepFrame(e.shiftKey ? 10 : 1);
        return;
      }
      if (e.key === "Home") {
        e.preventDefault();
        st.setPlayheadPosition(0);
        return;
      }
      if (e.key === "End") {
        e.preventDefault();
        st.setPlayheadPosition(getSequenceDuration(st.tracks));
        return;
      }

      // Zoom
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        st.setZoomLevel(st.zoomLevel * 1.25);
        return;
      }
      if (e.key === "-") {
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
}
