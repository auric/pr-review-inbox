// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 1.6, limit hints: a message with each limit hint as a link to its Settings section. A click with
// a modifier key keeps the browser default.
import { formatRoute, limitLink, type SettingsSection } from "../lib/route";

// repo: the repository row of "Repository commands and rules" to open, as "PROJECT/repo".
export type OpenSettings = (section: SettingsSection, profile: string | null, repo?: string) => void;

// profile: the profile of the run, for the turn cap hint.
export function LimitText({ text, profile = null, onOpen }: { text: string; profile?: string | null; onOpen: OpenSettings }) {
  const l = limitLink(text, profile);
  if (!l) return text;
  const { section, profile: p } = l.route;
  return (
    <>
      {l.before}
      <a
        href={formatRoute(l.route)}
        className="underline underline-offset-2 hover:text-foreground"
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !section) return;
          e.preventDefault();
          onOpen(section, p);
        }}
      >
        {l.hint}
      </a>
      <LimitText text={l.after} profile={profile} onOpen={onOpen} />
    </>
  );
}
