# Settings redesign: groups, titles, and the profile editor

Status: design of 2026-12-10, approved by the user on 2026-12-10 (answers in section 9). SR-1 to SR-6 are built (notes in section 5).

## 0. Files

All paths are under ``. The text below uses the base name and a line number.

| Area | Absolute path |
|---|---|
| Settings shell and nav | `src/web/settings/Settings.tsx` |
| Section slugs | `src/web/lib/route.ts` |
| Deep links into Settings | `src/web/App.tsx` |
| Profile editor | `src/web/settings/ReviewProfiles.tsx`, `src/web/settings/profiles.ts` |
| Brief | `src/web/review/Brief.tsx`, `src/web/review/model.ts` |
| Other sections | `ProjectInstructions.tsx`, `TaskCommands.tsx`, `Clones.tsx`, `BranchPrefixes.tsx`, `RunLimits.tsx`, `JiraSettings.tsx`, `CiSettings.tsx`, `TaskRules.tsx` in `src/web/settings/` |
| DTOs and verdicts | `src/shared/dto.ts`, `src/shared/verdicts.ts`, `src/shared/verdicts.json`, `src/server/meta.ts` |
| Messages that name a section | `src/server/tasks/loop.ts`, `src/server/review/consult.ts`, `src/web/tasks/model.ts`, `src/web/tasks/allow.ts`, `src/server/tasks/capabilities.ts` |
| Task view | `src/web/tasks/TaskView.tsx` |
| Earlier review | `docs/plans/ux-review-2026-11-27.md` (S6, S7, N7; status at lines 313 and 314) |

## 1. Inventory

### 1.1 Sections today, in page order

| # | Title (slug) | Group | Fields | Changed | Problem |
|---|---|---|---|---|---|
| 1 | Connection (`connection`) | Connections | {forge} URL, Access token, CA file, "Signed in as", Save, Cancel | First setup, token renewal | The title equals the group name. It is first on the page, but the user changes it least. |
| 2 | {tracker} (`tracker`) | Connections | URL, account email (Cloud only), token, CA file, Save, Disconnect, switch "Ask before {runner} reads a {tracker} attachment" | First setup | The policy switch is a hidden feature below a connection form. |
| 3 | CI server (`ci`) | Connections | URL, User name, API token, CA file, Save, Test, Disconnect | First setup | Its own text says that no feature uses it yet (`CiSettings.tsx:62`). |
| 4 | Task IDs (`task-ids`) | Connections | Rule list (source Branch, Title, or Description; pattern; keys), Task link, Preview | First setup, rarely | It follows CI server, but it belongs next to {tracker}. The pattern and keys labels are unverified. |
| 5 | Review profiles (`profiles`) | Review | See 1.2 | Rarely; checks and volume per review | See 1.2. |
| 6 | Checks (`checks`) | Review | "Check for new activity" interval | Rarely | Wrong group (ux-review status, line 314). "Check" has four other meanings in Settings. |
| 7 | Posts (`posts`) | Review | Switch for the robot mark on {runner}-drafted comments, switch "Add the severity to posted findings" | Once | Unclear title. |
| 8 | Project instructions (`instructions`) | Review | Switch "Use your global {file}". Per repository: target-branch switch, "Local files from your clone", "Extra text", preview. In flight: "Repositories {runner} may read". | Per repository | The title hides the linked repositories. "Project" also means the forge project key. "Set a clone path to use local files." has no link (`ProjectInstructions.tsx:229`). |
| 9 | Review quality (`quality`) | Review | Two read-only tables | Never | A report, not a setting. Internal words (N7). |
| 10 | Tasks (`tasks`) | Tasks | Branch prefixes, plan check switch, five task run limits, switch "Resume by itself after a usage limit" | First task, rarely | The title equals the group name. Two switches are hidden features. Three limits are jargon. |
| 11 | Commands (`commands`) | Tasks | Per task repository: "Commands that the app runs", "Shared task folder", "Test files", "Commands {runner} may run" (Mode, approved checks switch, patterns, "Longest command"). In flight: plan folder, approvals needed, excluded files, line budget, open-PR limit. | Per repository, after a failed check | The title hides the shell mode, the test files, and the five new fields. A closed row shows only the name (`TaskCommands.tsx:87-91`). Task messages name the section, but the task view has no link. |
| 12 | Clones (`clones`) | Tasks | Per repository: folder, Open, Change, Remove. Switch "Let PR Review Inbox find and consult your {runner} sessions". | Per repository; switch once | Wrong group: Fix it and Ask your session are PR features. The title hides the session opt-in. The user cannot add a folder here (`Clones.tsx:86`). |
| 13 | Notifications (`notifications`) | App | Checkbox "Show a desktop notification for new activity" | Once | A native checkbox; the other sections use Switch. One control in one section. |
| 14 | Appearance (`appearance`) | App | Theme | Once | Duplicate of the sidebar theme button (`Settings.tsx:584`). |
| 15 | Run limits (`limits`) | App | "Review run time", "Runs at once" | Rarely | "Review run time" also limits Explain, Ask, Fix, interview, and plan runs (`RunLimits.tsx:25`). |
| – | About (footer) | – | Version, license, notices, source link | Never | None. |

