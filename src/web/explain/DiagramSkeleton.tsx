// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The placeholder while the diagram code loads (pr/Markdown.tsx) and while a diagram draws (Diagram.tsx).
import { Skeleton } from "@/components/ui/skeleton";

// No role="status": one answer can hold several diagrams, and the panel around them has its own status line.
export const DiagramSkeleton = () => (
  <div className="relative grid w-full place-items-center">
    <Skeleton className="h-48 w-full motion-reduce:animate-none" />
    <span className="absolute text-sm text-muted-foreground">Drawing the diagram…</span>
  </div>
);
