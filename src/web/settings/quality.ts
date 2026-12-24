// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Addressed rate of posted findings (docs/plans/review-v2/spec.md AC-R30): one row per prompt version over all profiles.
import { type DecisionRow, type DecisionSplit, type PostOutcomes, type ReviewStatsDto, riskOutcomes } from "../../shared/dto";
import { type Severity, severities } from "../../shared/review";
import { MODULE_LABEL, RISK_WORD, SEVERITY } from "../review/model";

export type AddressedRow = { promptVersion: string; all: PostOutcomes; bySeverity: Record<Severity, PostOutcomes> };

const zero = (): PostOutcomes => ({ addressed: 0, open: 0, pending: 0, withdrawn: 0 });
const add = (to: PostOutcomes, o: PostOutcomes) => {
  to.addressed += o.addressed;
  to.open += o.open;
  to.pending += o.pending;
  to.withdrawn += o.withdrawn;
};

// Prompt versions without a posted finding give no row. Newest version first.
export function addressedRows(stats: ReviewStatsDto[]): AddressedRow[] {
  const rows = new Map<string, AddressedRow>();
  for (const s of stats) {
    let r = rows.get(s.promptVersion);
    if (!r) {
      r = {
        promptVersion: s.promptVersion,
        all: zero(),
        bySeverity: Object.fromEntries(severities.map((v) => [v, zero()])) as Record<Severity, PostOutcomes>,
      };
      rows.set(s.promptVersion, r);
    }
    for (const v of severities) {
      add(r.bySeverity[v], s.outcomes[v]);
      add(r.all, s.outcomes[v]);
    }
  }
  return [...rows.values()]
    .filter((r) => r.all.addressed + r.all.open + r.all.pending + r.all.withdrawn > 0)
    .sort((a, b) => b.promptVersion.localeCompare(a.promptVersion, undefined, { numeric: true }));
}

// Pending and withdrawn findings are not in the denominator.
const share = (o: PostOutcomes, noun: string) => {
  const of = o.addressed + o.open;
  return `${o.addressed} of ${of}${noun}${of ? ` (${Math.round((o.addressed / of) * 100)}%)` : ""}`;
};

export const addressedText = (o: PostOutcomes) => `Addressed: ${share(o, " posted findings")}`;

// docs/plans/review-v2/review-questions.md: the finder questions of the runs with counts. Empty: no such run.
export const questionsText = (q: ReviewStatsDto["questions"]) =>
  q.runs ? `Questions: ${q.asked} asked, ${q.answered} answered, ${q.findings} to findings, ${q.kept} kept` : "";
// docs/plans/review-v2/risk-check.md section 4.9: the risk sums of the runs with finderRisks, and the posted and discarded risk
// findings. The outcomes show above zero. Risk questions (postable-risks.md Q3) show only when one posted or was discarded. One string
// per line, so the Check column stays narrow. Empty: no such run.
export function risksText(r: ReviewStatsDto["risks"]): string[] {
  if (!r?.runs) return [];
  const q = r.questions;
  return [
    `Risks: ${r.listed} listed`,
    ...(r.listed
      ? [
          riskOutcomes
            .filter((k) => r[k] > 0)
            .map((k) => `${r[k]} ${RISK_WORD[k]}`)
            .join(", "),
        ]
      : []),
    `Risk findings: ${r.posted} posted, ${r.discarded} discarded`,
    ...(q.posted + q.discarded ? [`Risk questions: ${q.posted} posted, ${q.discarded} discarded`] : []),
  ];
}
export const severityText = (o: PostOutcomes) => (o.addressed + o.open + o.pending ? share(o, "") : "–");
export const pendingText = (o: PostOutcomes) => (o.pending ? `${o.pending} pending` : "");
// docs/plans/review-v2/recheck-findings.md section 6.12: the findings that you withdrew in their threads.
export const withdrawnText = (o: PostOutcomes) => (o.withdrawn ? `${o.withdrawn} withdrawn` : "");

// ---------- What you did with the findings ----------

export const SPLIT_LABEL: Record<DecisionSplit, string> = {
  outcome: "Check result",
  severity: "Severity",
  file: "File kind",
  check: "Topic",
};
const KEY_LABEL: Record<DecisionSplit, Partial<Record<string, string>>> = {
  outcome: { confirmed: "Confirmed", unsure: "Low confidence", refuted: "Refuted", unchecked: "Not checked" },
  severity: SEVERITY,
  file: { product: "Product code", test: "Tests", document: "Documents" },
  check: { core: "Bugs in general", ...MODULE_LABEL },
};
export const keyLabel = (split: DecisionSplit, key: string) => KEY_LABEL[split][key] ?? key;

// A share of fewer findings says nothing, so it shows no percent.
export const MIN_SHARE = 10;
export const shareText = (n: number, shown: number) => (shown < MIN_SHARE ? String(n) : `${n} (${Math.round((n / shown) * 100)}%)`);
export const undecided = (r: DecisionRow) => r.shown - r.posted - r.discarded;