Page problems:
- Eleven sections repeat a save sentence, in three save models.
- Messages name sections in two notations: "Settings, X" and "Settings > X".

### 1.2 Fields of one profile today, in order

| Place | Control | Changed | Problem |
|---|---|---|---|
| Row | Name, Note, Move up, Move down, Duplicate, Remove | Rarely | Every profile is open at once (S6, not done). |
| Row | Prompt, "Improve prompt…" | Rarely | None. |
| Row | "Explain only" | Once | A profile kind shown as a checkbox. An Explain profile shows greyed review controls. |
| Row | "Documentation" | Rarely | Nearly the same word as the check "Docs and comments". |
| Row | "Language checks" | Per review | The brief says "Language checklists (…)" and puts it under "More checks" (`model.ts:653-655`). |
| Row | "Include the {tracker} parent and sub-tasks" | Rarely | A context source mixed with the kind. |
| Row | Checks (9), Show (3) | Per review | The brief shows 6 checks and a fold. The editor shows 9 in one grid. |
| Advanced | Turn cap | Rarely | Jargon, with no help text. |
| Advanced | Stacked PRs, Submodule changes, Thorough review, Git history | Per repository type | Context switches and a cost switch in one row. Each has a verdict entry, but the UI shows none. |
| Advanced, Run setup | Model, Effort, Advisor | Rarely | The brief shows model and effort (`Brief.tsx:879`). The editor hides them. |
| Advanced, Run setup | Reviewer agents, Agent model, Agent effort | Rarely | None. |
| Advanced, Run setup | Check step, Check model, Check effort, Refuted findings | Rarely | The editor says "unsure". The PR view says "Low confidence" (`model.ts:666`). |
| Advanced, Run setup | Skills, MCP servers (each with a "Choose…" dialog) | Per profile | Too deep: profile, Advanced, Run setup, dialog. The MCP label hides the connectors. |
| Advanced, Run setup | "Copy to all profiles" | Rarely | It copies a fixed mix that includes two Experimental switches (`profiles.ts:422-433, 471-472`). |
| Row | "Your edits to the shipped … profile", View, reset marks | After an update | It sits below Advanced, so a newer shipped version is easy to miss. |
| Experimental | 10 switches, each with help and a verdict sentence | Rarely | Ten long texts, with no cost at a glance. |
| List foot | Add profile, "Reset to shipped profiles" | Rarely | None. |

## 2. New information architecture

### 2.1 Groups, order, and titles

