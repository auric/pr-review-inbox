// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// ux-audit-2026-12-22.md finding 20: the setup that is missing shows before the user fills in the Build form. Static markup.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MetaDto } from "../../src/shared/dto";
import { RunnerNote } from "../../src/web/review/RunnerNote";

// src/web/api.ts reads the session token from the page when it loads, so the module loads under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { TrackerNote } = await import("../../src/web/tasks/TaskList");
if (stub) delete g.document;

const meta = (o: object) => ({ runner: {}, context: [], ...o }) as unknown as MetaDto;
const tracker = (configured: boolean) => meta({ context: [{ id: "tracker", name: "Tracker", configured }] });
const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const note = (m: MetaDto | undefined) => renderToStaticMarkup(<TrackerNote meta={m} onSettings={() => {}} />);

test("a tracker without a setup shows a note with a button to its setting; a ready one and an unknown one show none", () => {
  expect(text(note(tracker(false)))).toBe(
    "Tracker is not set up The app reads the task from Tracker, so nothing can start yet. Set up Tracker",
  );
  expect(note(tracker(false))).toContain('type="button"');
  expect([note(tracker(true)), note(meta({})), note(undefined)]).toEqual(["", "", ""]);
});

test("the login note names the command once", () => {
  const message = "authMethod is console. Run runner auth login to sign in.";
  const m = meta({ runner: { name: "Runner Code", login: "runner auth login", check: { ok: false, kind: "auth", message } } });
  expect(text(renderToStaticMarkup(<RunnerNote meta={m} what="Task steps" />))).toBe(`Task steps need the subscription login ${message}`);
});
