// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { useLayoutEffect, useRef } from "react";

// The focus target for the close of a sheet. Below an 840 px pane an open sheet hides the page (index.css .rl-page), and a hidden
// element takes no focus. So the focus moves after the commit that removes the sheet, and only when the close left it on the body.
export function useFocusBack(open: boolean) {
  const back = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = back.current;
    if (open || !el) return;
    back.current = null;
    const at = document.activeElement;
    if (el.isConnected && (!at || at === document.body)) el.focus({ preventScroll: true });
  }, [open]);
  return back;
}