| Group | Title and nav link | Slug | Was | Holds |
|---|---|---|---|---|
| Review | Review profiles | `profiles` | same | Section 3. |
| Review | Posted comments | `posts` | Posts | Both switches. |
| Review | Review quality | `quality` | same, fifth in Review | The tables. Last in the group, because it is a report. |
| Repositories | Instructions and linked repositories | `instructions` | Project instructions | Global file switch. Per repository: instruction sources, "Repositories {runner} may read", preview. |
| Repositories | Repository commands and rules | `commands` | Commands, in Tasks | Per repository: commands, test files, commands {runner} may run, and the five in-flight fields. |
| Repositories | Clone folders and sessions | `clones` | Clones, in Tasks | Clone folders, session switch. |
| Tasks | Task defaults | `tasks` | Tasks | Branch prefixes, plan check, task run limits, resume switch. |
| Connections | {forge} | `connection` | Connection | The form. |
| Connections | {tracker} | `tracker` | same | The form and the attachment switch. |
| Connections | Task IDs | `task-ids` | same, after CI server | Rules, link, preview. |
| Connections | CI server | `ci` | same, third | The form. Last, because no feature uses it yet. |
| App | Inbox updates | `notifications` (alias `checks`) | Checks and Notifications | "Check for new activity" and the notification switch. |
| App | Run limits | `limits` | same | The two shared limits. |
| App | Appearance | `appearance` | same | Theme. |

- The page shows the sections in nav order.
- A locked app (no connection, or a token in memory that is gone) still shows only the {forge} form (`App.tsx:256`, `Settings.tsx:182-184`).

### 2.2 Moves and text changes

- Move "Check for new activity" into "Inbox updates". Change the notification checkbox to a Switch.
- Move "Clones" from the Tasks group to the Repositories group.
- Put Task IDs before CI server.
- Show the save rule once under the page title, and remove it from the sections. The per-section save state stays.
  - Text: "Changes save by themselves. The connection forms have a Save button, because Save tests the connection first."
- Add one line to the Review profiles intro: "Explain, Fix, reply drafts, and task steps also run with a profile."
- New intro lines, each 20 words or fewer:
  - Instructions and linked repositories: "Per repository: the instruction files that each run reads, and the other repositories that {runner} may read."
  - Clone folders and sessions: "Your local clone of each repository, for Fix it and for local instruction files."
  - Task defaults: "These values apply to every task: branch prefixes, the plan check, and the task run limits."
  - Repository commands and rules: "Per repository: the commands of a task, the commands that {runner} may run, and the plan and pull request rules."
- Give each closed row of "Repository commands and rules" a summary, such as "3 commands, Allowlist, 2 patterns".
- Inside one repository row, use three legends:
  - "Commands that the app runs".
  - "Commands {runner} may run".
  - "Plan and pull request rules", for the five in-flight fields.
- Rename "Review run time" to "Run time limit". Keep its help text.

### 2.3 Behind "Advanced"

- Profile: Advisor, Agent model, Agent effort, Check step with its model, effort, and refuted choice, Turn cap.
- Task defaults: Plan turns, Session context cap, and Session run turns go into a closed fold "Advanced limits". Interview rounds and Test-fix tries stay open.
- Repository commands and rules: "Shared task folder" and "Test files" can go into a closed fold per repository. Decide this after the in-flight fields land.
- The CA file fields stay open. A user with a private CA needs them at the first connection.

### 2.4 What moves out of Settings

- No section leaves Settings. The need is entry points from the place of work.
- Task view: add a link "Repository settings" that opens Settings at the row of the task repository. Today the task view has no link into Settings.
- Instruction row: replace the dead-end sentence with a button "Set a clone folder…". It reuses the clone dialog with the newest PR of the repository. The route rule is unverified.
- Review brief: "Edit <profile>" already opens the profile (`Brief.tsx:837`).
- First start: the locked state already shows only the {forge} form. No new flow.
- Review quality stays, because its URL, an e2e spec, and a README image depend on it.

### 2.5 URLs and landing

- All 15 slugs stay in `SETTINGS_SECTIONS` (`route.ts:12-28`). `tests/ui/route.test.ts:112-120` pins each one. No redirect is needed.
- `/settings/checks` lands on the heading `checks-title`, which becomes a sub-heading inside "Inbox updates". The nav shows one link, `notifications`.
- All heading IDs stay (`Settings.tsx:52-68`). `scripts/screenshots.ts:373,378` selects `h-commands` and `h-tasks`.
- `/settings/profiles/<id>` opens that profile. It is then the only open one.
- Three landings must keep working:
  - The token banner opens the top today (`App.tsx:772,811`). It must open `connection`, because {forge} is no longer first.
  - The tracker link focuses `tracker-url` by ID (`App.tsx:923`, `Settings.tsx:230-231`). It needs no change while the form stays open.
  - The task chip opens `task-ids` (`App.tsx:924`). It needs no change.

