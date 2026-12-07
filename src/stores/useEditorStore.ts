import { create } from "zustand";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  BackgroundTask,
  ClipColorGrade,
  ClipTextStyle,
  ClipTransform,
  ClipTransition,
  DragCursorPosition,
  DragPayload,
  EditorMode,
  LeftDrawerTab,
  MediaAsset,
  PreviewQuality,
  ProjectSettings,
  StudioTheme,
  TimelineClip,
  Tool,
  Track,
  TrackHeight,
} from "../types/editor";
import { isTauriEnv } from "../engine/mediaLoader";
import {
  getLivePlayhead,
  seekLivePlayhead,
  setLivePlaying,
} from "../engine/playbackClock";
import {
  generateTemplateBackdrop,
  TextPreset,
  VideoTemplate,
} from "../features/templates";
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

const MAX_HISTORY = 35;
const MIN_CLIP_DURATION = 0.1;

interface HistorySnapshot {
  tracks: Track[];
  assets: MediaAsset[];
  project: ProjectSettings;
}

/**
 * Clones tracks for undo/redo history while stripping heavy base64 thumbnails & waveform arrays.
 * These visual caches are rehydrated from `assets` on undo/redo to keep RAM low on long sessions.
 */
function cloneTracks(tracks: Track[]): Track[] {
  return tracks.map((t) => ({
    ...t,
    items: t.items.map((c) => ({
      ...c,
      thumbnail: undefined,
      thumbnails: undefined,
      waveform: undefined,
      transform: { ...c.transform },
      colorGrade: { ...c.colorGrade },
      transition: { ...c.transition },
      textStyle: c.textStyle ? { ...c.textStyle } : undefined,
    })),
  }));
}

function hydrateTrackMedia(tracks: Track[], assets: MediaAsset[]): Track[] {
  const byId = new Map<string, MediaAsset>();
  for (const a of assets) byId.set(a.id, a);
  return tracks.map((t) => ({
    ...t,
    items: t.items.map((c) => {
      const asset = c.assetId ? byId.get(c.assetId) : undefined;
      if (!asset) return c;
      return {
        ...c,
        thumbnail: asset.thumbnail,
        thumbnails: asset.thumbnails,
        waveform: asset.waveform,
      };
    }),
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
        result.push({ ...cloneClipNested(clip), duration: leftDur });
      }
      if (rightDur >= MIN_CLIP_DURATION) {
        result.push({
          ...cloneClipNested(clip),
          id: `${clip.id}-r-${Math.random().toString(36).slice(2, 6)}`,
          start: rightStart,
          duration: rightDur,
          trimIn: isInfiniteSourceKind(clip.kind) ? 0 : clip.trimIn + rightTrimShift,
          linkedClipId: undefined,
        });
      }
      continue;
    }

    // Overlap on right side of existing clip
    if (cStart < inStart && cEnd > inStart) {
      const newDur = inStart - cStart;
      if (newDur >= MIN_CLIP_DURATION) {
        result.push({ ...cloneClipNested(clip), duration: newDur });
      }
      continue;
    }

    // Overlap on left side of existing clip
    if (cStart < inEnd && cEnd > inEnd) {
      const cutAmount = inEnd - cStart;
      const newDur = cEnd - inEnd;
      if (newDur >= MIN_CLIP_DURATION) {
        result.push({
          ...cloneClipNested(clip),
          start: inEnd,
          duration: newDur,
          trimIn: isInfiniteSourceKind(clip.kind) ? 0 : clip.trimIn + cutAmount * clip.speed,
        });
      }
    }
  }

  result.push(incoming);
  result.sort((a, b) => a.start - b.start);
  return result;
}

function cloneClipNested(c: TimelineClip): TimelineClip {
  return {
    ...c,
    transform: { ...c.transform },
    colorGrade: { ...c.colorGrade },
    transition: { ...c.transition },
    textStyle: c.textStyle ? { ...c.textStyle } : undefined,
  };
}

function isInfiniteSourceKind(kind: TimelineClip["kind"]): boolean {
  return kind === "image" || kind === "text";
}

function hasTrackOverlap(items: TimelineClip[], start: number, duration: number): boolean {
  const end = start + duration;
  return items.some((c) => c.start < end - 0.001 && c.start + c.duration > start + 0.001);
}

function createTrackModel(existingTracks: Track[], type: "video" | "audio"): Track {
  const prefix = type === "video" ? "V" : "A";
  let maxNum = 0;
  for (const t of existingTracks) {
    if (t.type !== type) continue;
    const m = /^([VA])(\d+)$/i.exec(t.name.trim());
    if (m) {
      const n = Number(m[2]);
      if (n > maxNum) maxNum = n;
    }
  }
  const sameTypeCount = existingTracks.filter((t) => t.type === type).length;
  const nextNum = Math.max(maxNum, sameTypeCount) + 1;
  return {
    id: `${type[0]}${nextNum}-${Date.now().toString(36).slice(-3)}-${Math.random().toString(36).slice(2, 4)}`,
    name: `${prefix}${nextNum}`,
    type,
    isLocked: false,
    isMuted: false,
    isSolo: false,
    isHidden: false,
    items: [],
  };
}

/**
 * Finds the first unlocked audio track (A1, A2, ...) that does not overlap [start, start + duration].
 */
function findFreeAudioTrack(tracks: Track[], start: number, duration: number): Track | null {
  for (const t of tracks) {
    if (t.type !== "audio" || t.isLocked) continue;
    if (!hasTrackOverlap(t.items, start, duration)) return t;
  }
  return null;
}

/**
 * Finds the lowest free video overlay track above V1 (e.g. V2, then V3, ...) that does not
 * overlap [start, start + duration]. Returns null if a new top overlay track should be created.
 */
function findFreeOverlayVideoTrack(tracks: Track[], start: number, duration: number): Track | null {
  const videoTracks = tracks.filter((t) => t.type === "video");
  // Overlay tracks are everything above V1 (indices 0 .. videoTracks.length - 2), scanned bottom-up (V2 -> V3 -> ...)
  for (let i = videoTracks.length - 2; i >= 0; i--) {
    const t = videoTracks[i];
    if (!t.isLocked && !hasTrackOverlap(t.items, start, duration)) {
      return t;
    }
  }
  return null;
}

