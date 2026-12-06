import { TemplateSceneSpec } from "../types/template";

/**
 * Generates an instant, crisp studio-grade backdrop image (PNG data URL)
 * matching the template's aspect ratio so templates preview and export with zero wait.
 */
export function generateTemplateBackdrop(
  scene: TemplateSceneSpec,
  projectWidth: number,
  projectHeight: number
): string {
  const maxDim = 720;
  const scale = Math.min(1, maxDim / Math.max(projectWidth, projectHeight));
  const w = Math.max(160, Math.round(projectWidth * scale));
  const h = Math.max(160, Math.round(projectHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  // Rich diagonal mesh gradient
  const [c1, c2, c3] = scene.palette;
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, c1);
  bg.addColorStop(0.55, c2);
  bg.addColorStop(1, c3);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Soft studio light orbs
  const orb1 = ctx.createRadialGradient(w * 0.22, h * 0.25, 0, w * 0.22, h * 0.25, Math.max(w, h) * 0.52);
  orb1.addColorStop(0, "rgba(255,255,255,0.16)");
  orb1.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = orb1;
  ctx.fillRect(0, 0, w, h);

  const orb2 = ctx.createRadialGradient(w * 0.82, h * 0.78, 0, w * 0.82, h * 0.78, Math.max(w, h) * 0.45);
  orb2.addColorStop(0, "rgba(0,0,0,0.28)");
  orb2.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = orb2;
  ctx.fillRect(0, 0, w, h);

  // Subtle architectural grid lines
  ctx.strokeStyle = "rgba(255,255,255,0.05)";
  ctx.lineWidth = 1;
  const step = Math.round(Math.min(w, h) / 8);
  for (let x = step; x < w; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = step; y < h; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Subtle top-right placeholder badge indicating users can replace footage on V1
  const badgeFontSize = Math.max(10, Math.round(Math.min(w, h) * 0.025));
  ctx.font = `600 ${badgeFontSize}px Inter, -apple-system, sans-serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillStyle = "rgba(255,255,255,0.34)";
  ctx.fillText(scene.label.toUpperCase(), w - Math.round(w * 0.05), Math.round(h * 0.045));

  if (scene.sublabel) {
    ctx.font = `500 ${Math.max(9, Math.round(badgeFontSize * 0.85))}px monospace`;
    ctx.fillStyle = "rgba(255,255,255,0.24)";
    ctx.fillText(
      scene.sublabel,
      w - Math.round(w * 0.05),
      Math.round(h * 0.045) + badgeFontSize * 1.35
    );
  }

  return canvas.toDataURL("image/png");
}
