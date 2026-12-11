import { Check } from "lucide-react";
import type { ReactNode } from "react";
import type { ActiveTab } from "@/types";
import { cn } from "@/lib/utils";
import { HeaderPopover, type PopoverTriggerProps } from "./HeaderPopover";
import { FOCUS_RING_INSET } from "./headerStyles";
import { MVK_TABS } from "./navTabs";

/**
 * Az „MVK” gomb: a hálózat oldalai (Forgalom, Végállomás, Statisztika) egy lenyílóban.
 * A gombot a hívó rajzolja (asztali fül, mobil alsó sáv); a lista közös.
 */
export function MvkMenu({
  activeTab,
  setActiveTab,
  panelClassName,
  transformOrigin,
  className,
  renderTrigger,
}: {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  panelClassName: string;
  transformOrigin?: string;
  className?: string;
  renderTrigger: (trigger: PopoverTriggerProps, isOpen: boolean) => ReactNode;
}) {
  return (
    <HeaderPopover label="MVK" panelClassName={cn("w-56 p-1.5", panelClassName)} transformOrigin={transformOrigin} className={className} renderTrigger={renderTrigger}>
      {(close) => (
        <ul>
          {MVK_TABS.map((tab) => {
            const Icon = tab.icon;
            const on = activeTab === tab.id;
            return (
              <li key={tab.id}>
                <button
                  type="button"
                  aria-current={on ? "page" : undefined}
                  onClick={() => {
                    setActiveTab(tab.id);
                    close();
                  }}
                  className={cn(
                    "flex min-h-11 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm font-semibold transition-colors duration-fast hover:bg-accent",
                    on ? "text-primary" : "text-foreground",
                    FOCUS_RING_INSET,
                  )}
                >
                  <Icon aria-hidden className="h-4 w-4 shrink-0" />
                  <span className="flex-1">{tab.label}</span>
                  {on ? <Check aria-hidden className="h-4 w-4" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </HeaderPopover>
  );
}