function applySplitOnTracks(
  tracks: Track[],
  clipId: string,
  splitTime: number,
  linkedSelection: boolean
): { tracks: Track[]; newRightId: string | null; didSplit: boolean } {
  let targetClip: TimelineClip | undefined;
  let targetTrack: Track | undefined;

  for (const t of tracks) {
    const found = t.items.find((c) => c.id === clipId);
    if (found) {
      targetClip = found;
      targetTrack = t;
      break;
    }
  }
  if (!targetClip || !targetTrack || targetTrack.isLocked) {
    return { tracks, newRightId: null, didSplit: false };
  }

  const rel = splitTime - targetClip.start;
  if (rel < MIN_CLIP_DURATION || targetClip.duration - rel < MIN_CLIP_DURATION) {
    return { tracks, newRightId: null, didSplit: false };
  }

  // Only split linked partner if it exists on an unlocked track AND covers splitTime
  let validLinkedId: string | undefined;
  if (linkedSelection && targetClip.linkedClipId) {
    for (const t of tracks) {
      if (t.isLocked) continue;
      const partner = t.items.find((c) => c.id === targetClip!.linkedClipId);
      if (partner) {
        const pRel = splitTime - partner.start;
        if (pRel >= MIN_CLIP_DURATION && partner.duration - pRel >= MIN_CLIP_DURATION) {
          validLinkedId = partner.id;
        }
        break;
      }
    }
  }

  const uid = `${Date.now().toString(36).slice(-3)}${Math.random().toString(36).slice(2, 5)}`;
  const newRightId = `${targetClip.id}-s-${uid}`;
  const newLinkedRightId = validLinkedId ? `${validLinkedId}-s-${uid}` : undefined;

  const nextTracks = tracks.map((t) => {
    if (t.isLocked) return t;
    const idx = t.items.findIndex(
      (c) => c.id === clipId || (validLinkedId && c.id === validLinkedId)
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
      ...cloneClipNested(c),
      duration: cRel,
      transition: {
        fadeIn: Math.min(c.transition.fadeIn, cRel / 2),
        fadeOut: 0,
      },
    };
    const rightDur = c.duration - cRel;
    const rightClip: TimelineClip = {
      ...cloneClipNested(c),
      id: rightId,
      start: splitTime,
      duration: rightDur,
      trimIn: isInfiniteSourceKind(c.kind) ? 0 : c.trimIn + cRel * c.speed,
      linkedClipId: validLinkedId ? partnerRightId : undefined,
      transition: {
        fadeIn: 0,
        fadeOut: Math.min(c.transition.fadeOut, rightDur / 2),
      },
    };

    const nextItems = [...t.items];
    nextItems.splice(idx, 1, leftClip, rightClip);
    nextItems.sort((a, b) => a.start - b.start);
    return { ...t, items: nextItems };
  });

  return { tracks: nextTracks, newRightId, didSplit: true };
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
  updateMediaAsset: (id: string, patch: Partial<MediaAsset>) => void;
  removeAsset: (id: string) => void;

  // Background Tasks (import/proxy/waveform/thumbnail indicators)
  backgroundTasks: BackgroundTask[];
  upsertBackgroundTask: (task: BackgroundTask) => void;
  removeBackgroundTask: (id: string) => void;

  // Tracks & Clips
  tracks: Track[];
  sequenceDuration: number;
  addTrack: (type: "video" | "audio") => void;
  removeTrack: (trackId: string) => void;
  toggleTrackLock: (trackId: string) => void;
  toggleTrackMute: (trackId: string) => void;
  toggleTrackSolo: (trackId: string) => void;
  toggleTrackHidden: (trackId: string) => void;
  setTrackHeight: (trackId: string, height: TrackHeight) => void;

  // Clip Editing Operations
  dropAssetToTimeline: (asset: MediaAsset, trackId: string, startTime: number) => void;
  addAssetAtPlayhead: (asset: MediaAsset) => void;
  appendAssetToTimeline: (asset: MediaAsset) => void;
  addTextClip: (startTime?: number, initialText?: string) => void;
  addStyledTextClip: (preset: TextPreset, startTime?: number) => void;
  applyTemplate: (template: VideoTemplate, mode?: "fresh" | "overlay") => void;
  trimToPlayhead: (edge: "left" | "right", ripple?: boolean) => void;
  applyColorToAllVisualClips: (grade: ClipColorGrade) => void;
  applyTransitionToAllClips: (transition: ClipTransition) => void;
  moveClip: (clipId: string, targetTrackId: string, newStart: number) => void;
  reorderTrackClip: (trackId: string, fromClipId: string, toClipId: string) => void;
  trimClip: (
    clipId: string,
    edge: "left" | "right",
    newStart: number,
    newDuration: number,
    newTrimIn: number,
    recordHistory?: boolean
  ) => void;
  splitClipAt: (clipId: string, splitTime: number) => void;
  splitAtPlayhead: () => void;
  deleteClip: (clipId: string) => void;
  rippleDeleteClip: (clipId: string) => void;
  deleteSelectedClips: (ripple?: boolean) => void;
  duplicateClip: (clipId: string) => void;
  unlinkClip: (clipId: string) => void;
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
  selectedClipIds: string[];
  setSelectedClipId: (id: string | null) => void;
  setSelectedClipIds: (ids: string[]) => void;
  toggleClipSelection: (id: string) => void;
  selectAllClips: () => void;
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
  playbackRate: number;
  setPlaybackRate: (rate: number) => void;
  previewQuality: PreviewQuality;
  setPreviewQuality: (quality: PreviewQuality) => void;
  isLooping: boolean;
  toggleLooping: () => void;
  masterVolume: number;
  setMasterVolume: (vol: number) => void;
  isMasterMuted: boolean;
  toggleMasterMute: () => void;
  lowResProxyMode: boolean;
  toggleLowResProxyMode: () => void;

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

  // UI Modals, Theme, Mode, Panels & Toast
  editorMode: EditorMode;
  setEditorMode: (mode: EditorMode) => void;
  studioTheme: StudioTheme;
  setStudioTheme: (theme: StudioTheme) => void;
  leftDrawerTab: LeftDrawerTab;
  setLeftDrawerTab: (tab: LeftDrawerTab) => void;
  isLeftDrawerOpen: boolean;
  setLeftDrawerOpen: (open: boolean) => void;
  isInspectorOpen: boolean;
  setInspectorOpen: (open: boolean) => void;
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

function loadInitialEditorMode(): EditorMode {
  try {
    const saved = typeof window !== "undefined" ? window.localStorage.getItem("kroma-editor-mode") : null;
    if (saved === "easy" || saved === "pro") return saved;
  } catch {
    // ignore storage errors
  }
  return "easy";
}

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

export const useEditorStore = create<EditorStore>((rawSet, get) => {
  // Wrapper around Zustand `set` that automatically keeps `sequenceDuration` in sync
  // whenever `tracks` is updated, without callers needing to remember.
  const set: typeof rawSet = (partial, replace) => {
    if (typeof partial === "function") {
      const wrapped = (state: EditorStore) => {
        const res = partial(state);
        if (res && typeof res === "object" && "tracks" in res && Array.isArray(res.tracks)) {
          return { ...res, sequenceDuration: getSequenceDuration(res.tracks) };
        }
        return res;
      };
      if (replace) {
        rawSet(wrapped as (state: EditorStore) => EditorStore, true);
      } else {
        rawSet(wrapped, false);
      }
      return;
    }

    const next =
      partial && typeof partial === "object" && "tracks" in partial && Array.isArray(partial.tracks)
        ? { ...partial, sequenceDuration: getSequenceDuration(partial.tracks) }
        : partial;
    if (replace) {
      rawSet(next as EditorStore, true);
    } else {
      rawSet(next, false);
    }
  };

  return {
  project: { ...DEFAULT_PROJECT },
  setProject: (patch) => {
    get().pushHistory();
    set((s) => {
      const next: ProjectSettings = { ...s.project, ...patch };
      next.width = Math.round(clampFinite(next.width, 160, 7680, DEFAULT_PROJECT.width));
      next.height = Math.round(clampFinite(next.height, 160, 4320, DEFAULT_PROJECT.height));
      next.fps = Math.round(clampFinite(next.fps, 12, 120, DEFAULT_PROJECT.fps));
      if (typeof next.backgroundColor !== "string" || !next.backgroundColor.trim()) {
        next.backgroundColor = DEFAULT_PROJECT.backgroundColor;
      }
      return { project: next };
    });
  },

  assets: [],
  addAssets: (newAssets) => {
    if (newAssets.length === 0) return;
    get().pushHistory();
    set((s) => ({ assets: [...s.assets, ...newAssets] }));
  },
  updateAsset: (id, patch) => {
    set((s) => {
      const nextAssets = s.assets.map((a) => (a.id === id ? { ...a, ...patch } : a));
      const hasMatchingClips = s.tracks.some((t) =>
        t.items.some((c) => c.assetId === id)
      );
      if (!hasMatchingClips) {
        return { assets: nextAssets };
      }

      const nextSrc = patch.proxySrc ?? patch.src;
      return {
        assets: nextAssets,
        // Propagate progressive thumbnails, waveforms, proxy/src URLs & metadata to timeline clips
        tracks: s.tracks.map((t) => {
          if (!t.items.some((c) => c.assetId === id)) return t;
          return {
            ...t,
            items: t.items.map((c) => {
              if (c.assetId !== id) return c;
              const nextDuration =
                patch.duration !== undefined &&
                patch.duration > 0 &&
                !isInfiniteSourceKind(c.kind) &&
                c.trimIn === 0 &&
                Math.abs(c.sourceDuration - c.duration) < 0.05 &&
                c.sourceDuration <= 0.5
                  ? patch.duration
                  : c.duration;
              const nextSourceDuration =
                patch.duration !== undefined &&
                patch.duration > 0 &&
                !isInfiniteSourceKind(c.kind)
                  ? patch.duration
                  : c.sourceDuration;

              return {
                ...c,
                src: nextSrc ?? c.src,
                width: patch.width ?? c.width,
                height: patch.height ?? c.height,
                hasAudio: patch.hasAudio ?? c.hasAudio,
                duration: nextDuration,
                sourceDuration: nextSourceDuration,
                thumbnail: patch.thumbnail ?? c.thumbnail,
                thumbnails: patch.thumbnails ?? c.thumbnails,
                waveform: patch.waveform ?? c.waveform,
              };
            }),
          };
        }),
      };
    });
  },
  updateMediaAsset: (id, patch) => {
    get().updateAsset(id, patch);
  },
  removeAsset: (id) => {
    get().pushHistory();
    set((s) => ({
      assets: s.assets.filter((a) => a.id !== id),
    }));
  },

  backgroundTasks: [],
  upsertBackgroundTask: (task) =>
    set((s) => {
      const exists = s.backgroundTasks.some((t) => t.id === task.id);
      return {
        backgroundTasks: exists
          ? s.backgroundTasks.map((t) => (t.id === task.id ? { ...t, ...task } : t))
          : [...s.backgroundTasks, task],
      };
    }),
  removeBackgroundTask: (id) =>
    set((s) => ({
      backgroundTasks: s.backgroundTasks.filter((t) => t.id !== id),
    })),

  tracks: cloneTracks(DEFAULT_TRACKS),
  sequenceDuration: getSequenceDuration(DEFAULT_TRACKS),

  addTrack: (type) => {
    get().pushHistory();
    set((s) => {
      const newTrack = createTrackModel(s.tracks, type);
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
    set((st) => {
      const removedIds = new Set(target.items.map((c) => c.id));
      const nextSelectedIds = st.selectedClipIds.filter((id) => !removedIds.has(id));
      return {
        tracks: st.tracks.filter((t) => t.id !== trackId),
        selectedClipIds: nextSelectedIds,
        selectedClipId:
          st.selectedClipId && removedIds.has(st.selectedClipId)
            ? nextSelectedIds[nextSelectedIds.length - 1] ?? null
            : st.selectedClipId,
      };
    });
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

  setTrackHeight: (trackId, height) =>
    set((s) => ({
      tracks: s.tracks.map((t) =>
        t.id === trackId ? { ...t, height } : t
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
        selectedClipIds: [audioClip.id],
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

    // Pick an open (non-overlapping) audio track so dropping onto V2 never chops V1's audio on A1.
    // Auto-create a fresh audio track if all existing audio tracks overlap this time range.
    let pairedAudioTrack: Track | undefined;
    let newlyCreatedAudioTrack: Track | null = null;
    if (shouldPairAudio) {
      const freeAudio = findFreeAudioTrack(s.tracks, safeStart, asset.duration);
      if (freeAudio) {
        pairedAudioTrack = freeAudio;
      } else {
        newlyCreatedAudioTrack = createTrackModel(s.tracks, "audio");
        pairedAudioTrack = newlyCreatedAudioTrack;
      }
    }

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

    set((st) => {
      const baseTracks = newlyCreatedAudioTrack
        ? [...st.tracks, newlyCreatedAudioTrack]
        : st.tracks;
      return {
        tracks: baseTracks.map((t) => {
          if (t.id === videoTrack.id) {
            return { ...t, items: resolveTrackOverlaps(t.items, videoClip) };
          }
          if (audioClip && pairedAudioTrack && t.id === pairedAudioTrack.id) {
            return { ...t, items: resolveTrackOverlaps(t.items, audioClip) };
          }
          return t;
        }),
        selectedClipId: videoClipId,
        selectedClipIds: [videoClipId],
      };
    });
  },

  addAssetAtPlayhead: (asset) => {
    const s = get();
    const playhead = getLivePlayhead();

    // Audio asset: pick a free audio track at playhead (auto-creating one atomically if all overlap)
    if (asset.kind === "audio") {
      const freeAudio = findFreeAudioTrack(s.tracks, playhead, asset.duration);
      if (freeAudio) {
        s.dropAssetToTimeline(asset, freeAudio.id, playhead);
        return;
      }
      const newAudioTrack = createTrackModel(s.tracks, "audio");
      const uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const audioClip: TimelineClip = {
        id: `clip-a-${uid}`,
        assetId: asset.id,
        trackId: newAudioTrack.id,
        kind: "audio",
        name: asset.name,
        src: asset.src,
        color: CLIP_COLORS.audio,
        start: Math.max(0, playhead),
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
      get().pushHistory();
      set((st) => ({
        tracks: [...st.tracks, { ...newAudioTrack, items: [audioClip] }],
        selectedClipId: audioClip.id,
        selectedClipIds: [audioClip.id],
      }));
      return;
    }

    const unlockedVideo = s.tracks.filter((t) => t.type === "video" && !t.isLocked);
    if (unlockedVideo.length === 0) {
      s.showToast("All video tracks are locked");
      return;
    }
    const mainVideoTrack = unlockedVideo[unlockedVideo.length - 1];

    // Image asset: land on V1 if free at playhead, else place on a free upper overlay track (V2/V3)
    if (asset.kind === "image") {
      if (!hasTrackOverlap(mainVideoTrack.items, playhead, asset.duration)) {
        s.dropAssetToTimeline(asset, mainVideoTrack.id, playhead);
        return;
      }
      const freeOverlay = findFreeOverlayVideoTrack(s.tracks, playhead, asset.duration);
      if (freeOverlay) {
        s.dropAssetToTimeline(asset, freeOverlay.id, playhead);
        return;
      }
      const newOverlayTrack = createTrackModel(s.tracks, "video");
      const uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const imgClip: TimelineClip = {
        id: `clip-v-${uid}`,
        assetId: asset.id,
        trackId: newOverlayTrack.id,
        kind: "image",
        name: asset.name,
        src: asset.src,
        color: CLIP_COLORS.image,
        start: Math.max(0, playhead),
        duration: asset.duration,
        trimIn: 0,
        sourceDuration: 3600,
        speed: 1,
        volume: 1,
        muted: false,
        hasAudio: false,
        width: asset.width,
        height: asset.height,
        thumbnail: asset.thumbnail,
        thumbnails: asset.thumbnails,
        transform: { ...DEFAULT_TRANSFORM },
        colorGrade: { ...DEFAULT_COLOR_GRADE },
        transition: { ...DEFAULT_TRANSITION },
      };
      get().pushHistory();
      set((st) => ({
        tracks: [{ ...newOverlayTrack, items: [imgClip] }, ...st.tracks],
        selectedClipId: imgClip.id,
        selectedClipIds: [imgClip.id],
      }));
      return;
    }

    // Video asset: place at playhead on V1 if free, else append cleanly after V1's last clip
    if (!hasTrackOverlap(mainVideoTrack.items, playhead, asset.duration)) {
      s.dropAssetToTimeline(asset, mainVideoTrack.id, playhead);
      return;
    }
    let trackEnd = 0;
    for (const c of mainVideoTrack.items) {
      const end = c.start + c.duration;
      if (end > trackEnd) trackEnd = end;
    }
    s.dropAssetToTimeline(asset, mainVideoTrack.id, trackEnd);
  },

  appendAssetToTimeline: (asset) => {
    const s = get();
    const targetType = asset.kind === "audio" ? "audio" : "video";
    const candidates = s.tracks.filter((t) => t.type === targetType && !t.isLocked);
    const track =
      targetType === "video"
        ? candidates[candidates.length - 1]
        : candidates[0];
    if (!track) {
      s.showToast(`All ${targetType} tracks are locked`);
      return;
    }
    let trackEnd = 0;
    for (const c of track.items) {
      const end = c.start + c.duration;
      if (end > trackEnd) trackEnd = end;
    }
    s.dropAssetToTimeline(asset, track.id, trackEnd);
  },

  addTextClip: (startTime, initialText) => {
    const s = get();
    const start = Math.max(0, startTime ?? getLivePlayhead());
    const duration = 5;
    const id = `clip-t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;

    // Pick lowest free overlay track (V2, V3, ...) or auto-create a new top video track so we never overwrite
    const freeOverlay = findFreeOverlayVideoTrack(s.tracks, start, duration);
    const newlyCreatedTrack = freeOverlay ? null : createTrackModel(s.tracks, "video");
    const targetTrack = freeOverlay ?? newlyCreatedTrack!;

    get().pushHistory();
    const textClip: TimelineClip = {
      id,
      trackId: targetTrack.id,
      kind: "text",
      name: initialText || "Title",
      color: CLIP_COLORS.text,
      start,
      duration,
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

    set((st) => {
      const baseTracks = newlyCreatedTrack ? [newlyCreatedTrack, ...st.tracks] : st.tracks;
      return {
        tracks: baseTracks.map((t) =>
          t.id === targetTrack.id
            ? { ...t, items: resolveTrackOverlaps(t.items, textClip) }
            : t
        ),
        selectedClipId: id,
        selectedClipIds: [id],
      };
    });
  },

  addStyledTextClip: (preset, startTime) => {
    const s = get();
    const start = Math.max(0, startTime ?? getLivePlayhead());
    const id = `clip-t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;

    const freeOverlay = findFreeOverlayVideoTrack(s.tracks, start, preset.duration);
    const newlyCreatedTrack = freeOverlay ? null : createTrackModel(s.tracks, "video");
    const targetTrack = freeOverlay ?? newlyCreatedTrack!;

    get().pushHistory();
    const textClip: TimelineClip = {
      id,
      trackId: targetTrack.id,
      kind: "text",
      name: preset.name,
      color: CLIP_COLORS.text,
      start,
      duration: preset.duration,
      trimIn: 0,
      sourceDuration: 3600,
      speed: 1,
      volume: 1,
      muted: false,
      transform: { ...DEFAULT_TRANSFORM, ...preset.transform },
      colorGrade: { ...DEFAULT_COLOR_GRADE },
      transition: { fadeIn: preset.fadeIn, fadeOut: preset.fadeOut },
      textStyle: { ...preset.textStyle },
    };

    set((st) => {
      const baseTracks = newlyCreatedTrack ? [newlyCreatedTrack, ...st.tracks] : st.tracks;
      return {
        tracks: baseTracks.map((t) =>
          t.id === targetTrack.id
            ? { ...t, items: resolveTrackOverlaps(t.items, textClip) }
            : t
        ),
        selectedClipId: id,
        selectedClipIds: [id],
      };
    });
  },

  applyTemplate: (template, mode = "fresh") => {
    const s = get();
    get().pushHistory();

    const uid = Date.now().toString(36);
    const nextProject: ProjectSettings = {
      name: mode === "fresh" ? template.name : s.project.name,
      width: template.width,
      height: template.height,
      fps: template.fps,
      backgroundColor: "#000000",
    };

    const baseTracks: Track[] =
      mode === "fresh" ? cloneTracks(DEFAULT_TRACKS) : cloneTracks(s.tracks);

    // Ensure at least two video tracks exist (V2 for overlays, V1 for scenes/footage)
    let videoTracks = baseTracks.filter((t) => t.type === "video");
    while (videoTracks.length < 2) {
      const nextNum = videoTracks.length + 1;
      const added: Track = {
        id: `v${nextNum}-${uid}`,
        name: `V${nextNum}`,
        type: "video",
        isLocked: false,
        isMuted: false,
        isSolo: false,
        isHidden: false,
        items: [],
      };
      baseTracks.unshift(added);
      videoTracks = baseTracks.filter((t) => t.type === "video");
    }

    const overlayTrack = videoTracks[0];
    const mainTrack = videoTracks[videoTracks.length - 1];

    const createdAssets: MediaAsset[] = [];

    if (mode === "fresh") {
      // Generate crisp instant studio backdrops for each scene on V1
      template.scenes.forEach((scene, idx) => {
        const dataUrl = generateTemplateBackdrop(scene, template.width, template.height);
        const assetId = `tpl-asset-${uid}-${idx}`;
        createdAssets.push({
          id: assetId,
          name: `${scene.name}.png`,
          kind: "image",
          src: dataUrl,
          duration: scene.duration,
          width: template.width,
          height: template.height,
          hasAudio: false,
          thumbnail: dataUrl,
        });

        const sceneClip: TimelineClip = {
          id: `tpl-scene-${uid}-${idx}`,
          assetId,
          trackId: mainTrack.id,
          kind: "image",
          name: scene.name,
          src: dataUrl,
          color: CLIP_COLORS.image,
          start: scene.start,
          duration: scene.duration,
          trimIn: 0,
          sourceDuration: 3600,
          speed: 1,
          volume: 1,
          muted: false,
          width: template.width,
          height: template.height,
          thumbnail: dataUrl,
          transform: { ...DEFAULT_TRANSFORM },
          colorGrade: { ...template.colorGrade },
          transition: { fadeIn: scene.fadeIn, fadeOut: scene.fadeOut },
        };
        mainTrack.items = resolveTrackOverlaps(mainTrack.items, sceneClip);
      });
    } else {
      // Overlay mode: preserve user footage, apply template's color grade to existing visual clips
      for (const track of baseTracks) {
        if (track.type !== "video") continue;
        track.items = track.items.map((c) =>
          c.kind === "video" || c.kind === "image"
            ? { ...c, colorGrade: { ...template.colorGrade } }
            : c
        );
      }
    }

    // Add styled text overlays onto topmost video track (V2)
    let firstOverlayId: string | null = null;
    template.overlays.forEach((ov, idx) => {
      const clipId = `tpl-txt-${uid}-${idx}`;
      if (idx === 0) firstOverlayId = clipId;
      const textClip: TimelineClip = {
        id: clipId,
        trackId: overlayTrack.id,
        kind: "text",
        name: ov.name,
        color: CLIP_COLORS.text,
        start: ov.start,
        duration: ov.duration,
        trimIn: 0,
        sourceDuration: 3600,
        speed: 1,
        volume: 1,
        muted: false,
        transform: { ...DEFAULT_TRANSFORM, ...ov.transform },
        colorGrade: { ...DEFAULT_COLOR_GRADE },
        transition: { fadeIn: ov.fadeIn, fadeOut: ov.fadeOut },
        textStyle: { ...ov.textStyle },
      };
      overlayTrack.items = resolveTrackOverlaps(overlayTrack.items, textClip);
    });

    seekLivePlayhead(0.2, false);
    set((st) => ({
      project: nextProject,
      tracks: baseTracks,
      assets: mode === "fresh" ? createdAssets : st.assets,
      selectedClipId: firstOverlayId,
      selectedClipIds: firstOverlayId ? [firstOverlayId] : [],
      playheadPosition: 0.2,
      inPoint: null,
      outPoint: null,
      isPlaying: false,
      playbackRate: 1,
    }));
  },

  trimToPlayhead: (edge, ripple = true) => {
    const s = get();
    const t = getLivePlayhead();

    let targetClip: TimelineClip | undefined;
    let targetTrack: Track | undefined;

    // Prioritize selected clip if playhead is inside it
    if (s.selectedClipId) {
      for (const track of s.tracks) {
        if (track.isLocked) continue;
        const found = track.items.find((c) => c.id === s.selectedClipId);
        if (found && t > found.start + MIN_CLIP_DURATION && t < found.start + found.duration - MIN_CLIP_DURATION) {
          targetClip = found;
          targetTrack = track;
          break;
        }
      }
    }

    // Fallback: first unlocked clip under playhead
    if (!targetClip) {
      for (const track of s.tracks) {
        if (track.isLocked) continue;
        const found = track.items.find(
          (c) => t > c.start + MIN_CLIP_DURATION && t < c.start + c.duration - MIN_CLIP_DURATION
        );
        if (found) {
          targetClip = found;
          targetTrack = track;
          break;
        }
      }
    }

    if (!targetClip || !targetTrack) {
      s.showToast("Move playhead inside a clip to quick-trim");
      return;
    }

    const linkedId = s.linkedSelection ? targetClip.linkedClipId : undefined;
    get().pushHistory();

    if (edge === "left") {
      const cutDelta = t - targetClip.start;
      const newDur = Math.max(MIN_CLIP_DURATION, targetClip.duration - cutDelta);
      const targetStart = targetClip.start;

      const nextPlayhead = ripple ? targetStart : t;
      seekLivePlayhead(nextPlayhead, s.isPlaying);
      set((st) => ({
        tracks: st.tracks.map((tr) => {
          if (tr.isLocked) return tr;
          const isAffectedTrack =
            tr.id === targetTrack!.id ||
            (linkedId ? tr.items.some((c) => c.id === linkedId) : false);
          if (!isAffectedTrack) return tr;

          return {
            ...tr,
            items: tr.items.map((c) => {
              if (c.id === targetClip!.id || (linkedId && c.id === linkedId)) {
                return {
                  ...c,
                  start: ripple ? targetStart : t,
                  duration: newDur,
                  trimIn: isInfiniteSourceKind(c.kind) ? 0 : c.trimIn + cutDelta * c.speed,
                  transition: {
                    fadeIn: Math.min(c.transition.fadeIn, newDur / 2),
                    fadeOut: Math.min(c.transition.fadeOut, newDur / 2),
                  },
                };
              }
              if (ripple && c.start >= targetStart + targetClip!.duration - 0.01) {
                return { ...c, start: Math.max(0, c.start - cutDelta) };
              }
              return c;
            }),
          };
        }),
        playheadPosition: nextPlayhead,
      }));
      s.showToast(ripple ? "Ripple trimmed start to playhead (Q)" : "Trimmed start to playhead");
    } else {
      const newDur = Math.max(MIN_CLIP_DURATION, t - targetClip.start);
      const removedDelta = targetClip.duration - newDur;
      const oldEnd = targetClip.start + targetClip.duration;

      set((st) => ({
        tracks: st.tracks.map((tr) => {
          if (tr.isLocked) return tr;
          const isAffectedTrack =
            tr.id === targetTrack!.id ||
            (linkedId ? tr.items.some((c) => c.id === linkedId) : false);
          if (!isAffectedTrack) return tr;

          return {
            ...tr,
            items: tr.items.map((c) => {
              if (c.id === targetClip!.id || (linkedId && c.id === linkedId)) {
                return {
                  ...c,
                  duration: newDur,
                  transition: {
                    fadeIn: Math.min(c.transition.fadeIn, newDur / 2),
                    fadeOut: Math.min(c.transition.fadeOut, newDur / 2),
                  },
                };
              }
              if (ripple && c.start >= oldEnd - 0.01) {
                return { ...c, start: Math.max(0, c.start - removedDelta) };
              }
              return c;
            }),
          };
        }),
      }));
      s.showToast(ripple ? "Ripple trimmed end to playhead (W)" : "Trimmed end to playhead");
    }
  },

  applyColorToAllVisualClips: (grade) => {
    const s = get();
    const hasVisual = s.tracks.some((t) =>
      t.items.some((c) => c.kind === "video" || c.kind === "image")
    );
    if (!hasVisual) {
      s.showToast("No video or image clips on timeline");
      return;
    }
    get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) =>
          c.kind === "video" || c.kind === "image"
            ? { ...c, colorGrade: { ...grade } }
            : c
        ),
      })),
    }));
  },

  applyTransitionToAllClips: (transition) => {
    const s = get();
    const hasClips = s.tracks.some((t) => t.items.length > 0);
    if (!hasClips) {
      s.showToast("No clips on timeline");
      return;
    }
    get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) => ({
          ...c,
          transition: {
            fadeIn: Math.min(transition.fadeIn, c.duration / 2),
            fadeOut: Math.min(transition.fadeOut, c.duration / 2),
          },
        })),
      })),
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

    // Clamp deltaStart so neither primary nor linked clip crosses 0s (preserves exact A/V sync)
    let clampedDelta = safeStart - clip.start;
    if (linkedClip && linkedClip.start + clampedDelta < 0) {
      clampedDelta = -linkedClip.start;
    }
    const finalClipStart = Math.max(0, clip.start + clampedDelta);
    if (Math.abs(finalClipStart - clip.start) < 0.0001 && sourceTrack.id === destTrack.id) return;

    get().pushHistory();

    const movedClip: TimelineClip = {
      ...clip,
      trackId: destTrack.id,
      start: finalClipStart,
    };

    const movedLinked: TimelineClip | null = linkedClip
      ? {
          ...linkedClip,
          start: Math.max(0, linkedClip.start + clampedDelta),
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

  reorderTrackClip: (trackId, fromClipId, toClipId) => {
    if (fromClipId === toClipId) return;
    const s = get();
    const track = s.tracks.find((t) => t.id === trackId);
    if (!track || track.isLocked) return;

    const sorted = [...track.items].sort((a, b) => a.start - b.start);
    const fromIdx = sorted.findIndex((c) => c.id === fromClipId);
    const toIdx = sorted.findIndex((c) => c.id === toClipId);
    if (fromIdx === -1 || toIdx === -1) return;

    get().pushHistory();

    const [moved] = sorted.splice(fromIdx, 1);
    sorted.splice(toIdx, 0, moved);

    // Magnetically pack scenes back-to-back from 0s and record new starts for linked audio clips
    let cursor = 0;
    const linkedStartMap = new Map<string, number>();
    const reflowed = sorted.map((clip) => {
      const updated = { ...clip, start: cursor };
      if (clip.linkedClipId) {
        linkedStartMap.set(clip.linkedClipId, cursor);
      }
      cursor += clip.duration;
      return updated;
    });

    set((st) => ({
      tracks: st.tracks.map((t) => {
        if (t.id === trackId) {
          return { ...t, items: reflowed };
        }
        if (linkedStartMap.size > 0 && !t.isLocked) {
          const hasLinked = t.items.some((c) => linkedStartMap.has(c.id));
          if (hasLinked) {
            return {
              ...t,
              items: t.items
                .map((c) =>
                  linkedStartMap.has(c.id) ? { ...c, start: linkedStartMap.get(c.id)! } : c
                )
                .sort((a, b) => a.start - b.start),
            };
          }
        }
        return t;
      }),
    }));
  },

  trimClip: (clipId, _edge, newStart, newDuration, newTrimIn, recordHistory = false) => {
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

    const safeSpeed = clampFinite(clip.speed, 0.25, 4, 1);
    const infiniteSource = isInfiniteSourceKind(clip.kind);
    const clampedStart = Number.isFinite(newStart) ? Math.max(0, newStart) : clip.start;
    const clampedTrimIn = infiniteSource
      ? 0
      : Number.isFinite(newTrimIn)
      ? Math.max(0, Math.min(clip.sourceDuration - MIN_CLIP_DURATION * safeSpeed, newTrimIn))
      : clip.trimIn;
    const maxDur = infiniteSource
      ? 3600
      : Math.max(MIN_CLIP_DURATION, (clip.sourceDuration - clampedTrimIn) / safeSpeed);
    const clampedDuration = clampFinite(newDuration, MIN_CLIP_DURATION, maxDur, clip.duration);

    const deltaStart = clampedStart - clip.start;
    const deltaDur = clampedDuration - clip.duration;
    const deltaTrimIn = clampedTrimIn - clip.trimIn;

    if (
      Math.abs(deltaStart) < 0.0001 &&
      Math.abs(deltaDur) < 0.0001 &&
      Math.abs(deltaTrimIn) < 0.0001
    ) {
      return;
    }

    const linkedId = s.linkedSelection ? clip.linkedClipId : undefined;

    if (recordHistory) {
      get().pushHistory();
    }

    set((st) => ({
      tracks: st.tracks.map((t) => {
        if (t.isLocked) return t;
        const hasTarget = t.items.some((c) => c.id === clipId || (linkedId && c.id === linkedId));
        if (!hasTarget) return t;

        let updatedItems = [...t.items];
        for (const id of [clipId, linkedId].filter(Boolean) as string[]) {
          const existing = updatedItems.find((c) => c.id === id);
          if (!existing) continue;

          let nextStart = clampedStart;
          let nextDur = clampedDuration;
          let nextTrimIn = clampedTrimIn;

          if (id !== clipId) {
            // Apply symmetric delta to linked partner while clamping to its own source bounds
            const pSpeed = clampFinite(existing.speed, 0.25, 4, 1);
            const pInf = isInfiniteSourceKind(existing.kind);
            nextStart = Math.max(0, existing.start + deltaStart);
            nextTrimIn = pInf
              ? 0
              : Math.max(
                  0,
                  Math.min(
                    existing.sourceDuration - MIN_CLIP_DURATION * pSpeed,
                    existing.trimIn + deltaTrimIn
                  )
                );
            const pMaxDur = pInf
              ? 3600
              : Math.max(MIN_CLIP_DURATION, (existing.sourceDuration - nextTrimIn) / pSpeed);
            nextDur = clampFinite(existing.duration + deltaDur, MIN_CLIP_DURATION, pMaxDur, existing.duration);
          }

          const trimmed: TimelineClip = {
            ...existing,
            start: nextStart,
            duration: nextDur,
            trimIn: nextTrimIn,
            transition: {
              fadeIn: Math.min(existing.transition.fadeIn, nextDur / 2),
              fadeOut: Math.min(existing.transition.fadeOut, nextDur / 2),
            },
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
    const res = applySplitOnTracks(s.tracks, clipId, splitTime, s.linkedSelection);
    if (!res.didSplit) return;
    get().pushHistory();
    set({
      tracks: res.tracks,
      selectedClipId: res.newRightId,
      selectedClipIds: res.newRightId ? [res.newRightId] : [],
    });
  },

  splitAtPlayhead: () => {
    const s = get();
    const t = getLivePlayhead();

    // If clip(s) are selected and under playhead, split those atomically
    const selectedSet = new Set(s.selectedClipIds);
    if (s.selectedClipId) selectedSet.add(s.selectedClipId);

    const targets: string[] = [];
    const seen = new Set<string>();

    if (selectedSet.size > 0) {
      for (const track of s.tracks) {
        if (track.isLocked) continue;
        for (const clip of track.items) {
          if (!selectedSet.has(clip.id) || seen.has(clip.id)) continue;
          if (t > clip.start + MIN_CLIP_DURATION && t < clip.start + clip.duration - MIN_CLIP_DURATION) {
            targets.push(clip.id);
            seen.add(clip.id);
            if (s.linkedSelection && clip.linkedClipId) seen.add(clip.linkedClipId);
          }
        }
      }
    }

    // Fallback: split all unlocked clips under the playhead
    if (targets.length === 0) {
      for (const track of s.tracks) {
        if (track.isLocked) continue;
        for (const clip of track.items) {
          if (seen.has(clip.id)) continue;
          if (t > clip.start + MIN_CLIP_DURATION && t < clip.start + clip.duration - MIN_CLIP_DURATION) {
            targets.push(clip.id);
            seen.add(clip.id);
            if (s.linkedSelection && clip.linkedClipId) seen.add(clip.linkedClipId);
          }
        }
      }
    }

    if (targets.length === 0) {
      s.showToast("No clip under playhead to split");
      return;
    }

    // Apply all splits atomically under ONE undo snapshot
    let nextTracks = s.tracks;
    const newRightIds: string[] = [];
    for (const id of targets) {
      const res = applySplitOnTracks(nextTracks, id, t, s.linkedSelection);
      if (res.didSplit) {
        nextTracks = res.tracks;
        if (res.newRightId) newRightIds.push(res.newRightId);
      }
    }

    if (newRightIds.length === 0) return;
    get().pushHistory();
    set({
      tracks: nextTracks,
      selectedClipIds: newRightIds,
      selectedClipId: newRightIds[newRightIds.length - 1] ?? null,
    });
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

    const removeSet = new Set<string>([clipId]);
    if (s.linkedSelection && target.linkedClipId) removeSet.add(target.linkedClipId);
    get().pushHistory();

    set((st) => {
      const nextSelectedIds = st.selectedClipIds.filter((id) => !removeSet.has(id));
      return {
        tracks: st.tracks.map((t) => {
          if (t.isLocked) return t;
          return {
            ...t,
            items: t.items.filter((c) => !removeSet.has(c.id)),
          };
        }),
        selectedClipIds: nextSelectedIds,
        selectedClipId:
          st.selectedClipId && removeSet.has(st.selectedClipId)
            ? nextSelectedIds[nextSelectedIds.length - 1] ?? null
            : st.selectedClipId,
      };
    });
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
    const removeSet = new Set<string>([clipId]);
    if (linkedId) removeSet.add(linkedId);

    get().pushHistory();

    set((st) => {
      const nextSelectedIds = st.selectedClipIds.filter((id) => !removeSet.has(id));
      return {
        tracks: st.tracks.map((t) => {
          if (t.isLocked) return t;
          const affected =
            t.id === targetTrackId ||
            (linkedId ? t.items.some((c) => c.id === linkedId) : false);
          if (!affected) return t;

          const remaining = t.items
            .filter((c) => !removeSet.has(c.id))
            .map((c) =>
              c.start >= gapStart + gapDuration - 0.01
                ? { ...c, start: Math.max(0, c.start - gapDuration) }
                : c
            );
          return { ...t, items: remaining };
        }),
        selectedClipIds: nextSelectedIds,
        selectedClipId:
          st.selectedClipId && removeSet.has(st.selectedClipId)
            ? nextSelectedIds[nextSelectedIds.length - 1] ?? null
            : st.selectedClipId,
      };
    });
  },

  deleteSelectedClips: (ripple = false) => {
    const s = get();
    const ids = s.selectedClipIds.length > 0
      ? s.selectedClipIds
      : s.selectedClipId
      ? [s.selectedClipId]
      : [];
    if (ids.length === 0) return;

    if (ids.length === 1) {
      if (ripple) s.rippleDeleteClip(ids[0]);
      else s.deleteClip(ids[0]);
      return;
    }

    const removeSet = new Set<string>();
    for (const t of s.tracks) {
      if (t.isLocked) continue;
      for (const c of t.items) {
        if (ids.includes(c.id)) {
          removeSet.add(c.id);
          if (s.linkedSelection && c.linkedClipId) {
            removeSet.add(c.linkedClipId);
          }
        }
      }
    }
    if (removeSet.size === 0) return;

    get().pushHistory();

    set((st) => ({
      tracks: st.tracks.map((t) => {
        if (t.isLocked) return t;
        const removed = t.items.filter((c) => removeSet.has(c.id));
        if (removed.length === 0) return t;

        if (!ripple) {
          return { ...t, items: t.items.filter((c) => !removeSet.has(c.id)) };
        }

        // Ripple close gaps from right-to-left on this track
        let items = t.items.filter((c) => !removeSet.has(c.id));
        const sortedRemoved = [...removed].sort((a, b) => b.start - a.start);
        for (const rem of sortedRemoved) {
          const remEnd = rem.start + rem.duration;
          items = items.map((c) =>
            c.start >= remEnd - 0.01
              ? { ...c, start: Math.max(0, c.start - rem.duration) }
              : c
          );
        }
        return { ...t, items };
      }),
      selectedClipId: null,
      selectedClipIds: [],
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
      ...cloneClipNested(target),
      id: copyId,
      start: newStart,
      linkedClipId: undefined,
    };

    set((st) => ({
      tracks: st.tracks.map((t) =>
        t.id === targetTrack!.id
          ? { ...t, items: resolveTrackOverlaps(t.items, copy) }
          : t
      ),
      selectedClipId: copyId,
      selectedClipIds: [copyId],
    }));
  },

  unlinkClip: (clipId) => {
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
    if (!target || !target.linkedClipId) return;

    const partnerId = target.linkedClipId;
    get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) =>
          c.id === clipId || c.id === partnerId
            ? { ...c, linkedClipId: undefined }
            : c
        ),
      })),
    }));
    s.showToast("Unlinked audio & video");
  },

  updateClip: (clipId, patch, recordHistory = false) => {
    const s = get();
    let linkedPartnerId: string | undefined;
    if (patch.speed !== undefined && s.linkedSelection) {
      for (const t of s.tracks) {
        const found = t.items.find((c) => c.id === clipId);
        if (found?.linkedClipId) {
          linkedPartnerId = found.linkedClipId;
          break;
        }
      }
    }

    if (recordHistory) get().pushHistory();
    set((st) => ({
      tracks: st.tracks.map((t) => ({
        ...t,
        items: t.items.map((c) => {
          if (c.id === clipId) {
            const next = { ...c, ...patch };
            if (patch.speed !== undefined && patch.speed !== c.speed) {
              const safeSpeed = clampFinite(patch.speed, 0.25, 4, 1);
              next.speed = safeSpeed;
              const sourceSpan = c.duration * c.speed;
              next.duration = Math.max(MIN_CLIP_DURATION, sourceSpan / safeSpeed);
              next.transition = {
                fadeIn: Math.min(next.transition.fadeIn, next.duration / 2),
                fadeOut: Math.min(next.transition.fadeOut, next.duration / 2),
              };
            }
            return next;
          }
          if (linkedPartnerId && c.id === linkedPartnerId && patch.speed !== undefined) {
            const safeSpeed = clampFinite(patch.speed, 0.25, 4, 1);
            const sourceSpan = c.duration * c.speed;
            const nextDur = Math.max(MIN_CLIP_DURATION, sourceSpan / safeSpeed);
            return {
              ...c,
              speed: safeSpeed,
              duration: nextDur,
              transition: {
                fadeIn: Math.min(c.transition.fadeIn, nextDur / 2),
                fadeOut: Math.min(c.transition.fadeOut, nextDur / 2),
              },
            };
          }
          return c;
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
  selectedClipIds: [],
  setSelectedClipId: (id) =>
    set({
      selectedClipId: id,
      selectedClipIds: id ? [id] : [],
    }),
  setSelectedClipIds: (ids) => {
    const unique = Array.from(new Set(ids));
    set({
      selectedClipIds: unique,
      selectedClipId: unique.length > 0 ? unique[unique.length - 1] : null,
    });
  },
  toggleClipSelection: (id) =>
    set((s) => {
      const exists = s.selectedClipIds.includes(id);
      const next = exists
        ? s.selectedClipIds.filter((cid) => cid !== id)
        : [...s.selectedClipIds, id];
      return {
        selectedClipIds: next,
        selectedClipId: next.length > 0 ? next[next.length - 1] : null,
      };
    }),
  selectAllClips: () =>
    set((s) => {
      const allIds: string[] = [];
      for (const t of s.tracks) {
        if (t.isLocked) continue;
        for (const c of t.items) allIds.push(c.id);
      }
      return {
        selectedClipIds: allIds,
        selectedClipId: allIds.length > 0 ? allIds[allIds.length - 1] : null,
      };
    }),
  linkedSelection: true,
  toggleLinkedSelection: () => set((s) => ({ linkedSelection: !s.linkedSelection })),
  isSnapping: true,
  toggleSnapping: () => set((s) => ({ isSnapping: !s.isSnapping })),

  // Timeline & Playback
  playheadPosition: 0,
  setPlayheadPosition: (pos) => {
    const safe = Number.isFinite(pos) ? Math.max(0, pos) : 0;
    const playing = get().isPlaying;
    seekLivePlayhead(safe, playing);
    // Avoid triggering Zustand selector fan-out while playing (playback clock handles live UI)
    if (!playing) {
      set({ playheadPosition: safe });
    }
  },
  zoomLevel: ZOOM_LIMITS.DEFAULT,
  setZoomLevel: (zoom) =>
    set({
      zoomLevel: clampFinite(zoom, ZOOM_LIMITS.MIN, ZOOM_LIMITS.MAX, ZOOM_LIMITS.DEFAULT),
    }),
  inPoint: null,
  outPoint: null,
  setInPoint: (pos) =>
    set((s) => {
      if (pos === null || !Number.isFinite(pos)) return { inPoint: null };
      const safe = Math.max(0, pos);
      const nextOut = s.outPoint !== null && s.outPoint <= safe ? null : s.outPoint;
      return { inPoint: safe, outPoint: nextOut };
    }),
  setOutPoint: (pos) =>
    set((s) => {
      if (pos === null || !Number.isFinite(pos)) return { outPoint: null };
      const safe = Math.max(0, pos);
      const nextIn = s.inPoint !== null && s.inPoint >= safe ? null : s.inPoint;
      return { inPoint: nextIn, outPoint: safe };
    }),
  stepFrame: (frames) => {
    const s = get();
    const fps = clampFinite(s.project.fps, 12, 120, DEFAULT_FPS);
    const next = Math.max(0, getLivePlayhead() + frames / fps);
    seekLivePlayhead(next, false);
    set({ playheadPosition: next, isPlaying: false, playbackRate: 1 });
  },

  isPlaying: false,
  setIsPlaying: (playing) => {
    setLivePlaying(playing);
    if (!playing) {
      set({ isPlaying: false, playbackRate: 1, playheadPosition: getLivePlayhead() });
    } else {
      set({ isPlaying: true });
    }
  },
  playbackRate: 1,
  setPlaybackRate: (rate) => {
    if (!Number.isFinite(rate) || rate === 0) {
      set({ playbackRate: 1 });
      return;
    }
    const clamped = Math.max(-4, Math.min(4, rate));
    set({ playbackRate: clamped });
  },
  previewQuality: "auto",
  setPreviewQuality: (quality) => set({ previewQuality: quality }),
  isLooping: false,
  toggleLooping: () => set((s) => ({ isLooping: !s.isLooping })),
  masterVolume: 1,
  setMasterVolume: (vol) => set({ masterVolume: Math.max(0, Math.min(1, vol)) }),
  isMasterMuted: false,
  toggleMasterMute: () => set((s) => ({ isMasterMuted: !s.isMasterMuted })),
  lowResProxyMode: false,
  toggleLowResProxyMode: () => set((s) => ({ lowResProxyMode: !s.lowResProxyMode })),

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
      tracks: hydrateTrackMedia(prev.tracks, prev.assets),
      assets: prev.assets,
      project: prev.project,
      past: s.past.slice(0, -1),
      future: [current, ...s.future.slice(0, MAX_HISTORY - 1)],
      selectedClipId: null,
      selectedClipIds: [],
    });
  },
  redo: () => {
    const s = get();
    if (s.future.length === 0) return;
    const next = s.future[0];
    const current = makeSnapshot(s);
    set({
      tracks: hydrateTrackMedia(next.tracks, next.assets),
      assets: next.assets,
      project: next.project,
      past: [...s.past.slice(-(MAX_HISTORY - 1)), current],
      future: s.future.slice(1),
      selectedClipId: null,
      selectedClipIds: [],
    });
  },

  // UI Modals, Theme, Mode, Panels & Toast
  editorMode: loadInitialEditorMode(),
  setEditorMode: (mode) => {
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem("kroma-editor-mode", mode);
      }
    } catch {
      // ignore storage errors
    }
    set((s) => ({
      editorMode: mode,
      activeTool: mode === "easy" ? "selection" : s.activeTool,
    }));
  },
  studioTheme: "obsidian",
  setStudioTheme: (theme) => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = theme;
    }
    set({ studioTheme: theme });
  },
  leftDrawerTab: "media",
  setLeftDrawerTab: (tab) => set({ leftDrawerTab: tab, isLeftDrawerOpen: true }),
  isLeftDrawerOpen: true,
  setLeftDrawerOpen: (open) => set({ isLeftDrawerOpen: open }),
  isInspectorOpen: true,
  setInspectorOpen: (open) => set({ isInspectorOpen: open }),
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
    seekLivePlayhead(0, false);
    set({
      project: { ...DEFAULT_PROJECT },
      tracks: cloneTracks(DEFAULT_TRACKS),
      assets: [],
      selectedClipId: null,
      selectedClipIds: [],
      playheadPosition: 0,
      inPoint: null,
      outPoint: null,
      isPlaying: false,
      playbackRate: 1,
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
      const parsed: unknown = JSON.parse(json);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !("tracks" in parsed) ||
        !Array.isArray((parsed as { tracks: unknown }).tracks) ||
        (parsed as { tracks: unknown[] }).tracks.length === 0
      ) {
        return false;
      }

      const data = parsed as {
        project?: Partial<ProjectSettings>;
        tracks: unknown[];
        assets?: unknown[];
      };

      const rawProject =
        data.project && typeof data.project === "object" ? data.project : {};
      const safeProject: ProjectSettings = {
        name:
          typeof rawProject.name === "string" && rawProject.name.trim()
            ? rawProject.name.trim()
            : DEFAULT_PROJECT.name,
        width: Math.round(clampFinite(Number(rawProject.width), 160, 7680, DEFAULT_PROJECT.width)),
        height: Math.round(clampFinite(Number(rawProject.height), 160, 4320, DEFAULT_PROJECT.height)),
        fps: Math.round(clampFinite(Number(rawProject.fps), 12, 120, DEFAULT_PROJECT.fps)),
        backgroundColor:
          typeof rawProject.backgroundColor === "string" && rawProject.backgroundColor.trim()
            ? rawProject.backgroundColor
            : DEFAULT_PROJECT.backgroundColor,
      };

      const inTauri = isTauriEnv();
      const rawAssets: MediaAsset[] = Array.isArray(data.assets)
        ? data.assets
            .filter((a): a is MediaAsset => Boolean(a && typeof a === "object" && "id" in a))
            .map((a: MediaAsset) => ({
              ...a,
              src: inTauri && a.filePath ? convertFileSrc(a.filePath) : a.src || "",
              duration: clampFinite(Number(a.duration), MIN_CLIP_DURATION, 86400, 5),
              width: Math.max(0, Math.round(Number(a.width) || 0)),
              height: Math.max(0, Math.round(Number(a.height) || 0)),
            }))
        : [];
      const assetById = new Map(rawAssets.map((a) => [a.id, a]));

      const safeTracks: Track[] = data.tracks
        .filter((t): t is Track => Boolean(t && typeof t === "object" && "id" in t))
        .map((t: Track, idx: number) => {
          const trackType: "video" | "audio" = t.type === "audio" ? "audio" : "video";
          const safeItems: TimelineClip[] = Array.isArray(t.items)
            ? t.items
                .filter((c): c is TimelineClip => Boolean(c && typeof c === "object" && "id" in c))
                .map((c: TimelineClip) => {
                  const asset = c.assetId ? assetById.get(c.assetId) : undefined;
                  return {
                    ...c,
                    trackId: t.id,
                    kind: c.kind === "audio" || c.kind === "image" || c.kind === "text" ? c.kind : "video",
                    name: typeof c.name === "string" && c.name ? c.name : "Clip",
                    src: asset?.src || c.src,
                    start: Math.max(0, Number(c.start) || 0),
                    duration: clampFinite(Number(c.duration), MIN_CLIP_DURATION, 86400, 5),
                    trimIn: Math.max(0, Number(c.trimIn) || 0),
                    sourceDuration: clampFinite(Number(c.sourceDuration), MIN_CLIP_DURATION, 86400, 10),
                    speed: clampFinite(Number(c.speed), 0.25, 4, 1),
                    volume: clampFinite(Number(c.volume), 0, 2, 1),
                    muted: Boolean(c.muted),
                    transform: { ...DEFAULT_TRANSFORM, ...(c.transform || {}) },
                    colorGrade: { ...DEFAULT_COLOR_GRADE, ...(c.colorGrade || {}) },
                    transition: { ...DEFAULT_TRANSITION, ...(c.transition || {}) },
                    textStyle: c.textStyle ? { ...DEFAULT_TEXT_STYLE, ...c.textStyle } : undefined,
                  };
                })
            : [];
          return {
            id: String(t.id || `track-${idx}`),
            name: String(t.name || (trackType === "video" ? `V${idx + 1}` : `A${idx + 1}`)),
            type: trackType,
            isLocked: Boolean(t.isLocked),
            isMuted: Boolean(t.isMuted),
            isSolo: Boolean(t.isSolo),
            isHidden: Boolean(t.isHidden),
            items: safeItems,
          };
        });

      if (safeTracks.length === 0) return false;

      get().pushHistory();
      seekLivePlayhead(0, false);
      set({
        project: safeProject,
        tracks: safeTracks,
        assets: rawAssets,
        selectedClipId: null,
        selectedClipIds: [],
        playheadPosition: 0,
        inPoint: null,
        outPoint: null,
        isPlaying: false,
        playbackRate: 1,
      });
      return true;
    } catch {
      return false;
    }
  },
  };
});