### 2.6 Messages that name a section

| String today | Where | New string |
|---|---|---|
| "Change the commands in Settings, Commands." | `loop.ts:246`, `model.ts:346` (tasks) | "…in Settings, Repository commands and rules." |
| "Change it in Settings, Commands, …" and "Raise the limit in Settings, Commands, …" | `loop.ts:1980-1981` | Same change. |
| "Turn it on in Settings, Clones." | `consult.ts:511` | "…in Settings, Clone folders and sessions." |
| "Settings > Tasks lists it." and "Pick a mode in Settings > Tasks." | `allow.ts:81`, `capabilities.ts:88` | WP-FC3 (2026-12-18) moved the section to Repositories: "…Settings, Repository commands and rules lists it." and "Pick a mode in Settings, Repository commands and rules." |
| "…in Settings > Review profiles." | `dto.ts:137` | No change. |
| "Opens Settings, Task IDs." | `Header.tsx:170-175` | No change. |

Pinned tests for the changed strings: `tests/tasks/check-env.test.ts:45,76`, `tests/e2e/task-setup.e2e.ts:277`, and `tests/review/sessions.test.ts:443`. `tests/tasks/repair.test.ts` has two matches that I did not read.

## 3. Review profile editor

### 3.1 List

- One profile is open at a time: the profile of the URL, else the first one.
- A closed profile does not mount its editor. Its header stays, with the Move, Duplicate, and Remove buttons and their IDs.
- The header uses a button with `aria-expanded`, not `summary`, because it also holds other buttons.
- A closed row shows the name, the note, a Kind badge, a shipped badge, and one summary line.
- A closed row with an unsaved problem shows "A marked field is not saved" in the destructive color. The Advanced fold does this today (`ReviewProfiles.tsx:937-940`).
- A not-found skill or MCP server also shows in the closed row (`profiles.ts:658`).
- Add and Duplicate open the new profile, so `focusAfter` (`profiles.ts:558`) finds its control.

```
Review profiles                                              Saved 14:02
Each profile tells {runner} what to check and how to run. ...

v Review      [Review]  Shipped, 2 edits, 1 update      [up][down][copy][x]
  Bugs, security, and effects outside the change
  +-------------------------------------------------------------------+
  | (open editor, see 3.2)                                            |
  +-------------------------------------------------------------------+
> Explain     [Explain] Shipped                         [up][down][copy][x]
  A readable walkthrough of the change. Default model, Medium.
> Deep check  [Review]  Yours                           [up][down][copy][x]
  Opus, High. Thorough review. 3 skills, 1 MCP server. 2 experimental.
[+ Add profile]                            [Reset to shipped profiles]
```

### 3.2 One open profile

```
Shipped profile. You changed: Prompt, Checks. The shipped Prompt has a newer version. [See the changes]

Name [Review        ]  Note [Bugs, security, and effects outside the change ]
Kind [ Review | Explain ]   Review gives findings. Explain gives a walkthrough and no findings.

WHAT TO CHECK
Prompt                                                          (reset)
[ textarea                                                           ]
[Improve prompt...]  Proposes a clearer prompt. You see the changes before you apply them.
Checks                                                          (reset)
[x] Security  [x] Threads and races  [ ] Performance
[ ] Tests     [x] Compatibility      [ ] Simplify (what to delete)
> More checks (4 on)
Show  [ Only what matters | Balanced | Show everything ]

WHAT THE REVIEW READS
[x] Public documentation
[ ] {tracker} parent and sub-tasks
[ ] Stacked pull requests      Not measured
[ ] Submodule changes          Not measured
[ ] Git history                Not measured
Skills                         [chip] [chip, Always]            [Choose...]
MCP servers and connectors     [chip (3 tools)]                 [Choose...]

HOW THE REVIEW RUNS
Model [Default (opus) v]   Effort [Medium v]
Reviewer agents  (o) Auto  ( ) Always  ( ) Off
Uses more of your {runner} usage
[ ] Thorough review            Not measured. About twice the usage.
> Advanced: Advisor on, Check step on, Turn cap 100
> Experimental (2 on)

[Copy tools and switches to other profiles...]
```

