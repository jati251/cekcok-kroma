import { ClipColorGrade, ClipTextStyle, ClipTransform } from "../types/editor";

export interface CompositorVisualLayer {
  kind: "video" | "image";
  /** Stable texture cache key (e.g. decoder slot ID or image URL) */
  slotKey: string;
  source: HTMLVideoElement | HTMLImageElement;
  srcWidth: number;
  srcHeight: number;
  transform: ClipTransform;
  colorGrade: ClipColorGrade;
  /** Final opacity 0..1 (already multiplied by clip fadeIn/fadeOut) */
  opacity: number;
  bypassEffects: boolean;
  /** Preview quality hint (0.25..1) used to scale/disable blur */
  quality: number;
  /** True when the media frame changed and texture must be re-uploaded */
  needsUpload: boolean;
}

export interface CompositorTextLayer {
  kind: "text";
  /** Stable cache key (clip.id) */
  slotKey: string;
  textStyle: ClipTextStyle;
  transform: ClipTransform;
  /** Final opacity 0..1 (already multiplied by clip fadeIn/fadeOut) */
  opacity: number;
  /** Preview quality hint (0.25..1) */
  quality: number;
}

export type CompositorLayer = CompositorVisualLayer | CompositorTextLayer;

interface TextureRecord {
  texture: WebGLTexture;
  width: number;
  height: number;
  hasUploaded: boolean;
  lastSrcSig: string;
}

interface TextRasterRecord {
  sig: string;
  canvas: HTMLCanvasElement;
  logicalW: number;
  logicalH: number;
  anchorOffsetX: number;
  anchorOffsetY: number;
  texture: WebGLTexture | null;
  uploadedToGl: boolean;
}

interface GlUniforms {
  u_quadSize: WebGLUniformLocation | null;
  u_anchorOffset: WebGLUniformLocation | null;
  u_scale: WebGLUniformLocation | null;
  u_rotation: WebGLUniformLocation | null;
  u_translate: WebGLUniformLocation | null;
  u_stageSize: WebGLUniformLocation | null;
  u_texture: WebGLUniformLocation | null;
  u_texelSize: WebGLUniformLocation | null;
  u_opacity: WebGLUniformLocation | null;
  u_brightness: WebGLUniformLocation | null;
  u_contrast: WebGLUniformLocation | null;
  u_saturate: WebGLUniformLocation | null;
  u_hue: WebGLUniformLocation | null;
  u_blur: WebGLUniformLocation | null;
}

const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;

uniform vec2 u_quadSize;
uniform vec2 u_anchorOffset;
uniform vec2 u_scale;
uniform float u_rotation;
uniform vec2 u_translate;
uniform vec2 u_stageSize;

out vec2 v_uv;

