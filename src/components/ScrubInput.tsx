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

const DRAG_DEADZONE_PX = 3;

/**
 * Precision desktop NLE scrubbable numeric input:
 * - Drag horizontally past 3px deadzone to scrub (Shift = 0.1x fine, Alt = 5x coarse)
 * - History commit fires ONCE when scrubbing begins (never on simple click or double-click)
 * - Double-click to type an exact value (auto-selects text)
 * - Right-click or reset icon restores default cleanly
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
  const [isScrubbing, setIsScrubbing] = useState(false);

  const dragRef = useRef<{
    startX: number;
    startVal: number;
    moved: boolean;
    committed: boolean;
    lastEmitted: number;
  } | null>(null);

  const safeValue = Number.isFinite(value) ? value : defaultValue;
  const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const formatted = safeValue.toFixed(decimals);
  const isModified = Math.abs(safeValue - defaultValue) > Math.max(step * 0.4, 0.0001);
  const pct = Math.max(0, Math.min(100, ((safeValue - min) / Math.max(0.0001, max - min)) * 100));

  const clampAndSnap = (raw: number): number => {
    if (!Number.isFinite(raw)) return defaultValue;
    const clamped = Math.max(min, Math.min(max, raw));
    const snapped = Math.round(clamped / step) * step;
    // Eliminate floating-point artifacts like 0.30000000000000004
    return Number(snapped.toFixed(decimals));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || editing) return;
    // Do not preventDefault on double-click so onDoubleClick fires reliably in all WebViews
    if (e.detail >= 2) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startVal: safeValue,
      moved: false,
      committed: false,
      lastEmitted: safeValue,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_DEADZONE_PX) return;
      drag.moved = true;
      setIsScrubbing(true);
      if (!drag.committed) {
        drag.committed = true;
        onCommit?.();
      }
    }

    const sensitivity = e.shiftKey ? 0.1 : e.altKey ? 3.5 : 1;
    const range = max - min;
    const effectiveDx = dx > 0 ? dx - DRAG_DEADZONE_PX : dx + DRAG_DEADZONE_PX;
    const deltaVal = (effectiveDx / 180) * range * sensitivity;
    const nextVal = clampAndSnap(drag.startVal + deltaVal);
    if (nextVal !== drag.lastEmitted) {
      drag.lastEmitted = nextVal;
      onChange(nextVal);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      dragRef.current = null;
      setIsScrubbing(false);
    }
  };

  const enterEditMode = () => {
    dragRef.current = null;
    setIsScrubbing(false);
    setDraft(formatted);
    setEditing(true);
  };

  const commitText = () => {
    setEditing(false);
    const parsed = parseFloat(draft.replace(",", "."));
    if (!Number.isFinite(parsed)) return;
    const nextVal = clampAndSnap(parsed);
    if (Math.abs(nextVal - safeValue) > 0.0001) {
      onCommit?.();
      onChange(nextVal);
    }
  };

  const handleReset = () => {
    if (!isModified) return;
    onCommit?.();
    onChange(defaultValue);
  };

  return (
    <div className="grid grid-cols-[80px_1fr_18px] items-center gap-1.5 h-[24px]">
      <span className="text-[10.5px] text-zinc-400 truncate" title={label}>
        {label}
      </span>

      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={enterEditMode}
        onContextMenu={(e) => {
          e.preventDefault();
          handleReset();
        }}
        title="Drag to scrub (Shift = fine, Alt = fast) · Double-click to type · Right-click to reset"
        className={`relative h-[22px] bg-[var(--panel-input)] border rounded-[4px] overflow-hidden cursor-ew-resize flex items-center justify-end px-2 transition-colors ${
          editing || isScrubbing
            ? "border-[var(--accent)]"
            : "border-[var(--panel-border)] hover:border-[var(--panel-border-strong)]"
        }`}
      >
        <div
          className="absolute inset-y-0 left-0 bg-[var(--accent-soft)] pointer-events-none"
          style={{ width: `${pct}%` }}
        />

        {editing ? (
          <input
            autoFocus
            type="text"
            aria-label={label}
            value={draft}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitText}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") commitText();
              if (e.key === "Escape") setEditing(false);
            }}
            className="relative z-10 w-full bg-transparent text-right font-mono tabular-nums text-[10px] text-white outline-none select-text"
          />
        ) : (
          <span className="relative z-10 font-mono tabular-nums text-[10px] text-zinc-100 font-medium">
            {formatted}
            {unit && <span className="text-zinc-500 ml-0.5">{unit}</span>}
          </span>
        )}
      </div>

      <button
        type="button"
        disabled={!isModified}
        onClick={handleReset}
        aria-label={`Reset ${label}`}
        title={`Reset ${label} to ${defaultValue}${unit}`}
        className="w-[18px] h-[18px] flex items-center justify-center rounded-[4px] text-zinc-500 hover:text-zinc-100 hover:bg-white/10 disabled:opacity-0 disabled:pointer-events-none transition-colors cursor-pointer"
      >
        <RotateCcw size={10} aria-hidden="true" />
      </button>
    </div>
  );
}