- The order follows use: identity, then what to check, then what the run reads, then cost, then tuning.
- Model, Effort, Reviewer agents, Skills, and MCP servers leave the Advanced fold, because the brief already names them in its "Run setup" line (`model.ts:597-606`).
- "More checks" holds Docs and comments, Project rules, Matches the task, and the language checklists. This is the brief's grouping (`model.ts:653-655`), with the brief's label `LANGUAGE_LABEL`.
- Each group is a `FieldSet` with a `FieldLegend`. The folds stay native `details`. The project has no tabs or accordion component.

### 3.3 Labels and help

| Today | New | Help (20 words or fewer) |
|---|---|---|
| Explain only (checkbox) | Kind: Review or Explain (ToggleGroup) | "Review gives findings. Explain gives a walkthrough and no findings." |
| Documentation | Public documentation | Unchanged. |
| Language checks | The brief's label | Unchanged. |
| MCP servers | MCP servers and {connector words of meta} | Unchanged. |
| Show unsure findings | Show low-confidence findings | Unchanged, with the PR view's word. |
| Turn cap | Turn cap | Take the sentence from `docs/plans/review-v2/turn-cap.md` (not read). |
| Run setup | How the review runs | "Applies to every run of this profile. Default leaves the choice to {runner}." |
| Copy to all profiles | Copy tools and switches to other profiles… | "Copies the skills, the MCP servers, and the marked switches of this profile." |

### 3.4 Kind

- The Kind control writes the stored flag `explain` (`dto.ts:291`). No config changes.
- For kind Explain, hide these controls: Checks and Show, Reviewer agents, and Check step. Do not grey them. The code already turns these three off (`ReviewProfiles.tsx:991, 1082-1083`).
- Hidden controls keep their stored values, so a change back to Review restores them.
- For every other control, keep it visible until the code shows that Explain runs ignore it.

### 3.5 Shipped profiles and edits

- Only two profiles ship: Review and Explain (`catalog.ts:118-160`). A comparison view and presets do not help. Duplicate covers "start from a profile".
- Badge in the row: "Shipped", "Shipped, N edits", or "Yours". Add "1 update" when a shipped value changed after the user's edit (`dto.ts:407`, `newer`).
- One status line at the top of the open profile replaces the edit list below Advanced:
  - "Shipped profile. It gets each shipped update."
  - "Shipped profile. You changed: Prompt, Checks. The shipped Prompt has a newer version."
  - "Your own profile. It gets no shipped updates."
- "See the changes" opens today's dialog, with "Keep my version" and "Reset to shipped". The reset mark next to each edited control stays.

### 3.6 Switch tiers

- One data table holds every switch. Extend the `FOLD` table (`profiles.ts:314`) and join the four switches of `OPT_INS` (`profiles.ts:649`).
- Each row gets two new columns: `tier` and `copy`. The renderer draws one group per tier. The other agent's result is then a data change only.
- Tier values and group titles:
  - `context`: no group title. The switches sit in "What the review reads".
  - `more-usage`: "Uses more of your {runner} usage".
  - `experimental`: the closed fold "Experimental (N on)".
  - `hidden`: no control. A save keeps the stored value, as today.
- A tier is a hand-set value. It never comes from the verdict state, and a tier title never claims a gain.
  - No variant has the state "pass" today. `verdicts.json` has 2 fail-cost, 8 inconclusive, and 6 not-measured.
  - `profiles.ts:313` forbids a measured claim in a description.
- Each switch shows a short chip from the verdict: the state words of `STATE_TEXT` and the usage factor, such as "Gain not proven yet. Usage 1.25 times."
- The full verdict sentence moves into a `Hint` and into `aria-describedby`. Ten long help texts become ten short rows.
- The four context and cost switches get the chip too.
- Place by meaning, not by tier:
  - "Show low-confidence findings" sits next to "Refuted findings" in the Check step block.
  - The future "Recheck low-confidence findings" switch also belongs in that block.

### 3.7 Copy

- Copy keeps its data: skills, Always marks, MCP servers and tools, and the refuted choice.
- It also copies each switch whose row has `copy: true`. Today these are `show-unsure` and `blind-spots`.
- The button help and the dialog text build their list from the table, so they stay true after a tier change.

