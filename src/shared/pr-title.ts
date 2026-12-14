// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR title format of a repository (Settings > Project instructions). {key}: the Jira key or keys. {part}: "part 2 of 3", "plan",
// or empty for a task in one part. {title}: the text that the user or Claude writes.

export const DEFAULT_TITLE_FORMAT = "{key}: {title}";
export const TITLE_FORMAT_MAX = 100;
// The detector needs this many titles with a key at the start. One form must hold more than half of them.
export const DETECT_MIN = 3;
// The newest PR titles of a repository that the detector reads.
export const DETECT_SAMPLE = 30;

// The JIRA_KEY rule of shared/task.ts without its anchors.
const KEY = "[A-Z][A-Z0-9_]*-[1-9][0-9]*";
// "-" and ":" forms come before the bare form, which matches them too.
const FORMS: readonly [string, RegExp][] = [
  ["[{key}] {title}", new RegExp(`^\\[${KEY}\\]\\s*\\S`)],
  ["{key}: {title}", new RegExp(`^${KEY}:\\s*\\S`)],
  ["{key} - {title}", new RegExp(`^${KEY}\\s+[-\\u2013\\u2014]\\s+\\S`)],
  ["{key} {title}", new RegExp(`^${KEY}\\s+\\S`)],
];

// null: the format is valid. Else the sentence for the field.
export function titleFormatError(format: string): string | null {
  if (format.length > TITLE_FORMAT_MAX) return `Use at most ${TITLE_FORMAT_MAX} characters.`;
  if (!format.includes("{key}")) return "Add {key}.";
  const titles = format.split("{title}").length - 1;
  if (titles === 0) return "Add {title}.";
  return titles > 1 ? "Use {title} only once." : null;
}

// The {part} placeholder with its brackets or parentheses and one space before it.
const PART = / ?(?:\(\{part\}\)|\[\{part\}\]|\{part\})/g;

// The title with {key} and {part} filled and {title} left. A format without {part} gets the part in parentheses after the key, as the
// default format "{key}: {title}" always did.
export function titleHead(format: string, key: string, part: string): string {
  const f = format.includes("{part}") || !part ? format : format.replace("{key}", "{key} ({part})");
  return f
    .replace(PART, (m) => (part ? m.replace("{part}", part) : ""))
    .replaceAll("{key}", key)
    .replace(/^ +/, "");
}

// The text before and after {title} in a head.
export function titleEnds(head: string): { prefix: string; suffix: string } {
  const at = head.indexOf("{title}");
  return at < 0 ? { prefix: head, suffix: "" } : { prefix: head.slice(0, at), suffix: head.slice(at + "{title}".length) };
}

export const fillTitle = (head: string, title: string) => {
  const { prefix, suffix } = titleEnds(head);
  return `${prefix}${title}${suffix}`;
};

export const formatPrTitle = (format: string, p: { key: string; part: string; title: string }) =>
  fillTitle(titleHead(format, p.key, p.part), p.title);

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A leading copy of a key leaves the title: "[KEY] ", "KEY: ", "KEY - ", "KEY ", each with an optional "(part n of m)" or "(plan)". A key
// counts only as a whole token, so "ABC-421" never loses "ABC-42".
export function stripTitleKey(title: string, keys: readonly string[]): string {
  for (const k of keys) {
    if (!k) continue;
    const m = new RegExp(`^\\[?${escaped(k)}(?![0-9])(?:\\s*\\((?:part [0-9]+ of [0-9]+|plan)\\))?\\]?\\s*[:\\-\\u2013\\u2014]?\\s*`).exec(
      title,
    );
    if (m) return title.slice(m[0].length);
  }
  return title;
}

// The form of the Jira key that most recent PR titles of a repository share. null: fewer than DETECT_MIN titles with a key, or no form
// holds more than half of them.
export function detectTitleFormat(titles: readonly string[]): string | null {
  const counts = new Map<string, number>();
  let keyed = 0;
  for (const raw of titles) {
    const form = FORMS.find(([, re]) => re.test(raw.trim()));
    if (!form) continue;
    keyed++;
    counts.set(form[0], (counts.get(form[0]) ?? 0) + 1);
  }
  if (keyed < DETECT_MIN) return null;
  for (const [form, n] of counts) if (n * 2 > keyed) return form;
  return null;
}
