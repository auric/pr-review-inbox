# UI polish, December 2026

Status: approved by the user on 2026-12-22. The build starts when the UX audit fixes (ux-audit-2026-12-22.md, findings 1 to 7, 9, 12, 13, 19) are on main, because both change the same files.

The design with the state table, the texts, and the work packages is in ui-polish-design.md.

Main problem: too many things have the same visual weight, so the important one does not stand out.

Wave 1:

1. The findings come right under the summary of a finished review. The refuted items, risks, read files, and missing tools go into one closed line, "How this review ran". One place shows the counts.
2. Major gets its own color, and Nit gets quieter. A finding row shows a badge only when it is not checked.
3. The PR header has one primary button that follows the state: Review, then "Check N drafts", then Post. Ask and Explain become icons when space is short, so the title fits.
4. The list hides the task key in the title when the line above shows it.

Wave 2:

5. The Task view starts with the status and the main button. Profile, workflow, commands, and the note go into a fold. The commit shows as a short hash with a link to the diff.
6. The bottom bar shows no Apply while the Judge comments panel is open. "Proof not found" stands out from "Quote found".

Wave 3:

7. Settings uses the middle pane as its menu. It stays one page.

Not planned: a focus mode with one finding per page. Decide after items 1 and 2 are in use.
