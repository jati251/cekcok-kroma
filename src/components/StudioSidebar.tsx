import { FolderOpen, LayoutTemplate, Type, Wand2 } from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";
import { LeftDrawerTab } from "../types/editor";
import { TemplatesPanel } from "../features/templates/components/TemplatesPanel";
import { TextPresetsPanel } from "../features/templates/components/TextPresetsPanel";
import { MediaBin } from "../features/media-bin/components/MediaBin";
import { EffectsPanel } from "../features/media-bin/components/EffectsPanel";
import { KromaTooltip } from "./KromaTooltip";

const RAIL_ITEMS: Array<{
  id: LeftDrawerTab;
  label: string;
  short: string;
  icon: typeof LayoutTemplate;
}> = [
  { id: "media", label: "Project Media Library", short: "Media", icon: FolderOpen },
  { id: "text", label: "Titles & Captions", short: "Text", icon: Type },
  { id: "fx", label: "Color Looks, Fades & Speed", short: "FX", icon: Wand2 },
  { id: "templates", label: "Project Templates", short: "Templates", icon: LayoutTemplate },
];

interface StudioSidebarProps {
  hideRail?: boolean;
}

export function StudioSidebar({ hideRail = false }: StudioSidebarProps) {
  const leftDrawerTab = useEditorStore((s) => s.leftDrawerTab);
  const setLeftDrawerTab = useEditorStore((s) => s.setLeftDrawerTab);
  const assetsCount = useEditorStore((s) => s.assets.length);

  return (
    <aside className="kroma-panel flex h-full w-full overflow-hidden">
      {/* Slim Desktop Icon Rail */}
      {!hideRail && (
        <nav
          aria-label="Studio workspace sections"
          className="w-[50px] bg-[var(--panel-header)] border-r border-[var(--panel-border)] flex flex-col items-center py-1.5 gap-1 shrink-0"
        >
          {RAIL_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = leftDrawerTab === item.id;
            return (
              <KromaTooltip key={item.id} label={item.label} side="right">
                <button
                  type="button"
                  aria-label={item.label}
                  aria-pressed={active}
                  onClick={() => setLeftDrawerTab(item.id)}
                  className={`relative w-[40px] py-1.5 rounded-[5px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--panel-elevated)] text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.04]"
                  }`}
                >
                  {active && (
                    <span className="absolute -left-[5px] top-1.5 bottom-1.5 w-[2px] rounded-r bg-[var(--accent)]" />
                  )}
                  <Icon
                    size={14}
                    className={active ? "text-[var(--accent-hover)]" : ""}
                    aria-hidden="true"
                  />
                  <span className="text-[8.5px] font-medium leading-none tracking-tight">
                    {item.short}
                  </span>
                  {item.id === "media" && assetsCount > 0 && (
                    <span className="absolute top-0.5 right-0.5 min-w-[13px] h-[13px] px-0.5 rounded-full bg-[var(--accent)] text-[8px] font-mono font-semibold text-white flex items-center justify-center leading-none">
                      {assetsCount}
                    </span>
                  )}
                </button>
              </KromaTooltip>
            );
          })}
        </nav>
      )}

      {/* Active Studio Panel Content */}
      <div className="flex-1 min-w-0 h-full overflow-hidden">
        {leftDrawerTab === "media" && <MediaBin />}
        {leftDrawerTab === "text" && <TextPresetsPanel />}
        {leftDrawerTab === "fx" && <EffectsPanel />}
        {leftDrawerTab === "templates" && <TemplatesPanel />}
      </div>
    </aside>
  );
}
