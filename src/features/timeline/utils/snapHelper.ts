import { Track } from "../../../types/editor";

interface SnapParams {
  candidateStart: number;
  duration: number;
  tracks: Track[];
  playheadPosition: number;
  inPoint: number | null;
  outPoint: number | null;
  zoomLevel: number;
  excludeClipIds?: string[];
}

export function calculateSnapPosition({
  candidateStart,
  duration,
  tracks,
  playheadPosition,
  inPoint,
  outPoint,
  zoomLevel,
  excludeClipIds = [],
}: SnapParams): { snappedStart: number; snapGuideTime: number | null } {
  const thresholdSec = 10 / Math.max(1, zoomLevel);
  const points: number[] = [0, playheadPosition];
  if (inPoint !== null) points.push(inPoint);
  if (outPoint !== null) points.push(outPoint);

  const excludeSet = new Set(excludeClipIds);
  for (const track of tracks) {
    for (const clip of track.items) {
      if (excludeSet.has(clip.id)) continue;
      points.push(clip.start);
      points.push(clip.start + clip.duration);
    }
  }

  let bestDist = thresholdSec;
  let snappedStart = candidateStart;
  let snapGuideTime: number | null = null;
  const candidateEnd = candidateStart + duration;

  for (const pt of points) {
    const distStart = Math.abs(candidateStart - pt);
    if (distStart < bestDist) {
      bestDist = distStart;
      snappedStart = pt;
      snapGuideTime = pt;
    }
    const distEnd = Math.abs(candidateEnd - pt);
    if (distEnd < bestDist) {
      bestDist = distEnd;
      snappedStart = Math.max(0, pt - duration);
      snapGuideTime = pt;
    }
  }

  return { snappedStart, snapGuideTime };
}
