import React from "react";
import * as Tooltip from "@radix-ui/react-tooltip";

interface KromaTooltipProps {
  label: string;
  shortcut?: string;
  side?: "top" | "right" | "bottom" | "left";
  children: React.ReactNode;
}

export function KromaTooltip({
  label,
  shortcut,
  side = "top",
  children,
}: KromaTooltipProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side={side}
          sideOffset={6}
          className="z-50 px-2 py-1 rounded-[5px] bg-[var(--panel-elevated)] border border-[var(--panel-border-strong)] text-[10.5px] text-zinc-100 shadow-lg flex items-center gap-2 select-none"
        >
          <span>{label}</span>
          {shortcut && (
            <kbd className="px-1 py-0.2 rounded-[3px] bg-[var(--panel-input)] border border-[var(--panel-border)] font-mono text-[9px] text-zinc-300">
              {shortcut}
            </kbd>
          )}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
