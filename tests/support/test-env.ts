// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// bunfig.toml preloads this file for bun test only. A test file that sets no data folder, eval set folder, or secrets mode never reaches
// the user's data folder, the private eval set and its labels, or the OS credential store. bun test --parallel gives each file a fresh
// environment, so a file cannot inherit these values from an earlier file.
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = join(tmpdir(), `rl-test-data-${process.pid}`);
const evalLocal = join(tmpdir(), `rl-test-eval-local-${process.pid}`);
process.env.REVIEW_LOOP_SECRETS = "memory";
process.env.REVIEW_LOOP_DATA_DIR = dir;
// The opt-in gitlink check of harness.test.ts reads the user's own set, so REVIEW_LOOP_GITLINK_CHECK=1 keeps the given value.
if (process.env.REVIEW_LOOP_GITLINK_CHECK !== "1") process.env.REVIEW_LOOP_EVAL_LOCAL = evalLocal;
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(evalLocal, { recursive: true, force: true });
});
