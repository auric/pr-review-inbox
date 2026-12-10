// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The note next to Save of Settings, Connection. A save of a new base URL or of a token of another user stops every run (jobs.ts
// onSettingsChanged). A new token of the same user and a new CA file stop nothing.

// The base URL as the server stores it (settings.ts normalize). null: the server refuses it, so the save stops nothing.
export function storedUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || u.search || u.hash) return null;
    return (u.origin + u.pathname).replace(/\/+$/, "");
  } catch {
    return null;
  }
}

// stored: the saved base URL, or null before the first save. runs: RunSlotsDto.stops.
export function stopNote(stored: string | null, url: string, token: string, runs: number): string | null {
  if (stored === null || runs <= 0) return null;
  const n = runs === 1 ? "1 run" : `${runs} runs`;
  const next = storedUrl(url);
  if (next !== null && next !== stored) return `${n} will stop. A new URL stops every run.`;
  if (token.trim()) return `${n} will stop if this token signs in as another user.`;
  return null;
}
