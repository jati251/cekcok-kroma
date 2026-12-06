import { Track } from "../../../types/editor";

interface SnapBaseParams {
  tracks: Track[];
  playheadPosition: number;
  inPoint: number | null;
  outPoint: number | null;
  zoomLevel: number;
  excludeClipIds?: string[];
}

interface SnapPositionParams extends SnapBaseParams {
  candidateStart: number;
  duration: number;
}

interface SnapEdgeParams extends SnapBaseParams {
  candidateTime: number;
  minTime?: number;
  maxTime?: number;
}

function collectSnapPoints({
  tracks,
  playheadPosition,
  inPoint,
  outPoint,
  excludeClipIds = [],
}: Omit<SnapBaseParams, "zoomLevel">): number[] {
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
  return points;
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
}: SnapPositionParams): { snappedStart: number; snapGuideTime: number | null } {
  const thresholdSec = 10 / Math.max(1, zoomLevel);
  const points = collectSnapPoints({
    tracks,
    playheadPosition,
    inPoint,
    outPoint,
    excludeClipIds,
  });

  let bestDist = thresholdSec;
  let snappedStart = Math.max(0, candidateStart);
  let snapGuideTime: number | null = null;
  const candidateEnd = snappedStart + duration;

  for (const pt of points) {
    const distStart = Math.abs(snappedStart - pt);
    if (distStart < bestDist) {
      bestDist = distStart;
      snappedStart = Math.max(0, pt);
      snapGuideTime = pt;
    }
    const distEnd = Math.abs(candidateEnd - pt);
    if (distEnd < bestDist) {
      bestDist = distEnd;
      const aligned = pt - duration;
      if (aligned >= 0) {
        snappedStart = aligned;
        snapGuideTime = pt;
      }
    }
  }

  return { snappedStart, snapGuideTime };
}

export function calculateEdgeSnap({
  candidateTime,
  tracks,
  playheadPosition,
  inPoint,
  outPoint,
  zoomLevel,
  excludeClipIds = [],
  minTime = 0,
  maxTime = Number.POSITIVE_INFINITY,
}: SnapEdgeParams): { snappedTime: number; snapGuideTime: number | null } {
  const clamped = Math.max(minTime, Math.min(maxTime, candidateTime));
  const thresholdSec = 10 / Math.max(1, zoomLevel);
  const points = collectSnapPoints({
    tracks,
    playheadPosition,
    inPoint,
    outPoint,
    excludeClipIds,
  });

  let bestDist = thresholdSec;
  let snappedTime = clamped;
  let snapGuideTime: number | null = null;

  for (const pt of points) {
    if (pt < minTime - 0.0001 || pt > maxTime + 0.0001) continue;
    const dist = Math.abs(clamped - pt);
    if (dist < bestDist) {
      bestDist = dist;
      snappedTime = Math.max(minTime, Math.min(maxTime, pt));
      snapGuideTime = snappedTime;
    }
  }

  return { snappedTime, snapGuideTime };
}

const RULER_STEPS: Array<{ major: number; minor: number }> = [
  { major: 0.2, minor: 0.1 },
  { major: 0.5, minor: 0.1 },
  { major: 1, minor: 0.2 },
  { major: 2, minor: 0.5 },
  { major: 5, minor: 1 },
  { major: 10, minor: 2 },
  { major: 15, minor: 5 },
  { major: 30, minor: 5 },
  { major: 60, minor: 15 },
  { major: 120, minor: 30 },
  { major: 300, minor: 60 },
  { major: 600, minor: 120 },
];

export function computeRulerStep(zoomLevel: number): { major: number; minor: number } {
  const minMajorSec = 78 / Math.max(1, zoomLevel);
  for (const step of RULER_STEPS) {
    if (step.major >= minMajorSec) return step;
  }
  return RULER_STEPS[RULER_STEPS.length - 1];
}
