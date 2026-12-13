// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import pkg from "../../package.json";

// scripts/compile.ts sets REVIEW_LOOP_COMMIT with --define. When Bun runs the source, the name is not declared.
declare const REVIEW_LOOP_COMMIT: string | undefined;

// The commit of a compiled binary. null when Bun runs the source.
export const BUILD_COMMIT: string | null = typeof REVIEW_LOOP_COMMIT === "string" ? REVIEW_LOOP_COMMIT : null;
export const COMPILED = BUILD_COMMIT !== null;
// The app build that ran a step (spec.md section 6.7, Baseline). A source run has no commit, so only the package version tells it.
export const APP_BUILD = `${pkg.version}+${BUILD_COMMIT ?? "source"}`;
