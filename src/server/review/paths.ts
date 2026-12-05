// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { isAbsolute, relative, resolve, sep } from "node:path";

// Lexical check only: it does not follow links. On Windows, path.relative compares drive letters and names case-insensitively.
// withRoot: true counts the root itself as inside.
export function inside(root: string, p: string, opts: { withRoot: boolean }): boolean {
  const r = relative(root, p);
  if (r === "") return opts.withRoot;
  return r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r);
}

// A path in root as a relative path with "/", or "." for root itself. A relative p starts at root. null: a path outside root. The stream
// stores Write and Edit targets in this form (StepDetail written); older rows can hold "./repo/x" or an absolute path. Win32 file
// namespaces: \\?\ turns off the path parsing and \\?\UNC\ starts a UNC path, so the path names the same file without them.
export function rootPath(root: string, p: string): string | null {
  const abs = resolve(
    root,
    p.replace(/^[\\/]{2}\?[\\/](UNC[\\/])?/i, (_, unc) => (unc ? "\\\\" : "")),
  );
  return inside(root, abs, { withRoot: true }) ? relative(root, abs).replaceAll("\\", "/") || "." : null;
}
