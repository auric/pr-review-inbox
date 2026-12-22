// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The AI mark of a post. The server adds it, and the confirm of a task shows the text with it.
export const AI_MARK = "🤖 ";
// A body that already starts with the robot emoji gets no second mark.
export const marked = (body: string) => (body.startsWith(AI_MARK.trimEnd()) ? body : AI_MARK + body);