### 3.8 The list in the review brief

- Use the same check grouping and labels as the editor.
- Add the switches that are on to the "Run setup" line, such as "Thorough review. 2 experimental switches."
  - This needs one new field on `ProfileDto` (`dto.ts:635-648`, built in `meta.ts:33`). It is no config change.
- The brief lists every profile today, also the Explain ones (`Brief.tsx:851`). A change to that list is question 3.

## 4. Rules that the design keeps

- Three panes stay. In a wide layout, Settings shows its menu in the list pane (ui-polish-design.md section 7).
- Tokens: only the prototype tokens through the theme classes. No new color.
- Keyboard: Esc closes Settings. Inside a confirm block or a dialog, Esc closes only that (`JiraSettings.tsx:225-233`). There is no new shortcut.
- A nav link focuses its heading. A fold opens with Enter or Space.
- Focus order in a profile: the open button, the row buttons, the status line, then the fields from top to bottom.
- Each control keeps a visible label. The hidden suffix "of profile N" stays, so accessible names stay unique.
- Motion: no new motion. The smooth scroll already respects `prefers-reduced-motion` (`Settings.tsx:38-44`).
- No forge, runner, or tracker product name in `src/web` (`tests/ui/names.test.ts:11`). Labels use the meta words.
- Stored config stays compatible. No package needs a migration.
- Every help text is ASD-STE100, with 20 words or fewer per sentence.
- Use installed components only: Field, FieldSet, Switch, ToggleGroup, Badge, Dialog, and native `details`.

## 5. Work packages

One implementer runs at a time, in this order. The packages share files (`Settings.tsx`, `ReviewProfiles.tsx`, README), so they are not file-disjoint. Each package updates README and its images.

| WP | Tier | Starts after | Files | Behavior change | Tests that prove it | Main risk |
|---|---|---|---|---|---|---|
| SR-1 Groups, titles, order, messages | implementer | Linked repositories, the five task fields, the server URL warning | `Settings.tsx`, `App.tsx`, the h2 and intro of `ProjectInstructions.tsx`, `TaskCommands.tsx`, `Clones.tsx`, `BranchPrefixes.tsx`; `loop.ts`, `consult.ts`, `model.ts` (tasks) | Sections 2.1, 2.2, 2.5, 2.6 | `tests/ui/route.test.ts` stays green without edits. Update `m1.e2e.ts` (nav list), `back.e2e.ts:133` (Checks link), `task-setup.e2e.ts:226,277`, and the pinned strings of 2.6. | A missed pinned string. The banner lands at the wrong section. |
| SR-2 Row summaries and entry points | implementer | SR-1 | `TaskCommands.tsx`, `ProjectInstructions.tsx`, `TaskView.tsx`, `App.tsx`, `Settings.tsx` | Row summary, "Set a clone folder…", "Repository settings" link. The link reuses the `target` pattern of the profiles (`Settings.tsx:226`). | New cases in `task-setup.e2e.ts` and `instructions.e2e.ts`. | The clone route rule is unverified. |
| SR-3 Profile list, Kind, shipped status | implementer-xhigh | The "Check again" package, the Experimental re-evaluation | `ReviewProfiles.tsx`, `profiles.ts` | Sections 3.1, 3.4, 3.5 | `tests/ui/profiles.test.ts`. e2e cost is low: only `m4.e2e.ts` (2) and `shipped-edits.e2e.ts` (1) touch a second profile. | Autosave and focus logic assume mounted rows. |
| SR-4 Field groups, labels, tiers, copy | implementer-xhigh | SR-3 | `ReviewProfiles.tsx`, `profiles.ts`, `verdicts.ts` | Sections 3.2, 3.3, 3.6, 3.7 | `tests/ui/profiles.test.ts`, `tests/ui/verdicts.test.ts`, `m4.e2e.ts` (the Experimental test near line 874), `thorough.e2e.ts`, `stack.e2e.ts`. | Selectors of moved controls. Keep every `profile-N-part` ID. |
| SR-5 Brief list | implementer | SR-4, the parallel questions package, the answer to question 3 | `Brief.tsx`, `model.ts` (review), `dto.ts`, `meta.ts` | Section 3.8 | `tests/web/review-v2.test.ts`, `m4.e2e.ts` near line 940. | Other in-flight work edits `dto.ts` and `model.ts`. |
| SR-6 Task defaults and limits | implementer | SR-1 | `RunLimits.tsx`, `BranchPrefixes.tsx` | "Advanced limits" fold, "Run time limit" label | `task-small.e2e.ts`, `task-plan-check.e2e.ts:244`. | README line 258 names the old label. |

