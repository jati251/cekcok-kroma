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
          sideOffset={5}
          className="z-50 px-2 py-1 rounded-[2px] bg-[#1e1e24] border border-[#353540] text-[10px] text-zinc-200 shadow-lg flex items-center gap-2 select-none"
        >
          <span>{label}</span>
          {shortcut && (
            <kbd className="px-1 py-0.2 rounded-[2px] bg-[#111114] border border-[#2d2d36] font-mono text-[9px] text-zinc-400">
              {shortcut}
            </kbd>
          )}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
