import { create } from "zustand";
import {
  ClipColorGrade,
  ClipTextStyle,
  ClipTransform,
  ClipTransition,
  DragCursorPosition,
  DragPayload,
  MediaAsset,
  ProjectSettings,
  TimelineClip,
  Tool,
  Track,
} from "../types/editor";
import {
  CLIP_COLORS,
  DEFAULT_COLOR_GRADE,
  DEFAULT_FPS,
  DEFAULT_PROJECT,
  DEFAULT_TEXT_STYLE,
  DEFAULT_TRACKS,
  DEFAULT_TRANSFORM,
  DEFAULT_TRANSITION,
  ZOOM_LIMITS,
} from "../constants/editor";

const MAX_HISTORY = 60;
const MIN_CLIP_DURATION = 0.1;

interface HistorySnapshot {
  tracks: Track[];
  assets: MediaAsset[];
  project: ProjectSettings;
}

function cloneTracks(tracks: Track[]): Track[] {
  return tracks.map((t) => ({
    ...t,
    items: t.items.map((c) => ({
      ...c,
      transform: { ...c.transform },
      colorGrade: { ...c.colorGrade },
      transition: { ...c.transition },
      textStyle: c.textStyle ? { ...c.textStyle } : undefined,
    })),
  }));
}

/**
 * Premiere-style non-overlapping overwrite resolution on a single track.
 * Clips that are completely covered by `incoming` are removed;
 * clips partially covered are trimmed or split around `incoming`.
 */
function resolveTrackOverlaps(items: TimelineClip[], incoming: TimelineClip): TimelineClip[] {
  const inStart = incoming.start;
  const inEnd = incoming.start + incoming.duration;
  const result: TimelineClip[] = [];

  for (const clip of items) {
    if (clip.id === incoming.id) continue;
    const cStart = clip.start;
    const cEnd = clip.start + clip.duration;

    // No overlap
    if (cEnd <= inStart + 0.001 || cStart >= inEnd - 0.001) {
      result.push(clip);
      continue;
    }

    // Completely covered -> drop
    if (cStart >= inStart && cEnd <= inEnd) {
      continue;
    }

    // Incoming splits existing clip in the middle
    if (cStart < inStart && cEnd > inEnd) {
      const leftDur = inStart - cStart;
      const rightStart = inEnd;
      const rightDur = cEnd - inEnd;
      const rightTrimShift = (rightStart - cStart) * clip.speed;

      if (leftDur >= MIN_CLIP_DURATION) {
        result.push({ ...clip, duration: leftDur });
      }
      if (rightDur >= MIN_CLIP_DURATION) {
        result.push({
          ...clip,
          id: `${clip.id}-r-${Math.random().toString(36).slice(2, 6)}`,
          start: rightStart,
          duration: rightDur,
          trimIn: clip.trimIn + rightTrimShift,
          linkedClipId: undefined,
        });
      }
      continue;
    }

    // Overlap on right side of existing clip
    if (cStart < inStart && cEnd > inStart) {
      const newDur = inStart - cStart;
      if (newDur >= MIN_CLIP_DURATION) {
        result.push({ ...clip, duration: newDur });
      }
      continue;
    }

    // Overlap on left side of existing clip
    if (cStart < inEnd && cEnd > inEnd) {
      const cutAmount = inEnd - cStart;
      const newDur = cEnd - inEnd;
      if (newDur >= MIN_CLIP_DURATION) {
        result.push({
          ...clip,
          start: inEnd,
          duration: newDur,
          trimIn: clip.trimIn + cutAmount * clip.speed,
        });
      }
    }
  }

  result.push(incoming);
  result.sort((a, b) => a.start - b.start);
  return result;
}

