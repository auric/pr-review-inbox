// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/get-commits.md section 5: the commits on the server that the task does not have. The author and the title are free
// text of other people, so they show as text only.
import type { PartCommits } from "./model";

export function TheirCommits({ of }: { of: PartCommits }) {
  return (
    <div data-their-commits className="grid min-w-0 gap-0.5 text-sm text-ink-2">
      {of.text && <p className="m-0 [overflow-wrap:anywhere]">{of.text}</p>}
      {of.lists.map((l) => (
        <div key={l.name} className="grid min-w-0 gap-0.5">
          {l.name && (
            <p translate="no" className="m-0">
              {l.name}
            </p>
          )}
          <ul
            aria-label={l.name ? `Commits on the server: ${l.name}` : "Commits on the server"}
            className="m-0 grid min-w-0 list-none gap-0.5 border-l-2 p-0 pl-3"
          >
            {l.commits.map((c) => {
              const line = `${c.author}: ${c.title}`;
              return (
                <li key={c.hash} translate="no" className="min-w-0 truncate" title={line}>
                  {line}
                </li>
              );
            })}
            {l.more > 0 && <li>and {l.more} more</li>}
          </ul>
        </div>
      ))}
    </div>
  );
}
