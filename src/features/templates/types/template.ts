import { ClipColorGrade, ClipTextStyle, ClipTransform } from "../../../types/editor";

export type TemplateCategory = "all" | "social" | "youtube" | "promo" | "minimal";

export interface TemplateSceneSpec {
  name: string;
  start: number;
  duration: number;
  fadeIn: number;
  fadeOut: number;
  palette: [string, string, string];
  label: string;
  sublabel?: string;
}

export interface TemplateOverlaySpec {
  name: string;
  start: number;
  duration: number;
  fadeIn: number;
  fadeOut: number;
  transform: Partial<ClipTransform>;
  textStyle: ClipTextStyle;
}

export interface VideoTemplate {
  id: string;
  name: string;
  tagline: string;
  category: Exclude<TemplateCategory, "all">;
  aspectLabel: string;
  width: number;
  height: number;
  fps: number;
  totalDuration: number;
  previewGradient: string;
  colorGrade: ClipColorGrade;
  scenes: TemplateSceneSpec[];
  overlays: TemplateOverlaySpec[];
}

export interface TextPreset {
  id: string;
  name: string;
  tag: string;
  previewText: string;
  duration: number;
  fadeIn: number;
  fadeOut: number;
  transform: Partial<ClipTransform>;
  textStyle: ClipTextStyle;
}
