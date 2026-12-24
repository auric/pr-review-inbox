// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import type { FileKind } from "../../shared/dto";
import { DEFAULT_TEST_GLOBS } from "../../shared/task";

// docs/plans/review-v2/tests-and-docs.md WP-TD2: the kind of file of a finding or an eval bug, by its path. Review quality and
// scripts/eval use it. The document globs are the Markdown, reStructuredText, and AsciiDoc extensions of github-linguist
// languages.yml. The document check comes first, because the test globs hold "spec/", and a spec folder can hold documents. A .txt file
// is no document: CMakeLists.txt and requirements.txt are code. TEST_DIR adds folders such as "tests_unit/" and "test-data/", which the
// default globs of the app do not hold.
const DOC_GLOBS = ["*.md", "*.markdown", "*.mdx", "*.rst", "*.adoc", "*.asciidoc"] as const;
const TEST_DIR = /(^|\/)tests?[_-][^/]*\//i;
export function fileKind(path: string): FileKind {
  const any = (globs: readonly string[]) => globs.some((g) => globMatch(g, path));
  return any(DOC_GLOBS) ? "document" : any(DEFAULT_TEST_GLOBS) || TEST_DIR.test(path) ? "test" : "product";
}

// gitignore(5) pattern rules: a pattern without "/" matches a name at any depth, a "/" at the start or in the middle anchors it to the
// top folder, and a "/" at the end matches a folder and every path below it.
export function globMatch(pattern: string, path: string): boolean {
  const folder = pattern.endsWith("/");
  const core = folder ? pattern.slice(0, -1) : pattern;
  const body = core.startsWith("/") ? core.slice(1) : core;
  const glob = new Bun.Glob(folder ? `${body}/**` : body);
  if (core.includes("/")) return glob.match(path);
  const parts = path.split("/");
  for (let k = 0; k < parts.length; k++) if (glob.match(parts.slice(k).join("/"))) return true;
  return false;
}
