import React, { useEffect, useRef } from "react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { sharedStageEngine } from "../../../engine/stageEngine";
import { sharedAudioEngine } from "../../../engine/audioEngine";
import {
  getLivePlayhead,
  getSeekGeneration,
  isLiveScrubbing,
  setLivePlayhead,
  subscribePlayhead,
} from "../../../engine/playbackClock";
import { PreviewQuality } from "../../../types/editor";

export interface PreviewStageStats {
  fps: number;
  renderScale: number;
  activeVideos: number;
}

export interface GpuPreviewStageProps {
  /** Accepts store PreviewQuality ("auto" | "full" | "half" | "quarter") or numeric scale (1 | 0.5 | 0.25) */
  quality?: PreviewQuality | number;
  bypassEffects?: boolean;
  respectLoopAndInOut?: boolean;
  className?: string;
  onMeterUpdate?: (levels: { left: number; right: number }) => void;
  onStatsUpdate?: (stats: PreviewStageStats) => void;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerCancel?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onDoubleClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
}

const STAGE_BASE_STYLE: React.CSSProperties = {
  position: "absolute",
  left: "50%",
  top: "50%",
  transformOrigin: "center center",
  overflow: "hidden",
  contain: "layout style paint",
  pointerEvents: "none",
};

function quantizeAutoScale(raw: number): number {
  if (raw <= 0.3) return 0.25;
  if (raw <= 0.44) return 0.375;
  if (raw <= 0.62) return 0.5;
  if (raw <= 0.85) return 0.75;
  return 1;
}

function resolveQualityParams(
  quality: PreviewQuality | number,
  viewportW: number,
  viewportH: number,
  projectW: number,
  projectH: number,
  adaptiveCap: number
): { qualityHint: number; renderScale: number } {
  if (quality === "full" || quality === 1) {
    return { qualityHint: 1, renderScale: 1 };
  }
  if (quality === "half" || quality === 0.5) {
    return { qualityHint: 0.5, renderScale: 0.5 };
  }
  if (quality === "quarter" || quality === 0.25) {
    return { qualityHint: 0.25, renderScale: 0.25 };
  }
  if (typeof quality === "number") {
    const clamped = Math.max(0.25, Math.min(1, quality));
    return { qualityHint: clamped, renderScale: clamped };
  }

  // "auto": match viewport physical pixels (capped at 1.5x DPR) and adapt under multi-layer load
  const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 1.5);
  const fitRatio =
    viewportW > 0 && viewportH > 0
      ? Math.min(
          (viewportW * dpr) / Math.max(1, projectW),
          (viewportH * dpr) / Math.max(1, projectH)
        )
      : 0.5;

  const target = Math.max(0.25, Math.min(adaptiveCap, fitRatio));
  const renderScale = quantizeAutoScale(target);
  const qualityHint = renderScale <= 0.3 ? 0.25 : renderScale <= 0.65 ? 0.5 : 1;
  return { qualityHint, renderScale };
}

/**
 * Single-Canvas WebGL2 GPU preview viewport shared by Pro Mode (ProgramMonitor)
 * and Easy Mode (EasyStage).
 *
 * Dynamically scales the WebGL2 backing store (`renderScale`) to match preview
 * quality & viewport pixels, while driving `sharedStageEngine` + `sharedAudioEngine`
 * with zero React re-renders during playback, scrubbing, or clip edits and zero
 * redundant GPU redraws when paused or between identical media frames.
 */
