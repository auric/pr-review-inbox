// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Settings, project instructions: the file list of the preview and the hint for an unticked clone file. Static markup.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { InstructionPreviewDto, InstructionRepoDto } from "../../src/shared/dto";

// src/web/api.ts reads the session token from the page when it loads. The component file imports it, so it loads under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { CloneHints, Preview, TitleFormat } = await import("../../src/web/settings/ProjectInstructions");
if (stub) delete g.document;

console.log(
  `project-instructions.test.tsx imported from ${Bun.resolveSync("../../src/web/settings/ProjectInstructions", import.meta.dir)}`,
);

const preview = (o: Partial<InstructionPreviewDto> = {}): InstructionPreviewDto => ({
  readAt: 0,
  found: [],
  onTarget: [],
  target: "read",
  files: [],
  bytes: 0,
  text: "",
  notLoaded: [],
  ...o,
});
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/ /g, " ");

describe("preview file list", () => {
  test("lists each file with its source, path, size, and importer", () => {
    const p = preview({
      files: [
        { source: "global", path: "CLAUDE.md", bytes: 10 },
        { source: "target", path: "AGENTS.md", bytes: 20 },
        { source: "target", path: "docs/a.md", bytes: 30, importedBy: "AGENTS.md" },
        { source: "target", path: "src/CLAUDE.md", bytes: 40, scope: "src" },
        { source: "clone", path: "CLAUDE.local.md", bytes: 50 },
        { source: "settings", path: "", bytes: 60 },
      ],
      bytes: 210,
      text: "# Project instructions",
    });
    const html = renderToStaticMarkup(<Preview p={p} error={null} />);
    const rows = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => text(m[1] ?? ""));
    expect(rows).toEqual([
      "GlobalCLAUDE.md10 B",
      "Target branchAGENTS.md20 B",
      "Target branchdocs/a.md30 Bimported by AGENTS.md",
      "Changed folder srcsrc/CLAUDE.md40 B",
      "CloneCLAUDE.local.md50 B",
      "Your text60 B",
    ]);
    expect(html).toContain("Show the text");
    expect(renderToStaticMarkup(<Preview p={preview()} error={null} />)).not.toContain("data-instructions-files");
  });
});

describe("clone hint", () => {
  const hints = (p: InstructionPreviewDto, local: string[] = []) =>
    [...renderToStaticMarkup(<CloneHints p={p} local={local} />).matchAll(/<p[^>]*>(.*?)<\/p>/g)].map((m) => text(m[1] ?? ""));

  test("names an unticked clone CLAUDE.md or AGENTS.md that the target branch does not have", () => {
    const p = preview({ found: ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"] });
    expect(hints(p)).toEqual([
      "CLAUDE.md is in your clone but not on the target branch. Tick it to load it in runs.",
      "AGENTS.md is in your clone but not on the target branch. Tick it to load it in runs.",
    ]);
    expect(hints(p, ["CLAUDE.md"])).toEqual(["AGENTS.md is in your clone but not on the target branch. Tick it to load it in runs."]);
  });

  test("shows nothing when the target branch has the file or the target was not read", () => {
    const found = ["CLAUDE.md", "AGENTS.md"];
    // The target has both files, and its AGENTS.md does not load because CLAUDE.md exists.
    const files = [{ source: "target" as const, path: "CLAUDE.md", bytes: 1 }];
    expect(hints(preview({ found, files, onTarget: found }))).toEqual([]);
    expect(hints(preview({ found, onTarget: ["AGENTS.md"] }))).toEqual([
      "CLAUDE.md is in your clone but not on the target branch. Tick it to load it in runs.",
    ]);
    expect(hints(preview({ found, target: "off" }))).toEqual([]);
    expect(hints(preview({ found, target: "no-cache" }))).toEqual([]);
  });
});

describe("PR title format", () => {
  const field = (titleFormat: string) => {
    const r: InstructionRepoDto = {
      project: "PROJ",
      repo: "app",
      pr: 1,
      clone: null,
      settings: { target: true, local: [], extra: "" },
      read: [],
      titleFormat,
      titleDetected: "{key}: {title}",
    };
    return text(
      renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <TitleFormat r={r} id="t" />
        </QueryClientProvider>,
      ),
    );
  };

  test("a set format shows its preview, an empty one the detected form, and an invalid one its error", () => {
    expect(field("[{key}] [{part}] {title}")).toContain(
      "Example: [ABC-42] Add the export button, part 2: [ABC-42] [part 2 of 3] Add the export button",
    );
    expect(field("")).toContain("Example: ABC-42: Add the export button, part 2: ABC-42 (part 2 of 3): Add the export button");
    expect(field("{title}")).toContain("Add {key}.");
    expect(field("{title}")).not.toContain("Example:");
  });
});
