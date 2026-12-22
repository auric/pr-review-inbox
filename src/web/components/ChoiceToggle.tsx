// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The choice for a review comment: Fix, Push back, or Reply only. The task PR groups (ps6-ps7-plan.md PS6-C) and the Judge comments
// rows (docs/plans/judge-comments.md section 3) use it.
import { cn } from "cn";
import type { Choice } from "../../shared/outcome";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

const CHOICES: { value: Choice; label: string }[] = [
  { value: "fix", label: "Fix" },
  { value: "pushback", label: "Push back" },
  { value: "reply", label: "Reply only" },
];

// choices: other labels, or fewer choices. value null: no choice is pressed. clear: a click on the pressed choice clears it, else the choice stays.
export function ChoiceToggle(props: {
  value: Choice | null;
  choices?: { value: Choice; label: string }[];
  onChange: (c: Choice | null) => void;
  labelledBy: string;
  disabled?: boolean;
  clear?: boolean;
  className?: string;
}) {
  return (
    <ToggleGroup
      aria-labelledby={props.labelledBy}
      variant="outline"
      size="sm"
      spacing={0}
      className={cn("flex-wrap", props.className)}
      disabled={props.disabled}
      value={props.value ? [props.value] : []}
      onValueChange={(v) => {
        const c = v[0] as Choice | undefined;
        if (c || props.clear) props.onChange(c ?? null);
      }}
    >
      {(props.choices ?? CHOICES).map((c) => (
        <ToggleGroupItem
          key={c.value}
          value={c.value}
          className="aria-pressed:bg-foreground aria-pressed:font-semibold aria-pressed:text-background"
        >
          {c.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
