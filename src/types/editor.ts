export type MediaKind = "video" | "audio" | "image" | "text";

export interface ClipTransform {
  x: number;        // px offset from center
  y: number;        // px offset from center
  scale: number;    // percentage (default 100)
  rotation: number; // degrees (default 0)
  opacity: number;  // 0..100 (default 100)
  flipH: boolean;
  flipV: boolean;
}

export interface ClipColorGrade {
  brightness: number; // 0..200 (default 100)
  contrast: number;   // 0..200 (default 100)
  saturate: number;   // 0..200 (default 100)
  hue: number;        // -180..180 (default 0)
  blur: number;       // 0..20 px (default 0)
}

export interface ClipTransition {
  fadeIn: number;  // seconds (default 0)
  fadeOut: number; // seconds (default 0)
}

export interface ClipTextStyle {
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: "400" | "600" | "700" | "800";
  color: string;
  backgroundColor: string;
  backgroundOpacity: number; // 0..100
  align: "left" | "center" | "right";
  shadow: boolean;
}

export interface MediaAsset {
  id: string;
  name: string;
  kind: Exclude<MediaKind, "text">;
  src: string;          // Blob URL or Tauri convertFileSrc URL
  filePath?: string;    // Native path if imported via Tauri
  duration: number;     // seconds (images default to 5s)
  width: number;
  height: number;
  hasAudio: boolean;
  fileSize?: number;
  thumbnail?: string;
  thumbnails?: string[];
  waveform?: number[];
}

export interface TimelineClip {
  id: string;
  assetId?: string;
  trackId: string;
  kind: MediaKind;
  name: string;
  src?: string;
  color: string;
  start: number;          // timeline start in seconds
  duration: number;       // timeline duration in seconds
  trimIn: number;         // offset into source media in seconds
  sourceDuration: number; // full source media duration
  speed: number;          // 0.25..4 (default 1)
  volume: number;         // 0..2 (default 1)
  muted: boolean;
  linkedClipId?: string;
  hasAudio?: boolean;
  width?: number;
  height?: number;
  thumbnail?: string;
  thumbnails?: string[];
  waveform?: number[];
  transform: ClipTransform;
  colorGrade: ClipColorGrade;
  transition: ClipTransition;
  textStyle?: ClipTextStyle;
}

export interface Track {
  id: string;
  name: string;
  type: "video" | "audio";
  isLocked: boolean;
  isMuted: boolean;
  isSolo: boolean;
  isHidden: boolean;
  items: TimelineClip[];
}

export interface ProjectSettings {
  name: string;
  width: number;
  height: number;
  fps: number;
  backgroundColor: string;
}

export type Tool = "selection" | "razor" | "hand" | "text";

export type ZoomMode = "fit" | "100%" | "50%" | "25%";

export interface DragPayload {
  type: "asset";
  asset: MediaAsset;
}

export interface DragCursorPosition {
  x: number;
  y: number;
}
