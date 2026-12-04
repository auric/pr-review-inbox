// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov
import { Check, Copy } from "lucide-react";
import { type ReactNode, type RefObject, useRef } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { OUTPUT_BYTES } from "../../shared/run-log";
import { copyText, useCopied } from "./clipboard";

// children: the visible text. Absent: an icon button, and label is its accessible name. select: the element that a blocked clipboard
// selects. The click does not reach a parent, so the button can sit in a <summary> and not toggle it.
export function CopyButton(props: {
  text: string | (() => string);
  label?: string;
  title?: string;
  select?: RefObject<HTMLElement | null>;
  className?: string;
  children?: ReactNode;
}) {
  const [copied, markCopied] = useCopied();
  const blocked = () => {
    const el = props.select?.current;
    if (!el) return toast.add({ title: "The clipboard is blocked here. Select the text and press Ctrl+C." });
    const d = el.closest("details");
    if (d) d.open = true;
    const r = document.createRange();
    r.selectNodeContents(el);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(r);
    toast.add({ title: "The clipboard is blocked here. The text is selected: press Ctrl+C to copy it." });
  };
  const icon = copied ? (
    <Check key={copied} data-icon="inline-start" aria-hidden className="rl-pop" />
  ) : (
    <Copy data-icon="inline-start" aria-hidden />
  );
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size={props.children ? "xs" : "icon-xs"}
        aria-label={props.label}
        title={props.title}
        className={props.className}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const text = typeof props.text === "string" ? props.text : props.text();
          copyText(text).then((ok) => (ok ? markCopied() : blocked()));
        }}
      >
        {icon}
        {props.children && (copied ? "Copied" : props.children)}
      </Button>
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </>
  );
}

// spec.md section 6.21.6: the end of the output of a Bash call, folded, with a Copy button. name: the command.
export function OutputFold({ text, name, className }: { text: string; name: string; className?: string }) {
  const pre = useRef<HTMLPreElement>(null);
  return (
    <details className={className}>
      <summary className="w-fit cursor-pointer rounded text-muted-foreground hover:text-foreground [[data-st=error]_&]:text-destructive">
        Output
        <CopyButton
          text={text}
          select={pre}
          label={`Copy the output of ${name}`}
          title={`Copy the output. The app keeps only the last ${OUTPUT_BYTES / 1024} KB of it.`}
          className="ml-1 align-middle"
        />
      </summary>
      <pre ref={pre} translate="no" className="m-0 max-h-72 overflow-auto font-mono whitespace-pre-wrap text-ink-2">
        {text.trimEnd() || "(no output)"}
      </pre>
    </details>
  );
}
