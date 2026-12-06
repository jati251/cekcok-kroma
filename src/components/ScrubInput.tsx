import React, { useRef, useState } from "react";
import { RotateCcw } from "lucide-react";

interface ScrubInputProps {
  label: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (val: number) => void;
  onCommit?: () => void;
}

/**
 * Premiere Pro / DaVinci Resolve style scrubbable numeric parameter.
 * - Drag horizontally to scrub (hold Shift for fine precision)
 * - Double-click to type an exact value
 * - Right-click or click reset icon to restore default
 */
export function ScrubInput({
  label,
  value,
  defaultValue,
  min,
  max,
  step = 1,
  unit = "",
  onChange,
  onCommit,
}: ScrubInputProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const dragRef = useRef<{ startX: number; startVal: number; moved: boolean } | null>(null);

  const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const formatted = value.toFixed(decimals);
  const isModified = Math.abs(value - defaultValue) > step * 0.4;
  const pct = Math.max(0, Math.min(100, ((value - min) / Math.max(0.0001, max - min)) * 100));

  const clampAndSnap = (raw: number) => {
    const clamped = Math.max(min, Math.min(max, raw));
    return Math.round(clamped / step) * step;
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || editing) return;
    e.preventDefault();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    onCommit?.();
    dragRef.current = { startX: e.clientX, startVal: value, moved: false };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    if (Math.abs(dx) > 2) dragRef.current.moved = true;
    const sensitivity = e.shiftKey ? 0.15 : 1;
    const range = max - min;
    const deltaVal = (dx / 180) * range * sensitivity;
    onChange(clampAndSnap(dragRef.current.startVal + deltaVal));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const commitText = () => {
    setEditing(false);
    const parsed = parseFloat(draft);
    if (!Number.isNaN(parsed)) {
      onCommit?.();
      onChange(clampAndSnap(parsed));
    }
  };

  return (
    <div className="grid grid-cols-[96px_1fr_16px] items-center gap-1.5 h-[22px]">
      <span className="text-[11px] text-zinc-400 truncate" title={label}>
        {label}
      </span>

      {/* Recessed Desktop Value Scrubber */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={() => {
          setDraft(formatted);
          setEditing(true);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onCommit?.();
          onChange(defaultValue);
        }}
        title="Drag left/right to scrub · Double-click to type · Right-click to reset"
        className="relative h-[20px] bg-[#111114] border border-[#2a2a31] hover:border-[#3d3d48] rounded-[2px] overflow-hidden cursor-ew-resize flex items-center justify-end px-1.5"
      >
        {/* Subtle inline progress fill */}
        <div
          className="absolute inset-y-0 left-0 bg-[#2563eb]/20 pointer-events-none"
          style={{ width: `${pct}%` }}
        />

        {editing ? (
          <input
            autoFocus
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitText();
              if (e.key === "Escape") setEditing(false);
            }}
            className="relative z-10 w-full bg-transparent text-right font-mono text-[10px] text-white outline-none"
          />
        ) : (
          <span className="relative z-10 font-mono text-[10px] text-[#60a5fa] font-medium">
            {formatted}
            {unit}
          </span>
        )}
      </div>

      {/* Tiny per-property reset button */}
      <button
        type="button"
        disabled={!isModified}
        onClick={() => {
          onCommit?.();
          onChange(defaultValue);
        }}
        title={`Reset ${label}`}
        className="w-4 h-4 flex items-center justify-center rounded-[2px] text-zinc-500 hover:text-white hover:bg-[#2a2a32] disabled:opacity-0 disabled:pointer-events-none"
      >
        <RotateCcw size={9} />
      </button>
    </div>
  );
}
