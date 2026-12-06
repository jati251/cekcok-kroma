import {
  ClipColorGrade,
  ClipTextStyle,
  ClipTransform,
  ClipTransition,
  ProjectSettings,
  Track,
} from "../types/editor";

export const DEFAULT_FPS = 30;

export const ZOOM_LIMITS = {
  MIN: 8,
  MAX: 400,
  DEFAULT: 80,
} as const;

export const TRACK_HEIGHT_PX = {
  compact: 36,
  normal: 50,
  tall: 68,
} as const;

export const DEFAULT_PROJECT: ProjectSettings = {
  name: "Untitled Sequence",
  width: 1920,
  height: 1080,
  fps: 30,
  backgroundColor: "#000000",
};

export const ASPECT_PRESETS = [
  { id: "16:9", label: "16:9 HD", width: 1920, height: 1080 },
  { id: "9:16", label: "9:16 Vertical", width: 1080, height: 1920 },
  { id: "1:1", label: "1:1 Square", width: 1080, height: 1080 },
  { id: "4:3", label: "4:3 Classic", width: 1440, height: 1080 },
] as const;

export const DEFAULT_TRANSFORM: ClipTransform = {
  x: 0,
  y: 0,
  scale: 100,
  rotation: 0,
  opacity: 100,
  flipH: false,
  flipV: false,
};

export const DEFAULT_COLOR_GRADE: ClipColorGrade = {
  brightness: 100,
  contrast: 100,
  saturate: 100,
  hue: 0,
  blur: 0,
};

export const DEFAULT_TRANSITION: ClipTransition = {
  fadeIn: 0,
  fadeOut: 0,
};

export const DEFAULT_TEXT_STYLE: ClipTextStyle = {
  text: "Your Title Here",
  fontFamily: "Inter, sans-serif",
  fontSize: 72,
  fontWeight: "700",
  color: "#ffffff",
  backgroundColor: "#000000",
  backgroundOpacity: 45,
  align: "center",
  shadow: true,
};

export const CLIP_COLORS = {
  video: "#2563eb",
  audio: "#059669",
  image: "#d97706",
  text: "#7c3aed",
} as const;

export const COLOR_PRESETS: Array<{
  id: string;
  name: string;
  swatch: string;
  grade: ClipColorGrade;
}> = [
  {
    id: "normal",
    name: "Original",
    swatch: "linear-gradient(135deg, #52525b, #a1a1aa)",
    grade: { brightness: 100, contrast: 100, saturate: 100, hue: 0, blur: 0 },
  },
  {
    id: "cinematic",
    name: "Cinematic",
    swatch: "linear-gradient(135deg, #1e3a5f, #d97706)",
    grade: { brightness: 95, contrast: 118, saturate: 88, hue: -6, blur: 0 },
  },
  {
    id: "vivid",
    name: "Vivid Pop",
    swatch: "linear-gradient(135deg, #ec4899, #3b82f6)",
    grade: { brightness: 105, contrast: 112, saturate: 138, hue: 0, blur: 0 },
  },
  {
    id: "noir",
    name: "Noir B&W",
    swatch: "linear-gradient(135deg, #18181b, #e4e4e7)",
    grade: { brightness: 98, contrast: 135, saturate: 0, hue: 0, blur: 0 },
  },
  {
    id: "warm",
    name: "Golden Warm",
    swatch: "linear-gradient(135deg, #b45309, #fde68a)",
    grade: { brightness: 104, contrast: 105, saturate: 115, hue: -12, blur: 0 },
  },
  {
    id: "cool",
    name: "Cyber Cool",
    swatch: "linear-gradient(135deg, #0ea5e9, #6366f1)",
    grade: { brightness: 98, contrast: 110, saturate: 112, hue: 14, blur: 0 },
  },
  {
    id: "vintage",
    name: "Vintage Film",
    swatch: "linear-gradient(135deg, #78716c, #f59e0b)",
    grade: { brightness: 106, contrast: 90, saturate: 72, hue: -8, blur: 0 },
  },
  {
    id: "dreamy",
    name: "Soft Dream",
    swatch: "linear-gradient(135deg, #c084fc, #f472b6)",
    grade: { brightness: 108, contrast: 92, saturate: 108, hue: 4, blur: 1.2 },
  },
];

// Video tracks ordered top-to-bottom in UI (V2 overlays V1)
export const DEFAULT_TRACKS: Track[] = [
  { id: "v2", name: "V2", type: "video", isLocked: false, isMuted: false, isSolo: false, isHidden: false, items: [] },
  { id: "v1", name: "V1", type: "video", isLocked: false, isMuted: false, isSolo: false, isHidden: false, items: [] },
  { id: "a1", name: "A1", type: "audio", isLocked: false, isMuted: false, isSolo: false, isHidden: false, items: [] },
  { id: "a2", name: "A2", type: "audio", isLocked: false, isMuted: false, isSolo: false, isHidden: false, items: [] },
];
