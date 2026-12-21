// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// A message counts as read when 50% of it is visible in the detail pane and the tab is visible (plan section 2), and it stays so until
// the send. A flush on page hide or unmount takes the messages that are on screen at that moment.
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { CommentDto } from "../../shared/dto";
import { acksHeld, isStale, sendRead } from "../shell/data";
import { createAck, isSeen } from "./ack";

// ponytail: 1% steps catch a message up to 50 times the pane height. A taller one needs per-element thresholds.
const THRESHOLDS = Array.from({ length: 101 }, (_, i) => i / 100);

// Observing again reports the current intersections.
function reobserve(observer: IntersectionObserver, nodes: Set<Element>) {
  for (const n of nodes) {
    observer.unobserve(n);
    observer.observe(n);
  }
}

const idOf = (el: Element) => Number((el as HTMLElement).dataset.id);

// Returns a ref callback for each unread message element. The element needs data-id.
export function useAck(pr: number, comments: CommentDto[]) {
  const ack = useRef<ReturnType<typeof createAck> | null>(null);
  const io = useRef<IntersectionObserver | null>(null);
  const nodes = useRef(new Set<Element>());
  // A mutation, so a stale session reaches the "service restarted" banner through the mutation cache.
  const read = useMutation({ mutationFn: ({ items }: { items: Parameters<typeof sendRead>[1] }) => sendRead(pr, items) });
  const mutate = useRef(read.mutateAsync);
  mutate.current = read.mutateAsync;

  useEffect(() => {
    // An open marks the PR read again.
    acksHeld.delete(pr);
    const a = createAck((items) => mutate.current({ items }), { fatal: isStale });
    ack.current = a;
    const observer = new IntersectionObserver(
      (entries) => {
        const live = document.visibilityState === "visible" && !acksHeld.has(pr);
        for (const e of entries)
          if (!isSeen(e)) a.gone(idOf(e.target));
          else if (live) a.seen(idOf(e.target));
      },
      // The detail pane scrolls inside [data-scroll]. Its box is the viewport for the 50% rule.
      { root: document.querySelector("[data-scroll]"), threshold: THRESHOLDS },
    );
    io.current = observer;
    for (const n of nodes.current) observer.observe(n);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") return a.flush();
      reobserve(observer, nodes.current);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", a.flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", a.flush);
      observer.disconnect();
      io.current = null;
      ack.current = null;
    };
    // PrDetail remounts per PR, so one tracker per mount is one per PR.
  }, [pr]);

  // A layout cleanup runs in the commit that removes the pane, so the messages on screen go out before their nodes report gone.
  useLayoutEffect(() => () => ack.current?.flush(), []);

  // After each commit, the rendered versions are the versions on screen.
  useEffect(() => {
    ack.current?.setRendered(comments.filter((c) => c.unread));
    // A new version keeps the DOM node, so the observer does not report a visible message again.
    if (io.current) reobserve(io.current, nodes.current);
  }, [comments]);

  return useCallback((el: HTMLElement | null) => {
    if (!el) return;
    nodes.current.add(el);
    io.current?.observe(el);
    return () => {
      nodes.current.delete(el);
      io.current?.unobserve(el);
      // An unobserved node gives no last report. The microtask runs after the flush of an unmount.
      const id = idOf(el);
      queueMicrotask(() => ack.current?.gone(id));
    };
  }, []);
}
