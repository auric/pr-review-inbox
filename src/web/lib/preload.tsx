// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { type ComponentType, lazy, useState } from "react";

// React.lazy suspends on its first render even when the module is already loaded, so a focus request in that render finds no target.
// After preload() resolves, a new instance renders the component directly. An instance keeps its first type, so it never remounts.
export function preloadable<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | null = null;
  const preload = () =>
    load().then((c) => {
      ready = c;
      return c;
    });
  const Lazy = lazy(() => preload().then((c) => ({ default: c })));
  // biome-ignore lint/correctness/noComponentHookFactories: callers call preloadable() once at module scope, so the type stays stable.
  function Preloaded(props: P) {
    const [C] = useState<ComponentType<P>>(() => ready ?? (Lazy as ComponentType<P>));
    return <C {...props} />;
  }
  return { Component: Preloaded, preload };
}
