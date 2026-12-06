import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FlipHorizontal,
  FlipVertical,
  RotateCcw,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { TimelineClip } from "../../../types/editor";
import { COLOR_PRESETS } from "../../../constants/editor";
import { ScrubInput } from "../../../components/ScrubInput";
import { KromaTooltip } from "../../../components/KromaTooltip";

function Section({
  title,
  defaultOpen = true,
  right,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-[#24242b]">
      <div
        onClick={() => setOpen((o) => !o)}
        className="h-6 px-2 flex items-center justify-between bg-[#1c1c21] hover:bg-[#222228] cursor-default select-none"
      >
        <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-300">
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span>{title}</span>
        </div>
        <div onClick={(e) => e.stopPropagation()}>{right}</div>
      </div>
      {open && <div className="px-2.5 py-2 space-y-1.5 bg-[#17171a]">{children}</div>}
    </div>
  );
}

export function Inspector() {
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const tracks = useEditorStore((s) => s.tracks);
  const pushHistory = useEditorStore((s) => s.pushHistory);
  const updateClip = useEditorStore((s) => s.updateClip);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const updateClipColor = useEditorStore((s) => s.updateClipColor);
  const updateClipTransition = useEditorStore((s) => s.updateClipTransition);
  const updateClipText = useEditorStore((s) => s.updateClipText);
  const resetClipEffects = useEditorStore((s) => s.resetClipEffects);
  const duplicateClip = useEditorStore((s) => s.duplicateClip);
  const deleteClip = useEditorStore((s) => s.deleteClip);

  const selectedClip = useMemo<TimelineClip | null>(() => {
    if (!selectedClipId) return null;
    for (const t of tracks) {
      const found = t.items.find((c) => c.id === selectedClipId);
      if (found) return found;
    }
    return null;
  }, [tracks, selectedClipId]);

  const isVisual =
    selectedClip &&
    (selectedClip.kind === "video" ||
      selectedClip.kind === "image" ||
      selectedClip.kind === "text");
  const isAudioCapable =
    selectedClip && (selectedClip.kind === "audio" || selectedClip.kind === "video");

  return (
    <aside className="flex flex-col bg-[var(--panel-bg)] border border-[var(--panel-border)] h-full overflow-hidden">
      {/* Docked Panel Tab Strip */}
      <div className="h-[26px] flex items-end justify-between bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
        <div className="h-full px-3 flex items-center text-[11px] font-medium text-zinc-100 bg-[var(--panel-bg)] border-r border-[var(--panel-border)] border-t-2 border-t-[#3b82f6]">
          Effect Controls
        </div>

        {selectedClip && (
          <div className="flex items-center gap-0.5 px-1.5 h-full">
            <KromaTooltip label="Duplicate Clip" shortcut="Ctrl+D">
              <button
                onClick={() => duplicateClip(selectedClip.id)}
                className="p-1 rounded-[2px] text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
              >
                <Copy size={11} />
              </button>
            </KromaTooltip>
            <KromaTooltip label="Reset All Effects">
              <button
                onClick={() => resetClipEffects(selectedClip.id)}
                className="p-1 rounded-[2px] text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
              >
                <RotateCcw size={11} />
              </button>
            </KromaTooltip>
            <KromaTooltip label="Delete Clip" shortcut="Del">
              <button
                onClick={() => deleteClip(selectedClip.id)}
                className="p-1 rounded-[2px] text-zinc-400 hover:text-red-400 hover:bg-red-500/15"
              >
                <Trash2 size={11} />
              </button>
            </KromaTooltip>
          </div>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        {!selectedClip ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 gap-1 text-zinc-500">
            <span className="text-[11px] text-zinc-400">No Clip Selected</span>
            <span className="text-[10px] text-zinc-600">
              Select a clip on the timeline to edit Motion, Color, Audio, or Text
            </span>
          </div>
        ) : (
          <div>
            {/* Compact Clip Spec Strip */}
            <div className="px-2.5 py-1.5 bg-[#141417] border-b border-[#24242b] flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-zinc-100 truncate">
                {selectedClip.name}
              </span>
              <span className="font-mono text-[9px] text-zinc-400 shrink-0">
                {selectedClip.start.toFixed(2)}s · {selectedClip.duration.toFixed(2)}s
              </span>
            </div>

            {/* Text Overlay Section */}
            {selectedClip.kind === "text" && selectedClip.textStyle && (
              <Section title="Text">
                <textarea
                  rows={2}
                  value={selectedClip.textStyle.text}
                  onChange={(e) =>
                    updateClipText(selectedClip.id, { text: e.target.value })
                  }
                  className="w-full bg-[#101013] border border-[#2a2a31] focus:border-[#3b82f6] rounded-[2px] p-1.5 text-[11px] text-zinc-100 outline-none resize-none"
                  placeholder="Title text..."
                />
                <ScrubInput
                  label="Font Size"
                  value={selectedClip.textStyle.fontSize}
                  defaultValue={72}
                  min={18}
                  max={180}
                  unit="px"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipText(selectedClip.id, { fontSize: v })}
                />
                <ScrubInput
                  label="Bg Opacity"
                  value={selectedClip.textStyle.backgroundOpacity}
                  defaultValue={45}
                  min={0}
                  max={100}
                  unit="%"
                  onCommit={pushHistory}
                  onChange={(v) =>
                    updateClipText(selectedClip.id, { backgroundOpacity: v })
                  }
                />
                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <label className="flex items-center justify-between bg-[#111114] border border-[#2a2a31] rounded-[2px] px-1.5 h-[20px] text-[10px] text-zinc-400">
                    <span>Fill</span>
                    <input
                      type="color"
                      value={selectedClip.textStyle.color}
                      onChange={(e) =>
                        updateClipText(selectedClip.id, { color: e.target.value })
                      }
                      className="w-4 h-3.5 bg-transparent border-0 cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between bg-[#111114] border border-[#2a2a31] rounded-[2px] px-1.5 h-[20px] text-[10px] text-zinc-400">
                    <span>Box</span>
                    <input
                      type="color"
                      value={selectedClip.textStyle.backgroundColor}
                      onChange={(e) =>
                        updateClipText(selectedClip.id, {
                          backgroundColor: e.target.value,
                        })
                      }
                      className="w-4 h-3.5 bg-transparent border-0 cursor-pointer"
                    />
                  </label>
                </div>
              </Section>
            )}

            {/* Motion & Transform Section */}
            {isVisual && (
              <Section
                title="Motion"
                right={
                  <div className="flex items-center gap-0.5">
                    <button
                      onClick={() =>
                        updateClipTransform(
                          selectedClip.id,
                          { flipH: !selectedClip.transform.flipH },
                          true
                        )
                      }
                      title="Flip Horizontal"
                      className={`p-0.5 rounded-[2px] ${
                        selectedClip.transform.flipH
                          ? "bg-[#2563eb]/30 text-blue-400"
                          : "text-zinc-500 hover:text-white"
                      }`}
                    >
                      <FlipHorizontal size={11} />
                    </button>
                    <button
                      onClick={() =>
                        updateClipTransform(
                          selectedClip.id,
                          { flipV: !selectedClip.transform.flipV },
                          true
                        )
                      }
                      title="Flip Vertical"
                      className={`p-0.5 rounded-[2px] ${
                        selectedClip.transform.flipV
                          ? "bg-[#2563eb]/30 text-blue-400"
                          : "text-zinc-500 hover:text-white"
                      }`}
                    >
                      <FlipVertical size={11} />
                    </button>
                  </div>
                }
              >
                <ScrubInput
                  label="Position X"
                  value={selectedClip.transform.x}
                  defaultValue={0}
                  min={-960}
                  max={960}
                  unit="px"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipTransform(selectedClip.id, { x: v })}
                />
                <ScrubInput
                  label="Position Y"
                  value={selectedClip.transform.y}
                  defaultValue={0}
                  min={-540}
                  max={540}
                  unit="px"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipTransform(selectedClip.id, { y: v })}
                />
                <ScrubInput
                  label="Scale"
                  value={selectedClip.transform.scale}
                  defaultValue={100}
                  min={10}
                  max={300}
                  step={0.5}
                  unit="%"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipTransform(selectedClip.id, { scale: v })}
                />
                <ScrubInput
                  label="Rotation"
                  value={selectedClip.transform.rotation}
                  defaultValue={0}
                  min={-180}
                  max={180}
                  step={0.5}
                  unit="°"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipTransform(selectedClip.id, { rotation: v })}
                />
                <ScrubInput
                  label="Opacity"
                  value={selectedClip.transform.opacity}
                  defaultValue={100}
                  min={0}
                  max={100}
                  unit="%"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipTransform(selectedClip.id, { opacity: v })}
                />
              </Section>
            )}

            {/* Lumetri Color Section */}
            {(selectedClip.kind === "video" || selectedClip.kind === "image") && (
              <Section title="Lumetri Color">
                <div className="flex flex-wrap gap-1 pb-1">
                  {COLOR_PRESETS.slice(0, 6).map((p) => (
                    <button
                      key={p.id}
                      onClick={() => updateClipColor(selectedClip.id, p.grade, true)}
                      className="px-1.5 py-0.5 rounded-[2px] bg-[#121215] hover:bg-[#262630] border border-[#292931] text-[9px] text-zinc-300"
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
                <ScrubInput
                  label="Brightness"
                  value={selectedClip.colorGrade.brightness}
                  defaultValue={100}
                  min={20}
                  max={200}
                  unit="%"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipColor(selectedClip.id, { brightness: v })}
                />
                <ScrubInput
                  label="Contrast"
                  value={selectedClip.colorGrade.contrast}
                  defaultValue={100}
                  min={20}
                  max={200}
                  unit="%"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipColor(selectedClip.id, { contrast: v })}
                />
                <ScrubInput
                  label="Saturation"
                  value={selectedClip.colorGrade.saturate}
                  defaultValue={100}
                  min={0}
                  max={200}
                  unit="%"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipColor(selectedClip.id, { saturate: v })}
                />
                <ScrubInput
                  label="Hue"
                  value={selectedClip.colorGrade.hue}
                  defaultValue={0}
                  min={-180}
                  max={180}
                  unit="°"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipColor(selectedClip.id, { hue: v })}
                />
                <ScrubInput
                  label="Blur"
                  value={selectedClip.colorGrade.blur}
                  defaultValue={0}
                  min={0}
                  max={20}
                  step={0.5}
                  unit="px"
                  onCommit={pushHistory}
                  onChange={(v) => updateClipColor(selectedClip.id, { blur: v })}
                />
              </Section>
            )}

            {/* Time & Fades */}
            <Section title="Time & Fades">
              {selectedClip.kind !== "image" && selectedClip.kind !== "text" && (
                <ScrubInput
                  label="Speed"
                  value={selectedClip.speed}
                  defaultValue={1}
                  min={0.25}
                  max={4}
                  step={0.05}
                  unit="x"
                  onCommit={pushHistory}
                  onChange={(v) => updateClip(selectedClip.id, { speed: v })}
                />
              )}
              <ScrubInput
                label="Fade In"
                value={selectedClip.transition.fadeIn}
                defaultValue={0}
                min={0}
                max={Math.max(0.1, Math.min(5, selectedClip.duration / 2))}
                step={0.1}
                unit="s"
                onCommit={pushHistory}
                onChange={(v) => updateClipTransition(selectedClip.id, { fadeIn: v })}
              />
              <ScrubInput
                label="Fade Out"
                value={selectedClip.transition.fadeOut}
                defaultValue={0}
                min={0}
                max={Math.max(0.1, Math.min(5, selectedClip.duration / 2))}
                step={0.1}
                unit="s"
                onCommit={pushHistory}
                onChange={(v) => updateClipTransition(selectedClip.id, { fadeOut: v })}
              />
            </Section>

            {/* Audio */}
            {isAudioCapable && (
              <Section
                title="Audio"
                right={
                  <button
                    onClick={() =>
                      updateClip(selectedClip.id, { muted: !selectedClip.muted }, true)
                    }
                    className={`p-0.5 rounded-[2px] ${
                      selectedClip.muted
                        ? "text-red-400 bg-red-500/15"
                        : "text-zinc-400 hover:text-white"
                    }`}
                    title={selectedClip.muted ? "Unmute Clip" : "Mute Clip"}
                  >
                    {selectedClip.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
                  </button>
                }
              >
                <ScrubInput
                  label="Level"
                  value={Math.round(selectedClip.volume * 100)}
                  defaultValue={100}
                  min={0}
                  max={200}
                  unit="%"
                  onCommit={pushHistory}
                  onChange={(v) => updateClip(selectedClip.id, { volume: v / 100 })}
                />
              </Section>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