SR-1 notes (built 2026-12-10):
- The sub-heading `checks-title` is "Check for new activity", the label of the interval field. `/settings/checks` focuses it, and the nav marks Inbox updates.
- A token in memory that is gone shows every section, not only the {forge} form (section 2.1 was wrong). Settings then lands on `connection`.
- `LIMIT_HINTS.session` names "Settings, Task defaults". A stored message with the old text keeps its text, but it has no link.
- The e2e scenario `revoked` makes the fake answer HTTP 401, for the banner test.

SR-2 and SR-6 notes (built 2026-12-11):
- The clone routes take any stored PR of the repository (`fix-routes.ts` PUT `/prs/:id/clone` checks only that the PR exists). So "Set a clone folder…" opens the clone dialog of the newest PR `pr` of the row. A row with no stored PR (`pr` null) keeps a sentence instead.
- "Repository settings" opens `/settings/commands` and the row of the task repository. The row is no URL part: a reload or Back lands on the section heading.
- The order in a row stays: the group "Plan and pull request rules", the group "Commands that the app runs", the field "Test files", and the group "Commands {runner} may run". The fold of 2.3 for Shared task folder and Test files is not built.
- `LIMIT_HINTS.time` names "the Run time limit", and `LIMIT_HINTS.session` names the fold: "Settings, Task defaults, Advanced limits". A stored message with an old text keeps its text, but it has no link.

SR-5 notes (built 2026-12-11, before SR-4):
- `briefProfiles` (`model.ts`, review) gives the radios: the review profiles, plus a chosen Explain profile. One review profile still shows no picker.
- The brief already had the check grouping and labels that section 3.2 gives the editor (`SHOWN_CHECKS`, `MORE_CHECKS`, `LANGUAGE_LABEL`). SR-5 changed no check label.
- The new field `ProfileDto.variants` holds the stored variant list. "Run setup" names Stacked PRs, Submodule changes, Thorough review, and Git history, and counts the switches of `EXPERIMENTAL` (`profiles.ts`). A hidden variant does not show. An Explain profile shows no switch, because an explain run ignores the variants.
- `SETUP_SWITCHES` in `model.ts` copies the four labels of `OPT_INS`. After SR-4, read the names and the tiers from the editor switch table instead.

SR-3 notes (built 2026-12-11):
- The open profile is local state, by draft key. The URL opens its profile. A click on the open header closes it, so all profiles can be closed.
- A removed open profile leaves every profile closed. "Reset to shipped profiles" opens the first profile.
- The open header shows no note line, because the Note field is right below it.
- The closed line starts with "Runs with <model>, <effort>.", in the words of the brief run setup. Then it names the opt-in context, the tool counts, and "Experimental: N on".
- The status line says "A newer shipped version exists for Prompt." The design text "The shipped Prompt has a newer version." reads wrong with plural labels, such as "MCP servers". Each newer field has its own "See the changes" button. With two or more, each button names its field.
- The badges sit before the row buttons, so they align in one column. The design puts them after the name.
- The header button has the hidden suffix "(profile N)", so each accessible name stays unique.
- Under Kind Explain, an edited hidden field shows no reset. The status line still names it.
- An invalid Agent model or Check model stays an error when Kind Explain hides its field. The error line under the editor names it. Kind Review shows the field again.
- The server text "No profile has Explain only on…" still names the old check box. It is outside SR-3.