void main() {
  // Position in project logical pixels (origin at stage center, Y-down)
  vec2 p = a_pos * u_quadSize + u_anchorOffset;

  // Apply clip scale & flip
  p *= u_scale;

  // Apply clockwise rotation in Y-down screen space
  float c = cos(u_rotation);
  float s = sin(u_rotation);
  vec2 rotated = vec2(
    p.x * c - p.y * s,
    p.x * s + p.y * c
  );

  // Translate in project pixels
  vec2 worldPos = rotated + u_translate;

  // Convert to WebGL NDC [-1, 1] with Y-up
  vec2 ndc = vec2(
    worldPos.x / (u_stageSize.x * 0.5),
    -worldPos.y / (u_stageSize.y * 0.5)
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = a_uv;
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_texture;
uniform vec2 u_texelSize;
uniform float u_opacity;
uniform float u_brightness;
uniform float u_contrast;
uniform float u_saturate;
uniform float u_hue;
uniform float u_blur;

out vec4 outColor;

vec3 applyHueRotate(vec3 color, float angleRad) {
  float c = cos(angleRad);
  float s = sin(angleRad);
  mat3 m = mat3(
    0.213 + c * 0.787 - s * 0.213, 0.213 - c * 0.213 + s * 0.143, 0.213 - c * 0.213 - s * 0.787,
    0.715 - c * 0.715 - s * 0.715, 0.715 + c * 0.285 + s * 0.140, 0.715 - c * 0.715 + s * 0.715,
    0.072 - c * 0.072 + s * 0.928, 0.072 - c * 0.072 - s * 0.283, 0.072 + c * 0.928 + s * 0.072
  );
  return m * color;
}

vec4 sampleBlurred(vec2 uv, float radiusPx) {
  vec2 stepUv = u_texelSize * radiusPx;
  vec4 acc = texture(u_texture, uv) * 0.227027;
  vec2 d1 = stepUv * 0.75;
  vec2 d2 = stepUv * 1.15;

  // 4 axial taps
  acc += texture(u_texture, clamp(uv + vec2(d1.x, 0.0), 0.0, 1.0)) * 0.121621;
  acc += texture(u_texture, clamp(uv - vec2(d1.x, 0.0), 0.0, 1.0)) * 0.121621;
  acc += texture(u_texture, clamp(uv + vec2(0.0, d1.y), 0.0, 1.0)) * 0.121621;
  acc += texture(u_texture, clamp(uv - vec2(0.0, d1.y), 0.0, 1.0)) * 0.121621;

  // 4 diagonal taps
  acc += texture(u_texture, clamp(uv + vec2(d2.x, d2.y), 0.0, 1.0)) * 0.071622;
  acc += texture(u_texture, clamp(uv + vec2(-d2.x, d2.y), 0.0, 1.0)) * 0.071622;
  acc += texture(u_texture, clamp(uv + vec2(d2.x, -d2.y), 0.0, 1.0)) * 0.071622;
  acc += texture(u_texture, clamp(uv + vec2(-d2.x, -d2.y), 0.0, 1.0)) * 0.071622;

  return acc;
}

void main() {
  vec4 texel = u_blur > 0.01 ? sampleBlurred(v_uv, u_blur) : texture(u_texture, v_uv);

  vec3 rgb = texel.rgb;

  // Brightness
  if (abs(u_brightness - 1.0) > 0.001) {
    rgb *= u_brightness;
  }

  // Contrast
  if (abs(u_contrast - 1.0) > 0.001) {
    rgb = (rgb - 0.5) * u_contrast + 0.5;
  }

  // Saturation
  if (abs(u_saturate - 1.0) > 0.001) {
    float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3(luma), rgb, u_saturate);
  }

  // Hue rotation
  if (abs(u_hue) > 0.0005) {
    rgb = applyHueRotate(rgb, u_hue);
  }

  rgb = clamp(rgb, 0.0, 1.0);
  float alpha = texel.a * u_opacity;
  outColor = vec4(rgb, alpha);
}
`;

function parseHexColorRgb(hex: string): [number, number, number] {
  const clean = (hex || "#000000").replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return [
      Number.isFinite(r) ? r / 255 : 0,
      Number.isFinite(g) ? g / 255 : 0,
      Number.isFinite(b) ? b / 255 : 0,
    ];
  }
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [
    Number.isFinite(r) ? r / 255 : 0,
    Number.isFinite(g) ? g / 255 : 0,
    Number.isFinite(b) ? b / 255 : 0,
  ];
}

function hexToRgbaString(hex: string, alphaPercent: number): string {
  const [r, g, b] = parseHexColorRgb(hex);
  const a = Math.max(0, Math.min(1, alphaPercent / 100));
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

function buildFallbackCssFilter(
  g: ClipColorGrade,
  quality: number,
  renderScale: number,
  bypassEffects: boolean
): string {
  if (bypassEffects) return "none";
  const hasBrightness = g.brightness !== 100;
  const hasContrast = g.contrast !== 100;
  const hasSaturate = g.saturate !== 100;
  const hasHue = g.hue !== 0;
  const hasBlur = g.blur > 0 && quality > 0.25;
  if (!hasBrightness && !hasContrast && !hasSaturate && !hasHue && !hasBlur) {
    return "none";
  }
  const parts: string[] = [];
  if (hasBrightness) parts.push(`brightness(${g.brightness}%)`);
  if (hasContrast) parts.push(`contrast(${g.contrast}%)`);
  if (hasSaturate) parts.push(`saturate(${g.saturate}%)`);
  if (hasHue) parts.push(`hue-rotate(${g.hue}deg)`);
  if (hasBlur) {
    const scaledBlur = Math.max(0.5, g.blur * Math.min(quality, renderScale));
    parts.push(`blur(${scaledBlur.toFixed(2)}px)`);
  }
  return parts.join(" ");
}

/**
 * Single-Canvas WebGL2 GPU Preview Compositor with graceful Canvas2D fallback.
 *
 * Renders background color + stacked video, image, and cached text layers onto a
 * single `<canvas>` in one GPU pass with real-time fragment-shader color grading
 * (brightness, contrast, saturate, hue), 9-tap GPU Gaussian blur, and pooled
 * WebGL textures (zero per-frame texture creation/deletion).
 */
export class KromaWebGLCompositor {
  public readonly canvas: HTMLCanvasElement;

  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private uniforms: GlUniforms | null = null;

  private textures = new Map<string, TextureRecord>();
  private textCache = new Map<string, TextRasterRecord>();
  private measureCanvas: HTMLCanvasElement | null = null;
  private measureCtx: CanvasRenderingContext2D | null = null;

  private backingWidth = 2;
  private backingHeight = 2;
  private maxTextureSize = 4096;
  private contextLost = false;
  private onContextRestoredCb: (() => void) | null = null;

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
  };

  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.textures.clear();
    for (const rec of this.textCache.values()) {
      rec.texture = null;
      rec.uploadedToGl = false;
    }
    this.initWebGLResources();
    this.onContextRestoredCb?.();
  };

  constructor(onContextRestored?: () => void) {
    this.onContextRestoredCb = onContextRestored ?? null;
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.backingWidth;
    this.canvas.height = this.backingHeight;
    this.canvas.style.position = "absolute";
    this.canvas.style.inset = "0";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.display = "block";
    this.canvas.style.pointerEvents = "none";

    this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);

    this.initContext();
  }

  public get isWebGL2(): boolean {
    return this.gl !== null && !this.contextLost && this.program !== null;
  }

  private initContext(): void {
    try {
      const gl = this.canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      });
      if (gl) {
        this.gl = gl;
        if (this.initWebGLResources()) {
          return;
        }
        // Shader/program init failed — fall back to Canvas2D
        this.gl = null;
      }
    } catch {
      this.gl = null;
    }

    // Graceful Canvas2D fallback
    this.ctx2d = this.canvas.getContext("2d", { alpha: false });
  }

  private compileShader(
    gl: WebGL2RenderingContext,
    type: number,
    source: string
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private initWebGLResources(): boolean {
    const gl = this.gl;
    if (!gl) return false;

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return false;
    }

    // Unit quad: TRIANGLE_STRIP with (x, y, u, v)
    // Top-left (-0.5, -0.5) -> uv (0, 0), Bottom-right (0.5, 0.5) -> uv (1, 1)
    const vertices = new Float32Array([
      -0.5, -0.5, 0.0, 0.0,
       0.5, -0.5, 1.0, 0.0,
      -0.5,  0.5, 0.0, 1.0,
       0.5,  0.5, 1.0, 1.0,
    ]);

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) {
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      gl.deleteProgram(program);
      return false;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

    // layout(location = 0) a_pos
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    // layout(location = 1) a_uv
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.program = program;
    this.vao = vao;
    this.vbo = vbo;
    this.maxTextureSize = Math.min(
      4096,
      (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 4096
    );

    this.uniforms = {
      u_quadSize: gl.getUniformLocation(program, "u_quadSize"),
      u_anchorOffset: gl.getUniformLocation(program, "u_anchorOffset"),
      u_scale: gl.getUniformLocation(program, "u_scale"),
      u_rotation: gl.getUniformLocation(program, "u_rotation"),
      u_translate: gl.getUniformLocation(program, "u_translate"),
      u_stageSize: gl.getUniformLocation(program, "u_stageSize"),
      u_texture: gl.getUniformLocation(program, "u_texture"),
      u_texelSize: gl.getUniformLocation(program, "u_texelSize"),
      u_opacity: gl.getUniformLocation(program, "u_opacity"),
      u_brightness: gl.getUniformLocation(program, "u_brightness"),
      u_contrast: gl.getUniformLocation(program, "u_contrast"),
      u_saturate: gl.getUniformLocation(program, "u_saturate"),
      u_hue: gl.getUniformLocation(program, "u_hue"),
      u_blur: gl.getUniformLocation(program, "u_blur"),
    };

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(
      gl.SRC_ALPHA,
      gl.ONE_MINUS_SRC_ALPHA,
      gl.ONE,
      gl.ONE_MINUS_SRC_ALPHA
    );

    gl.viewport(0, 0, this.backingWidth, this.backingHeight);
    return true;
  }

  public resize(width: number, height: number): boolean {
    const safeW = Math.max(2, Math.round(width));
    const safeH = Math.max(2, Math.round(height));
    if (safeW === this.backingWidth && safeH === this.backingHeight) {
      return false;
    }
    this.backingWidth = safeW;
    this.backingHeight = safeH;
    this.canvas.width = safeW;
    this.canvas.height = safeH;
    if (this.gl && !this.contextLost) {
      this.gl.viewport(0, 0, safeW, safeH);
    }
    return true;
  }

  private createConfiguredTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  private getOrCreateTexture(gl: WebGL2RenderingContext, slotKey: string): TextureRecord | null {
    const existing = this.textures.get(slotKey);
    if (existing) return existing;
    const texture = this.createConfiguredTexture(gl);
    if (!texture) return null;
    const rec: TextureRecord = {
      texture,
      width: 1,
      height: 1,
      hasUploaded: false,
      lastSrcSig: "",
    };
    this.textures.set(slotKey, rec);
    return rec;
  }

  public deleteTexture(slotKey: string): void {
    const rec = this.textures.get(slotKey);
    if (rec) {
      if (this.gl && !this.contextLost) {
        this.gl.deleteTexture(rec.texture);
      }
      this.textures.delete(slotKey);
    }
    const textRec = this.textCache.get(slotKey);
    if (textRec) {
      if (textRec.texture && this.gl && !this.contextLost) {
        this.gl.deleteTexture(textRec.texture);
      }
      this.textCache.delete(slotKey);
    }
  }

  public pruneUnusedTextCaches(existingTextIds: Set<string>): void {
    for (const [id, rec] of this.textCache.entries()) {
      if (!existingTextIds.has(id)) {
        if (rec.texture && this.gl && !this.contextLost) {
          this.gl.deleteTexture(rec.texture);
        }
        this.textCache.delete(id);
      }
    }
  }

  private ensureMeasureCtx(): CanvasRenderingContext2D | null {
    if (!this.measureCtx) {
      this.measureCanvas = document.createElement("canvas");
      this.measureCanvas.width = 4;
      this.measureCanvas.height = 4;
      this.measureCtx = this.measureCanvas.getContext("2d");
    }
    return this.measureCtx;
  }

  private getOrRasterizeText(
    slotKey: string,
    style: ClipTextStyle,
    quality: number,
    renderScale: number
  ): TextRasterRecord | null {
    const useShadow = style.shadow && quality > 0.25;
    const quantizedScale = Math.max(0.25, Math.min(2, Math.round(renderScale * 8) / 8));
    const sig = `${style.text}\0${style.fontFamily}|${style.fontSize}|${style.fontWeight}|${style.color}|${style.backgroundColor}|${style.backgroundOpacity}|${style.align}|${useShadow}|${quantizedScale}`;

    const existing = this.textCache.get(slotKey);
    if (existing && existing.sig === sig) {
      return existing;
    }

    const mCtx = this.ensureMeasureCtx();
    if (!mCtx) return null;

    const fontSpec = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
    mCtx.font = fontSpec;

    const lines = style.text.split("\n");
    const lineHeight = style.fontSize * 1.24;
    const totalH = Math.max(lineHeight, lines.length * lineHeight);
    let maxLineW = 0;
    for (let i = 0; i < lines.length; i++) {
      const w = mCtx.measureText(lines[i]).width;
      if (w > maxLineW) maxLineW = w;
    }

    const hasBg = style.backgroundOpacity > 0;
    const padX = hasBg ? style.fontSize * 0.45 : 0;
    const padY = hasBg ? style.fontSize * 0.25 : 0;
    const boxW = Math.max(2, maxLineW + padX * 2);
    const boxH = Math.max(2, totalH + padY * 2);
    const shadowMargin = useShadow ? Math.ceil(Math.max(8, style.fontSize * 0.35)) : 4;

    const logicalW = boxW + shadowMargin * 2;
    const logicalH = boxH + shadowMargin * 2;

    // Fit within GPU max texture size
    const maxDim = Math.max(logicalW, logicalH);
    const clampedPixelScale =
      maxDim * quantizedScale > this.maxTextureSize
        ? this.maxTextureSize / maxDim
        : quantizedScale;

    const pixelW = Math.max(2, Math.ceil(logicalW * clampedPixelScale));
    const pixelH = Math.max(2, Math.ceil(logicalH * clampedPixelScale));

    const canvas = existing ? existing.canvas : document.createElement("canvas");
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.clearRect(0, 0, pixelW, pixelH);
    ctx.save();
    ctx.scale(clampedPixelScale, clampedPixelScale);

    if (hasBg) {
      ctx.fillStyle = hexToRgbaString(style.backgroundColor, style.backgroundOpacity);
      const radius = Math.min(24, style.fontSize * 0.25);
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(shadowMargin, shadowMargin, boxW, boxH, radius);
      } else {
        ctx.rect(shadowMargin, shadowMargin, boxW, boxH);
      }
      ctx.fill();
    }

    if (useShadow) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
      ctx.shadowBlur = Math.max(4, style.fontSize * 0.14);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(2, style.fontSize * 0.05);
    }

    ctx.font = fontSpec;
    ctx.fillStyle = style.color;
    ctx.textBaseline = "middle";
    ctx.textAlign = style.align;

    let textDrawX = shadowMargin + boxW / 2;
    if (style.align === "left") {
      textDrawX = shadowMargin + padX;
    } else if (style.align === "right") {
      textDrawX = shadowMargin + boxW - padX;
    }

    for (let i = 0; i < lines.length; i++) {
      const textDrawY = shadowMargin + padY + lineHeight * (i + 0.5);
      ctx.fillText(lines[i], textDrawX, textDrawY);
    }
    ctx.restore();

    let anchorOffsetX = 0;
    if (style.align === "left") {
      anchorOffsetX = maxLineW / 2;
    } else if (style.align === "right") {
      anchorOffsetX = -maxLineW / 2;
    }

    const record: TextRasterRecord = existing
      ? existing
      : {
          sig,
          canvas,
          logicalW,
          logicalH,
          anchorOffsetX,
          anchorOffsetY: 0,
          texture: null,
          uploadedToGl: false,
        };

    record.sig = sig;
    record.logicalW = logicalW;
    record.logicalH = logicalH;
    record.anchorOffsetX = anchorOffsetX;
    record.anchorOffsetY = 0;
    record.uploadedToGl = false;

    this.textCache.set(slotKey, record);
    return record;
  }

  /**
   * Renders the full scene (background + ordered layers bottom-to-top) onto the single canvas.
   */
  public render(
    projectWidth: number,
    projectHeight: number,
    backgroundColor: string,
    layers: readonly CompositorLayer[]
  ): void {
    const safeProjectW = Math.max(2, projectWidth);
    const safeProjectH = Math.max(2, projectHeight);
    const renderScale = this.backingWidth / safeProjectW;

    if (this.gl && !this.contextLost && this.program && this.vao && this.uniforms) {
      this.renderWebGL2(
        this.gl,
        this.program,
        this.vao,
        this.uniforms,
        safeProjectW,
        safeProjectH,
        renderScale,
        backgroundColor,
        layers
      );
      return;
    }

    if (this.ctx2d) {
      this.renderCanvas2D(
        this.ctx2d,
        safeProjectW,
        safeProjectH,
        renderScale,
        backgroundColor,
        layers
      );
    }
  }

  private renderWebGL2(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    vao: WebGLVertexArrayObject,
    u: GlUniforms,
    projectW: number,
    projectH: number,
    renderScale: number,
    backgroundColor: string,
    layers: readonly CompositorLayer[]
  ): void {
    const [bgR, bgG, bgB] = parseHexColorRgb(backgroundColor);
    gl.clearColor(bgR, bgG, bgB, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (layers.length === 0) return;

    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.u_texture, 0);
    gl.uniform2f(u.u_stageSize, projectW, projectH);

    const dstRatio = projectW / projectH;

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (layer.opacity <= 0.001) continue;

      if (layer.kind === "video" || layer.kind === "image") {
        if (layer.srcWidth <= 0 || layer.srcHeight <= 0) continue;

        const texRec = this.getOrCreateTexture(gl, layer.slotKey);
        if (!texRec) continue;

        gl.bindTexture(gl.TEXTURE_2D, texRec.texture);

        const srcSig =
          layer.kind === "image"
            ? (layer.source as HTMLImageElement).src
            : (layer.source as HTMLVideoElement).currentSrc || (layer.source as HTMLVideoElement).src;

        const shouldUpload =
          layer.needsUpload || !texRec.hasUploaded || texRec.lastSrcSig !== srcSig;

        if (shouldUpload) {
          try {
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              layer.source
            );
            texRec.width = layer.srcWidth;
            texRec.height = layer.srcHeight;
            texRec.hasUploaded = true;
            texRec.lastSrcSig = srcSig;
          } catch {
            // Skip frame if video frame isn't ready yet
            if (!texRec.hasUploaded) continue;
          }
        }

        const srcRatio = layer.srcWidth / layer.srcHeight;
        const drawW = srcRatio > dstRatio ? projectW : projectH * srcRatio;
        const drawH = srcRatio > dstRatio ? projectW / srcRatio : projectH;

        const { x, y, scale, rotation, flipH, flipV } = layer.transform;
        const sx = (scale / 100) * (flipH ? -1 : 1);
        const sy = (scale / 100) * (flipV ? -1 : 1);

        gl.uniform2f(u.u_quadSize, drawW, drawH);
        gl.uniform2f(u.u_anchorOffset, 0, 0);
        gl.uniform2f(u.u_scale, sx, sy);
        gl.uniform1f(u.u_rotation, (rotation * Math.PI) / 180);
        gl.uniform2f(u.u_translate, x, y);
        gl.uniform2f(u.u_texelSize, 1 / Math.max(1, texRec.width), 1 / Math.max(1, texRec.height));
        gl.uniform1f(u.u_opacity, layer.opacity);

        if (layer.bypassEffects) {
          gl.uniform1f(u.u_brightness, 1.0);
          gl.uniform1f(u.u_contrast, 1.0);
          gl.uniform1f(u.u_saturate, 1.0);
          gl.uniform1f(u.u_hue, 0.0);
          gl.uniform1f(u.u_blur, 0.0);
        } else {
          const g = layer.colorGrade;
          const blurRadius =
            g.blur > 0 && layer.quality > 0.25
              ? Math.max(0.5, g.blur * (texRec.width / Math.max(1, drawW)))
              : 0.0;
          gl.uniform1f(u.u_brightness, g.brightness / 100);
          gl.uniform1f(u.u_contrast, g.contrast / 100);
          gl.uniform1f(u.u_saturate, g.saturate / 100);
          gl.uniform1f(u.u_hue, (g.hue * Math.PI) / 180);
          gl.uniform1f(u.u_blur, blurRadius);
        }

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      } else if (layer.kind === "text") {
        if (!layer.textStyle.text.trim()) continue;
        const textRec = this.getOrRasterizeText(
          layer.slotKey,
          layer.textStyle,
          layer.quality,
          renderScale
        );
        if (!textRec) continue;

        if (!textRec.texture) {
          textRec.texture = this.createConfiguredTexture(gl);
          if (!textRec.texture) continue;
          textRec.uploadedToGl = false;
        }

        gl.bindTexture(gl.TEXTURE_2D, textRec.texture);
        if (!textRec.uploadedToGl) {
          try {
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              textRec.canvas
            );
            textRec.uploadedToGl = true;
          } catch {
            continue;
          }
        }

        const { x, y, scale, rotation, flipH, flipV } = layer.transform;
        const sx = (scale / 100) * (flipH ? -1 : 1);
        const sy = (scale / 100) * (flipV ? -1 : 1);

        gl.uniform2f(u.u_quadSize, textRec.logicalW, textRec.logicalH);
        gl.uniform2f(u.u_anchorOffset, textRec.anchorOffsetX, textRec.anchorOffsetY);
        gl.uniform2f(u.u_scale, sx, sy);
        gl.uniform1f(u.u_rotation, (rotation * Math.PI) / 180);
        gl.uniform2f(u.u_translate, x, y);
        gl.uniform2f(
          u.u_texelSize,
          1 / Math.max(1, textRec.canvas.width),
          1 / Math.max(1, textRec.canvas.height)
        );
        gl.uniform1f(u.u_opacity, layer.opacity);
        gl.uniform1f(u.u_brightness, 1.0);
        gl.uniform1f(u.u_contrast, 1.0);
        gl.uniform1f(u.u_saturate, 1.0);
        gl.uniform1f(u.u_hue, 0.0);
        gl.uniform1f(u.u_blur, 0.0);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }

    gl.bindVertexArray(null);
  }

  private renderCanvas2D(
    ctx: CanvasRenderingContext2D,
    projectW: number,
    projectH: number,
    renderScale: number,
    backgroundColor: string,
    layers: readonly CompositorLayer[]
  ): void {
    const w = this.backingWidth;
    const h = this.backingHeight;
    ctx.save();
    ctx.fillStyle = backgroundColor || "#000000";
    ctx.fillRect(0, 0, w, h);

    const scaleX = w / projectW;
    const scaleY = h / projectH;
    ctx.scale(scaleX, scaleY);

    const dstRatio = projectW / projectH;

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (layer.opacity <= 0.001) continue;

      if (layer.kind === "video" || layer.kind === "image") {
        if (layer.srcWidth <= 0 || layer.srcHeight <= 0) continue;
        const srcRatio = layer.srcWidth / layer.srcHeight;
        const drawW = srcRatio > dstRatio ? projectW : projectH * srcRatio;
        const drawH = srcRatio > dstRatio ? projectW / srcRatio : projectH;
        const { x, y, scale, rotation, flipH, flipV } = layer.transform;
        const sx = (scale / 100) * (flipH ? -1 : 1);
        const sy = (scale / 100) * (flipV ? -1 : 1);

        ctx.save();
        ctx.globalAlpha = layer.opacity;
        const flt = buildFallbackCssFilter(
          layer.colorGrade,
          layer.quality,
          renderScale,
          layer.bypassEffects
        );
        if (flt !== "none") {
          ctx.filter = flt;
        }
        ctx.translate(projectW / 2 + x, projectH / 2 + y);
        if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
        ctx.scale(sx, sy);
        try {
          ctx.drawImage(layer.source, -drawW / 2, -drawH / 2, drawW, drawH);
        } catch {
          // ignore unready media
        }
        ctx.restore();
      } else if (layer.kind === "text") {
        if (!layer.textStyle.text.trim()) continue;
        const textRec = this.getOrRasterizeText(
          layer.slotKey,
          layer.textStyle,
          layer.quality,
          renderScale
        );
        if (!textRec) continue;

        const { x, y, scale, rotation, flipH, flipV } = layer.transform;
        const sx = (scale / 100) * (flipH ? -1 : 1);
        const sy = (scale / 100) * (flipV ? -1 : 1);

        ctx.save();
        ctx.globalAlpha = layer.opacity;
        ctx.translate(projectW / 2 + x, projectH / 2 + y);
        if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
        ctx.scale(sx, sy);
        ctx.drawImage(
          textRec.canvas,
          textRec.anchorOffsetX - textRec.logicalW / 2,
          textRec.anchorOffsetY - textRec.logicalH / 2,
          textRec.logicalW,
          textRec.logicalH
        );
        ctx.restore();
      }
    }

    ctx.restore();
  }

  public dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored);

    if (this.gl && !this.contextLost) {
      for (const rec of this.textures.values()) {
        this.gl.deleteTexture(rec.texture);
      }
      for (const rec of this.textCache.values()) {
        if (rec.texture) {
          this.gl.deleteTexture(rec.texture);
        }
      }
      if (this.vbo) this.gl.deleteBuffer(this.vbo);
      if (this.vao) this.gl.deleteVertexArray(this.vao);
      if (this.program) this.gl.deleteProgram(this.program);
    }

    this.textures.clear();
    this.textCache.clear();
    this.program = null;
    this.vao = null;
    this.vbo = null;
    this.uniforms = null;
    this.gl = null;
    this.ctx2d = null;
    this.measureCanvas = null;
    this.measureCtx = null;
    this.canvas.remove();
  }
}
