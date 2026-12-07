import { MediaAsset, TimelineClip, Track } from "../types/editor";

export const MIN_CLIP_DURATION = 0.1;

export function isInfiniteSourceKind(kind: TimelineClip["kind"]): boolean {
  return kind === "image" || kind === "text";
}

export function cloneClipNested(c: TimelineClip): TimelineClip {
  return {
    ...c,
    transform: { ...c.transform },
    colorGrade: { ...c.colorGrade },
    transition: { ...c.transition },
    textStyle: c.textStyle ? { ...c.textStyle } : undefined,
  };
}

/**
 * Clones tracks for undo/redo history while stripping heavy base64 thumbnails & waveform arrays.
 * These visual caches are rehydrated from `assets` on undo/redo to keep RAM low on long sessions.
 */
export function cloneTracks(tracks: Track[]): Track[] {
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

export function hydrateTrackMedia(tracks: Track[], assets: MediaAsset[]): Track[] {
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

export function hasTrackOverlap(items: TimelineClip[], start: number, duration: number): boolean {
  const end = start + duration;
  return items.some((c) => c.start < end - 0.001 && c.start + c.duration > start + 0.001);
}

/**
 * Premiere-style non-overlapping overwrite resolution on a single track.
 * Clips that are completely covered by `incoming` are removed;
 * clips partially covered are trimmed or split around `incoming`.
 */
export function resolveTrackOverlaps(items: TimelineClip[], incoming: TimelineClip): TimelineClip[] {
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

export function createTrackModel(existingTracks: Track[], type: "video" | "audio"): Track {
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
export function findFreeAudioTrack(tracks: Track[], start: number, duration: number): Track | null {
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
export function findFreeOverlayVideoTrack(tracks: Track[], start: number, duration: number): Track | null {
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

export function applySplitOnTracks(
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