SR-4 notes (built 2026-12-11):
- `SWITCHES` (`profiles.ts`) is the one switch table: variant, label, help, tier, copy. `EXPERIMENTAL`, `SHOW_UNSURE`, `COPIED`, and `OPT_INS` come from it. `SETUP_SWITCHES` of the brief is gone; the brief reads `OPT_INS`.
- Tiers add a fifth value, `check`: "Show low-confidence findings" sits in the Check step block (section 3.6, "place by meaning"). The Experimental count does not include it. Hidden variants have no row.
- "Git history" stays a hand-written switch with no chip, outside the table, because the line history package removes it. `OPT_INS` adds it in one line.
- The Advanced summary names Advisor, Check step, and Turn cap. A missing skill or MCP server shows in its chip and in the closed row, not in the fold summary.
- `turn-cap.md` has no help sentence for the profile field, so Turn cap has no help.
- "How the review runs" keeps the sentence "Runs ignore your {runner} settings file."
- No new meta field: SR-5 added `ProfileDto.variants`, and `meta.runner.connectors.name` gives the connector words.

Screenshot impact:
- SR-1: `settings-profiles`, `settings-quality`, `settings-tasks`, `settings-commands`. All four show the nav or a title.
- SR-2: `settings-commands`.
- SR-3 and SR-4: `settings-profiles`.
- SR-5: `brief`.
- SR-6: `settings-tasks`.

### Questions

1. Should one repository row hold all per-repository settings (instructions, linked repositories, clone folder, task commands)?
   - Recommended: not now. Ship the titles, the group, and the row summaries first.
   - The merge rewrites three files that in-flight packages change. The instruction list already carries the clone and the linked repositories (`dto.ts:1429-1436`), so a later merge stays UI work.
2. Should Review be the first group and Connections the fourth?
   - Recommended: yes. The user changes the connection least. The only cost is the banner landing of 2.5.
3. Should the review brief list only Review profiles, plus the chosen one?
   - Recommended: yes. The spec says that Explain has its own page (`Brief.tsx:732-734`). It is a behavior change in the PR view.
4. Should Settings show one group per page?
   - Recommended: no. About 14 e2e specs open Settings with the sidebar button and then act on a far section. Decide again after SR-4, when the page is shorter.

## 6. Invariants and evidence

- The slugs are a closed list, and each one round-trips: `route.ts:12-28, 82-85`; `tests/ui/route.test.ts:112-120`.
- Heading IDs are selectors: `Settings.tsx:52-68`; `scripts/screenshots.ts:373,378`.
- Settings focuses by element ID or by section heading: `Settings.tsx:228-241`.
- The instruction list has one row per repository of a stored PR or a task, with `clone`, `pr`, and `read`: `dto.ts:1426-1436`.
- The five in-flight task fields are already stored: `dto.ts:1868-1880` (`specDir`, `lineBudget`, `maxOpen`, `approvals`, `excludeGlobs`).
- `explain` is a stored boolean, and the Explain page needs a profile with it: `dto.ts:291`; `jobs.ts:2966`.
- Variants are a stored list, and an unknown name drops on read: `dto.ts:235-252, 322-326`.
- Verdict words come from `STATE_TEXT` in `verdicts.ts`. A test limits each sentence to 20 words (`tests/ui/verdicts.test.ts`).
- A brief change to checks or volume saves to the profile: `Brief.tsx:596-598, 738-739`.

## 7. Unverified

- The exact files of three in-flight packages: the five task fields, "Check again", and the server URL warning. No worktree showed them.
- Whether the clone routes accept any PR of a repository, for "Set a clone folder…".
- Which variants an Explain run ignores, beyond the three controls that the code turns off.
- Whether an e2e spec asserts a per-section save sentence or the "Posts" link.
- The two matches in `tests/tasks/repair.test.ts`.
- I did not fetch the web-design-guidelines rule list. I read the critical rules of the shadcn skill only.
- I viewed 2 of the 4 Settings images. I did not read `prototype/v3`.

## 8. Left out

- A page per group, and status rows for connected forms (question 4).
- The Review quality column words (N7).
- A split of `ReviewProfiles.tsx` into files.
- A new first-start flow.

## 9. Answers

Answers (the user, 2026-12-10): Q1 not now (no merge into one row per repository). Q2 yes (Review first, Connections fourth; the token banner opens `connection`). Q3 yes (the review brief lists only Review profiles, plus the chosen one). Q4 no (one page for now; decide again after SR-4).
