// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Plain text of a person or a run: 3 lines, then "Show all" when it has more. name: names the button where a page has several.
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function ClampText({ text, name, className }: { text: string; name?: string; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text has a new height.
  useLayoutEffect(() => {
    const p = ref.current;
    if (p && !all) setLong(p.scrollHeight > p.clientHeight + 1);
  }, [all, text]);
  const word = all ? "Show less" : "Show all";
  return (
    <div className="grid justify-items-start gap-0.5">
      <p
        ref={ref}
        className={cn("m-0 max-w-[72ch] text-sm whitespace-pre-wrap [overflow-wrap:anywhere]", !all && "line-clamp-3", className)}
      >
        {text}
      </p>
      {(long || all) && (
        <Button
          variant="link"
          size="xs"
          className="h-auto px-0"
          aria-expanded={all}
          aria-label={name && `${word} of ${name}`}
          onClick={() => setAll(!all)}
        >
          {word}
        </Button>
      )}
    </div>
  );
}
