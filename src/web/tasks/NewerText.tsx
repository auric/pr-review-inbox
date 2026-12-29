// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The server got a newer text while the user edits the old one. The form keeps the edit, and only the user picks one of the two.
import { Button } from "@/components/ui/button";

export function NewerText(props: { what: string; text: string; onTake: () => void }) {
  return (
    <div data-newer className="grid justify-items-start gap-1.5 text-sm">
      <p role="status" className="m-0 text-warn">
        {props.what} changed after you began this edit. Save puts your text in its place.
      </p>
      <details className="w-full">
        <summary className="cursor-pointer text-ink-2">Show the newer text</summary>
        <pre className="m-0 mt-1 max-h-60 overflow-auto rounded-md border bg-card px-3 py-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
          {props.text || "The newer text is empty."}
        </pre>
      </details>
      <Button type="button" size="sm" variant="outline" onClick={props.onTake}>
        Use the newer text
      </Button>
    </div>
  );
}
