// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import type { MouseEvent, Ref } from "react";
import { cn } from "@/lib/utils";
import type { SettingsSection } from "../lib/route";

// The ID of the heading of each section.
export const HEADINGS: Record<SettingsSection, string> = {
  connection: "h-connection",
  checks: "checks-title",
  notifications: "notify-title",
  posts: "mark-title",
  appearance: "h-appearance",
  profiles: "h-profiles",
  quality: "h-quality",
  "task-ids": "h-taskids",
  tracker: "h-tracker",
  ci: "h-ci",
  tasks: "h-tasks",
  commands: "h-commands",
  clones: "h-clones",
  instructions: "h-instructions",
  limits: "h-limits",
};

// A modified click opens the section URL in a new tab or window.
const plainClick = (e: MouseEvent) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;

// The groups of section links. stacked: the menu in the list pane, one link below the other. Else one row in the page header of a narrow
// window, which scrolls sideways. active: the heading ID of the section on screen.
export function SectionNav({
  groups,
  active,
  stacked,
  listRef,
  onPick,
}: {
  groups: [string, [SettingsSection, string][]][];
  active: string | null;
  stacked: boolean;
  listRef: Ref<HTMLUListElement>;
  onPick: (e: MouseEvent<HTMLAnchorElement>, section: SettingsSection) => void;
}) {
  return (
    <nav aria-label="Settings sections" className="min-w-0">
      {/* The pill names the section in view, also by its shape. The padding of the row keeps the focus ring unclipped. */}
      <ul
        ref={listRef}
        className={cn(
          "flex list-none text-sm",
          stacked ? "m-0 flex-col gap-3 px-2 py-3.5" : "relative -mx-3 gap-x-4 overflow-x-auto p-1 [scrollbar-width:thin]",
        )}
      >
        {groups.map(([group, list]) => (
          <li key={group} className={stacked ? "grid gap-0.5" : "flex shrink-0 items-baseline gap-x-1"}>
            <span id={`sec-group-${group}`} className={cn("text-xs font-semibold text-muted-foreground", stacked ? "px-2 pb-0.5" : "px-1")}>
              {group}
            </span>
            <ul aria-labelledby={`sec-group-${group}`} className={cn("m-0 list-none p-0", stacked ? "grid gap-0.5" : "flex gap-x-1")}>
              {list.map(([section, label]) => {
                const id = HEADINGS[section];
                const on = active === id;
                return (
                  <li key={id} className={stacked ? undefined : "shrink-0"}>
                    <a
                      href={`/settings/${section}`}
                      data-sec={id}
                      aria-current={on || undefined}
                      className={cn(
                        "rounded-md px-2 transition-colors duration-150",
                        stacked ? "flex min-h-7 items-center py-1" : "block py-0.5 font-medium whitespace-nowrap",
                        on
                          ? "bg-sel text-foreground"
                          : stacked
                            ? "text-ink-2 hover:bg-hover hover:text-foreground"
                            : "text-pen hover:bg-hover",
                        on && stacked && "font-semibold",
                      )}
                      onClick={(e) => plainClick(e) && onPick(e, section)}
                    >
                      {label}
                    </a>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </nav>
  );
}