export function GpuPreviewStage({
  quality = "auto",
  bypassEffects = false,
  respectLoopAndInOut = true,
  className = "",
  onMeterUpdate,
  onStatsUpdate,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onDoubleClick,
}: GpuPreviewStageProps) {
  // Subscribe ONLY to structural project dimensions & play state — never to `tracks` or `playheadPosition`
  const projectWidth = useEditorStore((s) => s.project.width);
  const projectHeight = useEditorStore((s) => s.project.height);
  const projectBg = useEditorStore((s) => s.project.backgroundColor);
  const isPlaying = useEditorStore((s) => s.isPlaying);

  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const qualityRef = useRef<PreviewQuality | number>(quality);
  qualityRef.current = quality;
  const bypassEffectsRef = useRef(bypassEffects);
  bypassEffectsRef.current = bypassEffects;
  const respectLoopRef = useRef(respectLoopAndInOut);
  respectLoopRef.current = respectLoopAndInOut;
  const onMeterUpdateRef = useRef(onMeterUpdate);
  onMeterUpdateRef.current = onMeterUpdate;
  const onStatsUpdateRef = useRef(onStatsUpdate);
  onStatsUpdateRef.current = onStatsUpdate;

  // Live layout & adaptive resolution refs (mutated imperatively without React re-renders)
  const viewportSizeRef = useRef({ w: 640, h: 360 });
  const adaptiveCapRef = useRef(1);
  const renderScaleRef = useRef(1);
  const qualityHintRef = useRef(1);

  const applyStageGeometryRef = useRef<() => void>(() => {});
  applyStageGeometryRef.current = () => {
    const stage = stageRef.current;
    const viewport = viewportRef.current;
    if (!stage || !viewport) return;

    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    if (vw <= 0 || vh <= 0) return;

    viewportSizeRef.current.w = vw;
    viewportSizeRef.current.h = vh;

    const st = useEditorStore.getState();
    const pw = Math.max(1, st.project.width);
    const ph = Math.max(1, st.project.height);

    const { qualityHint, renderScale } = resolveQualityParams(
      qualityRef.current,
      vw,
      vh,
      pw,
      ph,
      adaptiveCapRef.current
    );

    renderScaleRef.current = renderScale;
    qualityHintRef.current = qualityHint;

    const fitScale = Math.min(vw / pw, vh / ph);
    const displayW = Math.max(2, Math.round(pw * fitScale));
    const displayH = Math.max(2, Math.round(ph * fitScale));

    stage.style.width = `${displayW}px`;
    stage.style.height = `${displayH}px`;
    stage.style.backgroundColor = st.project.backgroundColor || "#000000";
    stage.style.transform = "translate(-50%, -50%)";
  };

  // Recompute virtual stage dimensions whenever viewport resizes or project/quality changes
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    adaptiveCapRef.current = 1;
    applyStageGeometryRef.current();

    const ro = new ResizeObserver(() => {
      applyStageGeometryRef.current();
      if (!useEditorStore.getState().isPlaying) {
        const st = useEditorStore.getState();
        const pos = getLivePlayhead();
        const res = sharedStageEngine.sync(st.tracks, st.project, pos, false, {
          quality: qualityHintRef.current,
          renderScale: renderScaleRef.current,
          bypassEffects: bypassEffectsRef.current,
        });
        sharedAudioEngine.sync(st.tracks, pos, false, false, res.activeVideoElements);
      }
    });
    ro.observe(viewport);
    return () => ro.disconnect();
  }, [projectWidth, projectHeight, quality]);

  // Attach/detach pooled GPU stage DOM nodes once
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    sharedStageEngine.attachContainer(stage);
    return () => {
      sharedStageEngine.detachContainer(stage);
    };
  }, []);

  // Sync immediately when quality or bypassEffects toggles while paused
  useEffect(() => {
    if (isPlaying) return;
    applyStageGeometryRef.current();
    const st = useEditorStore.getState();
    const pos = getLivePlayhead();
    const res = sharedStageEngine.sync(st.tracks, st.project, pos, false, {
      quality: qualityHintRef.current,
      renderScale: renderScaleRef.current,
      bypassEffects,
    });
    sharedAudioEngine.sync(st.tracks, pos, false, false, res.activeVideoElements);
    onStatsUpdateRef.current?.({
      fps: 0,
      renderScale: renderScaleRef.current,
      activeVideos: res.activeVideoCount,
    });
  }, [quality, bypassEffects, isPlaying, projectWidth, projectHeight, projectBg]);

  // Paused / Scrub sync: stable subscription (NEVER tears down on clip/track edits!)
  useEffect(() => {
    if (isPlaying) return;

    let rafId = 0;
    let pendingScrub = false;
    let pendingForce = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastScrubTick = 0;

    const flushPausedSync = () => {
      rafId = 0;
      const isScrubbing = pendingScrub;
      const forceExact = pendingForce;
      pendingScrub = false;
      pendingForce = false;

      const st = useEditorStore.getState();
      if (st.isPlaying) return;
      const pos = getLivePlayhead();
      const res = sharedStageEngine.sync(st.tracks, st.project, pos, false, {
        quality: qualityHintRef.current,
        renderScale: renderScaleRef.current,
        bypassEffects: bypassEffectsRef.current,
        isScrubbing,
        forceSeek: forceExact,
      });
      sharedAudioEngine.sync(st.tracks, pos, false, false, res.activeVideoElements);
    };

    const schedulePausedSync = (isScrubbing: boolean, forceExact = false) => {
      if (forceExact) pendingForce = true;
      pendingScrub = isScrubbing && !pendingForce;
      if (!rafId) {
        rafId = requestAnimationFrame(flushPausedSync);
      }
    };

    // Initial crisp paused frame
    flushPausedSync();
    onMeterUpdateRef.current?.({ left: 0, right: 0 });

    // Re-composite once whenever a paused video seek/load or image decode completes
    sharedStageEngine.setOnFrameReady(() => {
      if (!useEditorStore.getState().isPlaying) {
        schedulePausedSync(false, false);
      }
    });

    // Listen to playhead scrubbing without React re-renders
    const unsubPlayhead = subscribePlayhead((_pos, playing) => {
      if (playing) return;
      const now = performance.now();
      const rapidScrub = isLiveScrubbing() || now - lastScrubTick < 110;
      lastScrubTick = now;

      schedulePausedSync(rapidScrub, false);

      if (settleTimer) clearTimeout(settleTimer);
      if (rapidScrub) {
        settleTimer = setTimeout(() => {
          settleTimer = null;
          if (!useEditorStore.getState().isPlaying) {
            schedulePausedSync(false, true);
          }
        }, 90);
      }
    });

    // Listen to tracks/project edits imperatively (0 React re-renders in GpuPreviewStage!)
    let prevTracks = useEditorStore.getState().tracks;
    let prevProject = useEditorStore.getState().project;
    const unsubStore = useEditorStore.subscribe((st) => {
      if (st.isPlaying) return;
      if (st.tracks !== prevTracks || st.project !== prevProject) {
        prevTracks = st.tracks;
        prevProject = st.project;
        schedulePausedSync(false, false);
      }
    });

    return () => {
      sharedStageEngine.setOnFrameReady(null);
      unsubPlayhead();
      unsubStore();
      if (rafId) cancelAnimationFrame(rafId);
      if (settleTimer) clearTimeout(settleTimer);
    };
  }, [isPlaying]);

  // Master smooth playback loop (zero Zustand mutations, adaptive Auto quality, J/K/L shuttle)
  useEffect(() => {
    if (!isPlaying) {
      sharedStageEngine.pauseAll();
      sharedAudioEngine.pauseAll();
      adaptiveCapRef.current = 1;
      applyStageGeometryRef.current();
      return;
    }

    sharedAudioEngine.resume();
    let rafId = 0;
    let lastNow = performance.now();
    let lastMeterNow = 0;
    let lastStatsNow = lastNow;
    let statsFrames = 0;
    let bufferingStartedAt: number | null = null;
    let currentPos = getLivePlayhead();
    let lastSeenSeekGen = getSeekGeneration();
    let lastSeenRate = useEditorStore.getState().playbackRate || 1;
    let lastMasterClipId: string | null = null;
    let lastReportedMasterPos: number | null = null;

    // Kick off frame 0 immediately so active decoders start right away
    {
      const st = useEditorStore.getState();
      const rate = st.playbackRate || 1;
      const res = sharedStageEngine.sync(st.tracks, st.project, currentPos, true, {
        quality: qualityHintRef.current,
        renderScale: renderScaleRef.current,
        playbackRate: rate,
        bypassEffects: bypassEffectsRef.current,
        forceSeek: false,
      });
      if (res.hasBufferingVideo) {
        bufferingStartedAt = lastNow;
        sharedAudioEngine.sync(st.tracks, currentPos, false, false, res.activeVideoElements, rate);
      } else {
        sharedAudioEngine.sync(st.tracks, currentPos, true, false, res.activeVideoElements, rate);
      }
    }

    const tick = (now: number) => {
      const frameDeltaMs = now - lastNow;
      const rawDt = Math.min(0.05, Math.max(0, frameDeltaMs / 1000));
      lastNow = now;
      statsFrames++;

      const st = useEditorStore.getState();
      const rate = st.playbackRate || 1;
      const seqEnd = Math.max(0.1, st.sequenceDuration);
      const loopStart = respectLoopRef.current ? (st.inPoint ?? 0) : 0;
      const loopEnd =
        respectLoopRef.current && st.outPoint !== null && st.outPoint > loopStart
          ? st.outPoint
          : seqEnd;

      let forceSeekThisFrame = false;

      if (rate !== lastSeenRate) {
        lastSeenRate = rate;
        forceSeekThisFrame = true;
      }

      // Detect external user seeks (e.g., clicking the timeline ruler while playing)
      const seekGen = getSeekGeneration();
      if (seekGen !== lastSeenSeekGen) {
        lastSeenSeekGen = seekGen;
        currentPos = getLivePlayhead();
        forceSeekThisFrame = true;
        bufferingStartedAt = null;
        lastReportedMasterPos = null;
      } else {
        // Hold playhead briefly (max 420ms) if an active cold clip hasn't decoded its first frame
        const holdingForBuffer =
          rate > 0 && bufferingStartedAt !== null && now - bufferingStartedAt < 420;
        if (!holdingForBuffer) {
          currentPos += rawDt * rate;
        }
      }

      // Handle forward/reverse sequence boundaries
      if (rate >= 0 && currentPos >= loopEnd) {
        if (respectLoopRef.current && st.isLooping) {
          currentPos = loopStart;
          forceSeekThisFrame = true;
          bufferingStartedAt = null;
        } else {
          currentPos = loopEnd;
          setLivePlayhead(currentPos, false);
          st.setIsPlaying(false);
          return;
        }
      } else if (rate < 0 && currentPos <= loopStart) {
        if (respectLoopRef.current && st.isLooping) {
          currentPos = loopEnd;
          forceSeekThisFrame = true;
          bufferingStartedAt = null;
        } else {
          currentPos = loopStart;
          setLivePlayhead(currentPos, false);
          st.setPlaybackRate(1);
          st.setIsPlaying(false);
          return;
        }
      }

      const res = sharedStageEngine.sync(st.tracks, st.project, currentPos, true, {
        quality: qualityHintRef.current,
        renderScale: renderScaleRef.current,
        playbackRate: rate,
        bypassEffects: bypassEffectsRef.current,
        forceSeek: forceSeekThisFrame,
      });

      // Slave playhead smoothly to the primary actively-playing <video>'s hardware clock.
      // Because the playhead tracks the hardware media clock instead of fighting it,
      // AVFoundation never gets forced into playbackRate flushes or hard-seek stutter loops.
      if (
        !forceSeekThisFrame &&
        rate > 0 &&
        res.masterVideoClockPos !== null &&
        res.masterVideoClipId !== null
      ) {
        if (res.masterVideoClipId !== lastMasterClipId) {
          lastMasterClipId = res.masterVideoClipId;
          lastReportedMasterPos = res.masterVideoClockPos;
        } else if (
          lastReportedMasterPos === null ||
          Math.abs(res.masterVideoClockPos - lastReportedMasterPos) > 0.002
        ) {
          // Only phase-lock when the media element's clock has actually ticked forward
          // (avoids jitter from coarse currentTime quantization between video frames)
          lastReportedMasterPos = res.masterVideoClockPos;
          const clockErr = res.masterVideoClockPos - currentPos;
          if (Math.abs(clockErr) > 0.015 && Math.abs(clockErr) < 0.75) {
            currentPos += clockErr * 0.35;
          }
        }
      } else if (res.masterVideoClipId === null) {
        lastMasterClipId = null;
        lastReportedMasterPos = null;
      }

      // Publish live playhead AFTER hardware clock alignment (0 React/Zustand re-renders)
      setLivePlayhead(currentPos, true);

      if (res.hasBufferingVideo && rate > 0) {
        if (bufferingStartedAt === null) {
          bufferingStartedAt = now;
        }
      } else {
        bufferingStartedAt = null;
      }

      const stillHoldingForBuffer =
        rate > 0 && bufferingStartedAt !== null && now - bufferingStartedAt < 420;

      sharedAudioEngine.sync(
        st.tracks,
        currentPos,
        !stillHoldingForBuffer,
        forceSeekThisFrame,
        res.activeVideoElements,
        rate
      );

      // NOTE: Never resize `stage.style.width/height` mid-playback — changing virtual stage
      // dimensions forces WebKit/CoreAnimation to reallocate GPU backing textures for every video layer.

      if (onMeterUpdateRef.current && now - lastMeterNow >= 33) {
        lastMeterNow = now;
        onMeterUpdateRef.current(sharedAudioEngine.getMeterLevels());
      }

      if (onStatsUpdateRef.current && now - lastStatsNow >= 450) {
        const elapsed = (now - lastStatsNow) / 1000;
        const fps = elapsed > 0 ? Math.round(statsFrames / elapsed) : 0;
        lastStatsNow = now;
        statsFrames = 0;
        onStatsUpdateRef.current({
          fps,
          renderScale: renderScaleRef.current,
          activeVideos: res.activeVideoCount,
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      sharedStageEngine.pauseAll();
      sharedAudioEngine.pauseAll();
    };
  }, [isPlaying]);

  return (
    <div
      ref={viewportRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onDoubleClick={onDoubleClick}
      className={`w-full h-full relative overflow-hidden ${className}`}
    >
      <div ref={stageRef} style={STAGE_BASE_STYLE} />
    </div>
  );
}