export function getSequenceDuration(tracks: Track[]): number {
  let maxEnd = 0;
  for (const t of tracks) {
    for (const c of t.items) {
      const end = c.start + c.duration;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return maxEnd;
}

export interface EditorStore {
  // Project settings
  project: ProjectSettings;
  setProject: (patch: Partial<ProjectSettings>) => void;

  // Assets (Media Bin)
  assets: MediaAsset[];
  addAssets: (newAssets: MediaAsset[]) => void;
  updateAsset: (id: string, patch: Partial<MediaAsset>) => void;
  removeAsset: (id: string) => void;

  // Tracks & Clips
  tracks: Track[];
  addTrack: (type: "video" | "audio") => void;
  removeTrack: (trackId: string) => void;
  toggleTrackLock: (trackId: string) => void;
  toggleTrackMute: (trackId: string) => void;
  toggleTrackSolo: (trackId: string) => void;
  toggleTrackHidden: (trackId: string) => void;

  // Clip Editing Operations
  dropAssetToTimeline: (asset: MediaAsset, trackId: string, startTime: number) => void;
  addAssetAtPlayhead: (asset: MediaAsset) => void;
  addTextClip: (startTime?: number, initialText?: string) => void;
  moveClip: (clipId: string, targetTrackId: string, newStart: number) => void;
  trimClip: (
    clipId: string,
    edge: "left" | "right",
    newStart: number,
    newDuration: number,
    newTrimIn: number
  ) => void;
  splitClipAt: (clipId: string, splitTime: number) => void;
  splitAtPlayhead: () => void;
  deleteClip: (clipId: string) => void;
  rippleDeleteClip: (clipId: string) => void;
  duplicateClip: (clipId: string) => void;
  updateClip: (
    clipId: string,
    patch: Partial<TimelineClip>,
    recordHistory?: boolean
  ) => void;
  updateClipTransform: (
    clipId: string,
    patch: Partial<ClipTransform>,
    recordHistory?: boolean
  ) => void;
  updateClipColor: (
    clipId: string,
    patch: Partial<ClipColorGrade>,
    recordHistory?: boolean
  ) => void;
  updateClipTransition: (
    clipId: string,
    patch: Partial<ClipTransition>,
    recordHistory?: boolean
  ) => void;
  updateClipText: (
    clipId: string,
    patch: Partial<ClipTextStyle>,
    recordHistory?: boolean
  ) => void;
  resetClipEffects: (clipId: string) => void;

  // Selection & Tools
  activeTool: Tool;
  setActiveTool: (tool: Tool) => void;
  selectedClipId: string | null;
  setSelectedClipId: (id: string | null) => void;
  linkedSelection: boolean;
  toggleLinkedSelection: () => void;
  isSnapping: boolean;
  toggleSnapping: () => void;

  // Timeline & Playback
  playheadPosition: number;
  setPlayheadPosition: (pos: number) => void;
  zoomLevel: number;
  setZoomLevel: (zoom: number) => void;
  inPoint: number | null;
  outPoint: number | null;
  setInPoint: (pos: number | null) => void;
  setOutPoint: (pos: number | null) => void;
  stepFrame: (frames: number) => void;

  isPlaying: boolean;
  setIsPlaying: (playing: boolean) => void;
  isLooping: boolean;
  toggleLooping: () => void;
  masterVolume: number;
  setMasterVolume: (vol: number) => void;
  isMasterMuted: boolean;
  toggleMasterMute: () => void;

  // Drag from Media Bin
  dragPayload: DragPayload | null;
  setDragPayload: (payload: DragPayload | null) => void;
  dragCursor: DragCursorPosition | null;
  setDragCursor: (pos: DragCursorPosition | null) => void;

  // History (Undo/Redo)
  past: HistorySnapshot[];
  future: HistorySnapshot[];
  canUndo: () => boolean;
  canRedo: () => boolean;
  pushHistory: () => void;
  undo: () => void;
  redo: () => void;

  // UI Modals & Toast
  isExportOpen: boolean;
  setExportOpen: (open: boolean) => void;
  isShortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  toastMessage: string | null;
  showToast: (msg: string) => void;

  // Project Serialization
  newProject: () => void;
  exportProjectJSON: () => string;
  importProjectJSON: (json: string) => boolean;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function makeSnapshot(state: EditorStore): HistorySnapshot {
  return {
    tracks: cloneTracks(state.tracks),
    assets: [...state.assets],
    project: { ...state.project },
  };
}

export const useEditorStore = create<EditorStore>((set, get) => ({
  project: { ...DEFAULT_PROJECT },
  setProject: (patch) => {
    get().pushHistory();
    set((s) => ({ project: { ...s.project, ...patch } }));
  },

  assets: [],
  addAssets: (newAssets) => {
    if (newAssets.length === 0) return;
    get().pushHistory();
    set((s) => ({ assets: [...s.assets, ...newAssets] }));
  },
  updateAsset: (id, patch) => {
    set((s) => ({
      assets: s.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)),
      // Also propagate newly generated thumbnails/waveforms to existing timeline clips of this asset
      tracks: s.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) =>
          c.assetId === id
            ? {
                ...c,
                thumbnail: patch.thumbnail ?? c.thumbnail,
                thumbnails: patch.thumbnails ?? c.thumbnails,
                waveform: patch.waveform ?? c.waveform,
              }
            : c
        ),
      })),
    }));
  },
  removeAsset: (id) => {
    get().pushHistory();
    set((s) => ({
      assets: s.assets.filter((a) => a.id !== id),
    }));
  },

  tracks: cloneTracks(DEFAULT_TRACKS),

  addTrack: (type) => {
    get().pushHistory();
    set((s) => {
      const sameType = s.tracks.filter((t) => t.type === type);
      const nextNum = sameType.length + 1;
      const newTrack: Track = {
        id: `${type[0]}${nextNum}-${Date.now().toString(36).slice(-3)}`,
        name: `${type === "video" ? "V" : "A"}${nextNum}`,
        type,
        isLocked: false,
        isMuted: false,
        isSolo: false,
        isHidden: false,
        items: [],
      };
      if (type === "video") {
        // Put new video track at the top (highest overlay layer)
        return { tracks: [newTrack, ...s.tracks] };
      } else {
        // Put new audio track at the bottom
        return { tracks: [...s.tracks, newTrack] };
      }
    });
  },

  removeTrack: (trackId) => {
    const s = get();
    const target = s.tracks.find((t) => t.id === trackId);
    if (!target) return;
    const sameTypeCount = s.tracks.filter((t) => t.type === target.type).length;
    if (sameTypeCount <= 1) {
      get().showToast(`At least one ${target.type} track is required`);
      return;
    }
    get().pushHistory();
    set((st) => ({
      tracks: st.tracks.filter((t) => t.id !== trackId),
      selectedClipId: target.items.some((c) => c.id === st.selectedClipId)
        ? null
        : st.selectedClipId,
    }));
  },

  toggleTrackLock: (trackId) =>
    set((s) => ({
      tracks: s.tracks.map((t) =>
        t.id === trackId ? { ...t, isLocked: !t.isLocked } : t
      ),
    })),

  toggleTrackMute: (trackId) =>
    set((s) => ({
      tracks: s.tracks.map((t) =>
        t.id === trackId ? { ...t, isMuted: !t.isMuted } : t
      ),
    })),

  toggleTrackSolo: (trackId) =>
    set((s) => ({
      tracks: s.tracks.map((t) =>
        t.id === trackId ? { ...t, isSolo: !t.isSolo } : t
      ),
    })),

  toggleTrackHidden: (trackId) =>
    set((s) => ({
      tracks: s.tracks.map((t) =>
        t.id === trackId ? { ...t, isHidden: !t.isHidden } : t
      ),
    })),

  dropAssetToTimeline: (asset, trackId, startTime) => {
    const s = get();
    const targetTrack = s.tracks.find((t) => t.id === trackId);
    if (!targetTrack || targetTrack.isLocked) return;

    const safeStart = Math.max(0, startTime);
    const uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

    // Audio-only asset dropped on any track -> route to an audio track
    if (asset.kind === "audio") {
      const audioTrack =
        targetTrack.type === "audio"
          ? targetTrack
          : s.tracks.find((t) => t.type === "audio" && !t.isLocked);
      if (!audioTrack) return;

      get().pushHistory();
      const audioClip: TimelineClip = {
        id: `clip-a-${uid}`,
        assetId: asset.id,
        trackId: audioTrack.id,
        kind: "audio",
        name: asset.name,
        src: asset.src,
        color: CLIP_COLORS.audio,
        start: safeStart,
        duration: asset.duration,
        trimIn: 0,
        sourceDuration: asset.duration,
        speed: 1,
        volume: 1,
        muted: false,
        hasAudio: true,
        waveform: asset.waveform,
        transform: { ...DEFAULT_TRANSFORM },
        colorGrade: { ...DEFAULT_COLOR_GRADE },
        transition: { ...DEFAULT_TRANSITION },
      };

      set((st) => ({
        tracks: st.tracks.map((t) =>
          t.id === audioTrack.id
            ? { ...t, items: resolveTrackOverlaps(t.items, audioClip) }
            : t
        ),
        selectedClipId: audioClip.id,
      }));
      return;
    }

    // Video or Image asset -> route to video track
    const videoTrack =
      targetTrack.type === "video"
        ? targetTrack
        : s.tracks.find((t) => t.type === "video" && !t.isLocked);
    if (!videoTrack) return;

    get().pushHistory();

    const videoClipId = `clip-v-${uid}`;
    const audioClipId = `clip-a-${uid}`;
    const shouldPairAudio = asset.kind === "video" && asset.hasAudio;
    const pairedAudioTrack = shouldPairAudio
      ? s.tracks.find((t) => t.type === "audio" && !t.isLocked)
      : undefined;

    const videoClip: TimelineClip = {
      id: videoClipId,
      assetId: asset.id,
      trackId: videoTrack.id,
      kind: asset.kind,
      name: asset.name,
      src: asset.src,
      color: asset.kind === "image" ? CLIP_COLORS.image : CLIP_COLORS.video,
      start: safeStart,
      duration: asset.duration,
      trimIn: 0,
      sourceDuration: asset.kind === "image" ? 3600 : asset.duration,
      speed: 1,
      volume: 1,
      muted: false,
      linkedClipId: pairedAudioTrack ? audioClipId : undefined,
      hasAudio: asset.hasAudio,
      width: asset.width,
      height: asset.height,
      thumbnail: asset.thumbnail,
      thumbnails: asset.thumbnails,
      transform: { ...DEFAULT_TRANSFORM },
      colorGrade: { ...DEFAULT_COLOR_GRADE },
      transition: { ...DEFAULT_TRANSITION },
    };

    const audioClip: TimelineClip | null = pairedAudioTrack
      ? {
          id: audioClipId,
          assetId: asset.id,
          trackId: pairedAudioTrack.id,
          kind: "audio",
          name: asset.name,
          src: asset.src,
          color: CLIP_COLORS.audio,
          start: safeStart,
          duration: asset.duration,
          trimIn: 0,
          sourceDuration: asset.duration,
          speed: 1,
          volume: 1,
          muted: false,
          linkedClipId: videoClipId,
          hasAudio: true,
          waveform: asset.waveform,
          transform: { ...DEFAULT_TRANSFORM },
          colorGrade: { ...DEFAULT_COLOR_GRADE },
          transition: { ...DEFAULT_TRANSITION },
        }
      : null;

    set((st) => ({
      tracks: st.tracks.map((t) => {
        if (t.id === videoTrack.id) {
          return { ...t, items: resolveTrackOverlaps(t.items, videoClip) };
        }
        if (audioClip && pairedAudioTrack && t.id === pairedAudioTrack.id) {
          return { ...t, items: resolveTrackOverlaps(t.items, audioClip) };
        }
        return t;
      }),
      selectedClipId: videoClipId,
    }));
  },

  addAssetAtPlayhead: (asset) => {
    const s = get();
    const targetType = asset.kind === "audio" ? "audio" : "video";
    // Prefer V1 (bottom video) or A1 (top audio)
    const candidates = s.tracks.filter((t) => t.type === targetType && !t.isLocked);
    const track =
      targetType === "video"
        ? candidates[candidates.length - 1]
        : candidates[0];
    if (!track) return;
    s.dropAssetToTimeline(asset, track.id, s.playheadPosition);
  },

  addTextClip: (startTime, initialText) => {
    const s = get();
    const videoTracks = s.tracks.filter((t) => t.type === "video" && !t.isLocked);
    if (videoTracks.length === 0) return;
    // Place text on topmost unlocked video track (overlay)
    const targetTrack = videoTracks[0];
    const start = Math.max(0, startTime ?? s.playheadPosition);
    const id = `clip-t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;

    get().pushHistory();
    const textClip: TimelineClip = {
      id,
      trackId: targetTrack.id,
      kind: "text",
      name: initialText || "Title",
      color: CLIP_COLORS.text,
      start,
      duration: 5,
      trimIn: 0,
      sourceDuration: 3600,
      speed: 1,
      volume: 1,
      muted: false,
      transform: { ...DEFAULT_TRANSFORM },
      colorGrade: { ...DEFAULT_COLOR_GRADE },
      transition: { fadeIn: 0, fadeOut: 0 },
      textStyle: {
        ...DEFAULT_TEXT_STYLE,
        text: initialText || DEFAULT_TEXT_STYLE.text,
      },
    };

    set((st) => ({
      tracks: st.tracks.map((t) =>
        t.id === targetTrack.id
          ? { ...t, items: resolveTrackOverlaps(t.items, textClip) }
          : t
      ),
      selectedClipId: id,
    }));
  },

  moveClip: (clipId, targetTrackId, newStart) => {
    const s = get();
    const safeStart = Math.max(0, newStart);
    let sourceTrack: Track | undefined;
    let clip: TimelineClip | undefined;

    for (const t of s.tracks) {
      const found = t.items.find((c) => c.id === clipId);
      if (found) {
        sourceTrack = t;
        clip = found;
        break;
      }
    }
    if (!sourceTrack || !clip || sourceTrack.isLocked) return;

    const destTrack = s.tracks.find((t) => t.id === targetTrackId);
    if (!destTrack || destTrack.isLocked || destTrack.type !== sourceTrack.type) return;

    const deltaStart = safeStart - clip.start;
    if (Math.abs(deltaStart) < 0.0001 && sourceTrack.id === destTrack.id) return;

    // Locate linked partner if linkedSelection is enabled
    let linkedTrack: Track | undefined;
    let linkedClip: TimelineClip | undefined;
    if (s.linkedSelection && clip.linkedClipId) {
      for (const t of s.tracks) {
        const found = t.items.find((c) => c.id === clip!.linkedClipId);
        if (found && !t.isLocked) {
          linkedTrack = t;
          linkedClip = found;
          break;
        }
      }
    }

    get().pushHistory();

    const movedClip: TimelineClip = {
      ...clip,
      trackId: destTrack.id,
      start: safeStart,
    };

    const movedLinked: TimelineClip | null = linkedClip
      ? {
          ...linkedClip,
          start: Math.max(0, linkedClip.start + deltaStart),
        }
      : null;

    set((st) => ({
      tracks: st.tracks.map((t) => {
        let items = t.items;
        // Remove from old track
        if (t.id === sourceTrack!.id) {
          items = items.filter((c) => c.id !== clip!.id);
        }
        if (linkedTrack && linkedClip && t.id === linkedTrack.id) {
          items = items.filter((c) => c.id !== linkedClip!.id);
        }
        // Insert with overwrite resolution
        if (t.id === destTrack.id) {
          items = resolveTrackOverlaps(items, movedClip);
        }
        if (movedLinked && linkedTrack && t.id === linkedTrack.id) {
          items = resolveTrackOverlaps(items, movedLinked);
        }
        return { ...t, items };
      }),
    }));
  },

  trimClip: (clipId, _edge, newStart, newDuration, newTrimIn) => {
    const s = get();
    let clip: TimelineClip | undefined;
    let sourceTrack: Track | undefined;

    for (const t of s.tracks) {
      const found = t.items.find((c) => c.id === clipId);
      if (found) {
        clip = found;
        sourceTrack = t;
        break;
      }
    }
    if (!clip || !sourceTrack || sourceTrack.isLocked) return;

    const clampedStart = Math.max(0, newStart);
    const clampedTrimIn = Math.max(0, newTrimIn);
    const maxDur = Math.max(
      MIN_CLIP_DURATION,
      (clip.sourceDuration - clampedTrimIn) / clip.speed
    );
    const clampedDuration = Math.max(MIN_CLIP_DURATION, Math.min(newDuration, maxDur));

    const linkedId = s.linkedSelection ? clip.linkedClipId : undefined;

    get().pushHistory();

    set((st) => ({
      tracks: st.tracks.map((t) => {
        if (t.isLocked) return t;
        const hasTarget = t.items.some((c) => c.id === clipId || (linkedId && c.id === linkedId));
        if (!hasTarget) return t;

        let updatedItems = [...t.items];
        for (const id of [clipId, linkedId].filter(Boolean) as string[]) {
          const existing = updatedItems.find((c) => c.id === id);
          if (!existing) continue;
          const trimmed: TimelineClip = {
            ...existing,
            start: clampedStart,
            duration: clampedDuration,
            trimIn: clampedTrimIn,
          };
          updatedItems = resolveTrackOverlaps(
            updatedItems.filter((c) => c.id !== id),
            trimmed
          );
        }
        return { ...t, items: updatedItems };
      }),
    }));
  },

  splitClipAt: (clipId, splitTime) => {
    const s = get();
    let targetClip: TimelineClip | undefined;
    let targetTrack: Track | undefined;

    for (const t of s.tracks) {
      const found = t.items.find((c) => c.id === clipId);
      if (found) {
        targetClip = found;
        targetTrack = t;
        break;
      }
    }
    if (!targetClip || !targetTrack || targetTrack.isLocked) return;

    const rel = splitTime - targetClip.start;
    if (rel < MIN_CLIP_DURATION || targetClip.duration - rel < MIN_CLIP_DURATION) {
      return;
    }

    const linkedId = s.linkedSelection ? targetClip.linkedClipId : undefined;
    const uid = Math.random().toString(36).slice(2, 6);
    const newRightId = `${targetClip.id}-s-${uid}`;
    const newLinkedRightId = linkedId ? `${linkedId}-s-${uid}` : undefined;

    get().pushHistory();

    set((st) => ({
      tracks: st.tracks.map((t) => {
        if (t.isLocked) return t;
        const idx = t.items.findIndex(
          (c) => c.id === clipId || (linkedId && c.id === linkedId)
        );
        if (idx === -1) return t;

        const c = t.items[idx];
        const cRel = splitTime - c.start;
        if (cRel < MIN_CLIP_DURATION || c.duration - cRel < MIN_CLIP_DURATION) {
          return t;
        }

        const isMain = c.id === clipId;
        const rightId = isMain ? newRightId : newLinkedRightId!;
        const partnerRightId = isMain ? newLinkedRightId : newRightId;

        const leftClip: TimelineClip = {
          ...c,
          duration: cRel,
          transition: { ...c.transition, fadeOut: 0 },
        };
        const rightClip: TimelineClip = {
          ...c,
          id: rightId,
          start: splitTime,
          duration: c.duration - cRel,
          trimIn: c.trimIn + cRel * c.speed,
          linkedClipId: c.linkedClipId ? partnerRightId : undefined,
          transition: { ...c.transition, fadeIn: 0 },
        };

        const nextItems = [...t.items];
        nextItems.splice(idx, 1, leftClip, rightClip);
        nextItems.sort((a, b) => a.start - b.start);
        return { ...t, items: nextItems };
      }),
      selectedClipId: newRightId,
    }));
  },

  splitAtPlayhead: () => {
    const s = get();
    const t = s.playheadPosition;

    // If a clip is selected and under playhead, split that clip
    if (s.selectedClipId) {
      for (const track of s.tracks) {
        const clip = track.items.find((c) => c.id === s.selectedClipId);
        if (clip && t > clip.start + MIN_CLIP_DURATION && t < clip.start + clip.duration - MIN_CLIP_DURATION) {
          s.splitClipAt(clip.id, t);
          return;
        }
      }
    }

    // Otherwise split all unlocked clips under the playhead
    const clipsToSplit: string[] = [];
    const seen = new Set<string>();
    for (const track of s.tracks) {
      if (track.isLocked) continue;
      for (const clip of track.items) {
        if (seen.has(clip.id)) continue;
        if (t > clip.start + MIN_CLIP_DURATION && t < clip.start + clip.duration - MIN_CLIP_DURATION) {
          clipsToSplit.push(clip.id);
          seen.add(clip.id);
          if (s.linkedSelection && clip.linkedClipId) {
            seen.add(clip.linkedClipId);
          }
        }
      }
    }
    if (clipsToSplit.length === 0) {
      s.showToast("No clip under playhead to split");
      return;
    }
    for (const id of clipsToSplit) {
      get().splitClipAt(id, t);
    }
  },

  deleteClip: (clipId) => {
    const s = get();
    let target: TimelineClip | undefined;
    for (const t of s.tracks) {
      const f = t.items.find((c) => c.id === clipId);
      if (f) {
        if (t.isLocked) return;
        target = f;
        break;
      }
    }
    if (!target) return;

    const linkedId = s.linkedSelection ? target.linkedClipId : undefined;
    get().pushHistory();

    set((st) => ({
      tracks: st.tracks.map((t) => {
        if (t.isLocked) return t;
        return {
          ...t,
          items: t.items.filter((c) => c.id !== clipId && (!linkedId || c.id !== linkedId)),
        };
      }),
      selectedClipId: st.selectedClipId === clipId ? null : st.selectedClipId,
    }));
  },

  rippleDeleteClip: (clipId) => {
    const s = get();
    let target: TimelineClip | undefined;
    let targetTrackId: string | undefined;
    for (const t of s.tracks) {
      const f = t.items.find((c) => c.id === clipId);
      if (f) {
        if (t.isLocked) return;
        target = f;
        targetTrackId = t.id;
        break;
      }
    }
    if (!target || !targetTrackId) return;

    const gapStart = target.start;
    const gapDuration = target.duration;
    const linkedId = s.linkedSelection ? target.linkedClipId : undefined;

    get().pushHistory();

    set((st) => ({
      tracks: st.tracks.map((t) => {
        if (t.isLocked) return t;
        const affected =
          t.id === targetTrackId ||
          (linkedId ? t.items.some((c) => c.id === linkedId) : false);
        if (!affected) return t;

        const remaining = t.items
          .filter((c) => c.id !== clipId && (!linkedId || c.id !== linkedId))
          .map((c) =>
            c.start >= gapStart + gapDuration - 0.01
              ? { ...c, start: Math.max(0, c.start - gapDuration) }
              : c
          );
        return { ...t, items: remaining };
      }),
      selectedClipId: null,
    }));
  },

  duplicateClip: (clipId) => {
    const s = get();
    let target: TimelineClip | undefined;
    let targetTrack: Track | undefined;
    for (const t of s.tracks) {
      const f = t.items.find((c) => c.id === clipId);
      if (f) {
        target = f;
        targetTrack = t;
        break;
      }
    }
    if (!target || !targetTrack || targetTrack.isLocked) return;

    const uid = Math.random().toString(36).slice(2, 6);
    const copyId = `${target.id}-d-${uid}`;
    const newStart = target.start + target.duration;

    get().pushHistory();
    const copy: TimelineClip = {
      ...target,
      id: copyId,
      start: newStart,
      linkedClipId: undefined,
      transform: { ...target.transform },
      colorGrade: { ...target.colorGrade },
      transition: { ...target.transition },
      textStyle: target.textStyle ? { ...target.textStyle } : undefined,
    };

    set((st) => ({
      tracks: st.tracks.map((t) =>
        t.id === targetTrack!.id
          ? { ...t, items: resolveTrackOverlaps(t.items, copy) }
          : t
      ),
      selectedClipId: copyId,
    }));
  },

  updateClip: (clipId, patch, recordHistory = false) => {
    if (recordHistory) get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) => {
          if (c.id !== clipId) return c;
          const next = { ...c, ...patch };
          // If speed changed, adjust timeline duration proportionally
          if (patch.speed && patch.speed !== c.speed) {
            const sourceSpan = c.duration * c.speed;
            next.duration = Math.max(MIN_CLIP_DURATION, sourceSpan / patch.speed);
          }
          return next;
        }),
      })),
    }));
  },

  updateClipTransform: (clipId, patch, recordHistory = false) => {
    if (recordHistory) get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) =>
          c.id === clipId
            ? { ...c, transform: { ...c.transform, ...patch } }
            : c
        ),
      })),
    }));
  },

  updateClipColor: (clipId, patch, recordHistory = false) => {
    if (recordHistory) get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) =>
          c.id === clipId
            ? { ...c, colorGrade: { ...c.colorGrade, ...patch } }
            : c
        ),
      })),
    }));
  },

  updateClipTransition: (clipId, patch, recordHistory = false) => {
    if (recordHistory) get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) =>
          c.id === clipId
            ? { ...c, transition: { ...c.transition, ...patch } }
            : c
        ),
      })),
    }));
  },

  updateClipText: (clipId, patch, recordHistory = false) => {
    if (recordHistory) get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) =>
          c.id === clipId && c.textStyle
            ? {
                ...c,
                name: patch.text !== undefined ? (patch.text.slice(0, 24) || "Title") : c.name,
                textStyle: { ...c.textStyle, ...patch },
              }
            : c
        ),
      })),
    }));
  },

  resetClipEffects: (clipId) => {
    get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) =>
          c.id === clipId
            ? {
                ...c,
                transform: { ...DEFAULT_TRANSFORM },
                colorGrade: { ...DEFAULT_COLOR_GRADE },
                transition: { ...DEFAULT_TRANSITION },
                speed: 1,
                volume: 1,
                muted: false,
              }
            : c
        ),
      })),
    }));
  },

  // Tools & Selection
  activeTool: "selection",
  setActiveTool: (tool) => set({ activeTool: tool }),
  selectedClipId: null,
  setSelectedClipId: (id) => set({ selectedClipId: id }),
  linkedSelection: true,
  toggleLinkedSelection: () => set((s) => ({ linkedSelection: !s.linkedSelection })),
  isSnapping: true,
  toggleSnapping: () => set((s) => ({ isSnapping: !s.isSnapping })),

  // Timeline & Playback
  playheadPosition: 0,
  setPlayheadPosition: (pos) => set({ playheadPosition: Math.max(0, pos) }),
  zoomLevel: ZOOM_LIMITS.DEFAULT,
  setZoomLevel: (zoom) =>
    set({ zoomLevel: Math.min(ZOOM_LIMITS.MAX, Math.max(ZOOM_LIMITS.MIN, zoom)) }),
  inPoint: null,
  outPoint: null,
  setInPoint: (pos) => set({ inPoint: pos }),
  setOutPoint: (pos) => set({ outPoint: pos }),
  stepFrame: (frames) => {
    const s = get();
    const fps = s.project.fps || DEFAULT_FPS;
    set({ playheadPosition: Math.max(0, s.playheadPosition + frames / fps) });
  },

  isPlaying: false,
  setIsPlaying: (playing) => set({ isPlaying: playing }),
  isLooping: false,
  toggleLooping: () => set((s) => ({ isLooping: !s.isLooping })),
  masterVolume: 1,
  setMasterVolume: (vol) => set({ masterVolume: Math.max(0, Math.min(1, vol)) }),
  isMasterMuted: false,
  toggleMasterMute: () => set((s) => ({ isMasterMuted: !s.isMasterMuted })),

  // Drag
  dragPayload: null,
  setDragPayload: (payload) => set({ dragPayload: payload }),
  dragCursor: null,
  setDragCursor: (pos) => set({ dragCursor: pos }),

  // History
  past: [],
  future: [],
  canUndo: () => get().past.length > 0,
  canRedo: () => get().future.length > 0,
  pushHistory: () => {
    const snap = makeSnapshot(get());
    set((s) => ({
      past: [...s.past.slice(-(MAX_HISTORY - 1)), snap],
      future: [],
    }));
  },
  undo: () => {
    const s = get();
    if (s.past.length === 0) return;
    const prev = s.past[s.past.length - 1];
    const current = makeSnapshot(s);
    set({
      tracks: prev.tracks,
      assets: prev.assets,
      project: prev.project,
      past: s.past.slice(0, -1),
      future: [current, ...s.future.slice(0, MAX_HISTORY - 1)],
      selectedClipId: null,
    });
  },
  redo: () => {
    const s = get();
    if (s.future.length === 0) return;
    const next = s.future[0];
    const current = makeSnapshot(s);
    set({
      tracks: next.tracks,
      assets: next.assets,
      project: next.project,
      past: [...s.past, current],
      future: s.future.slice(1),
      selectedClipId: null,
    });
  },

  // UI Modals & Toast
  isExportOpen: false,
  setExportOpen: (open) => set({ isExportOpen: open }),
  isShortcutsOpen: false,
  setShortcutsOpen: (open) => set({ isShortcutsOpen: open }),
  toastMessage: null,
  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = setTimeout(() => set({ toastMessage: null }), 2400);
  },

  // Serialization
  newProject: () => {
    get().pushHistory();
    set({
      project: { ...DEFAULT_PROJECT },
      tracks: cloneTracks(DEFAULT_TRACKS),
      assets: [],
      selectedClipId: null,
      playheadPosition: 0,
      inPoint: null,
      outPoint: null,
      isPlaying: false,
    });
  },
  exportProjectJSON: () => {
    const s = get();
    return JSON.stringify(
      {
        version: 2,
        project: s.project,
        tracks: s.tracks,
        assets: s.assets,
      },
      null,
      2
    );
  },
  importProjectJSON: (json) => {
    try {
      const parsed = JSON.parse(json);
      if (!parsed.tracks || !Array.isArray(parsed.tracks)) return false;
      get().pushHistory();
      set({
        project: { ...DEFAULT_PROJECT, ...(parsed.project || {}) },
        tracks: parsed.tracks,
        assets: parsed.assets || [],
        selectedClipId: null,
        playheadPosition: 0,
        isPlaying: false,
      });
      return true;
    } catch {
      return false;
    }
  },
}));
