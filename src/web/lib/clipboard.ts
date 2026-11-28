// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov
import { useCallback, useEffect, useState } from "react";

// Call it inside the click handler, so the browser counts the copy as a user action. False: the clipboard is blocked or absent.
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// The "Copied" state of a copy button for 1.5 s. copied is a count, so a second copy within 1.5 s starts the time again.
// Use copied as the key of the check icon, so the icon pops again on each copy.
export function useCopied(): [copied: number, markCopied: () => void] {
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const h = setTimeout(() => setCopied(0), 1500);
    return () => clearTimeout(h);
  }, [copied]);
  return [copied, useCallback(() => setCopied((n) => n + 1), [])];
}
