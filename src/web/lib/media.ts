// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { useSyncExternalStore } from "react";

// index.css: one pane at a time below 760 px. Menu content is a portal, so only script can read this width for it.
// The query starts on first use, so a module import outside a browser does not need window.
let narrow: MediaQueryList | undefined;
const query = () => {
  narrow ??= window.matchMedia("(max-width: 759px)");
  return narrow;
};
const subscribe = (fn: () => void) => {
  query().addEventListener("change", fn);
  return () => query().removeEventListener("change", fn);
};
export const useNarrow = () =>
  useSyncExternalStore(
    subscribe,
    () => query().matches,
    () => false,
  );
