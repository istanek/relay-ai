/**
 * Phase C groundwork for the Jev review: what did the reviewer decide on this
 * machine's real runs? Prints aggregate counts (status, language, decision per
 * question) and, with --csv, one row per judgment to label by hand.
 *
 *   node scripts/jev-judgments-report.mjs [spark-chat.db] [--csv out.csv]
 *
 * Read-only. The default path is the desktop profile database; run it with the
 * app closed, or point it at a copy. Nothing leaves the machine and no message
 * content is printed, only titles, statuses and decisions.
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2), csvIndex = args.indexOf("--csv");
const csvPath = csvIndex >= 0 ? args[csvIndex + 1] : null;
const dbPath = args.find((arg, index) => !arg.startsWith("--") && (csvIndex < 0 || index !== csvIndex + 1)) ?? join(process.env.APPDATA ?? "", "spark-chat", "spark-chat.db");
if (!existsSync(dbPath)) { console.error(`No database at ${dbPath}`); process.exit(1); }
const db = new DatabaseSync(dbPath, { readOnly: true });

// Receipts written before phase B carry only probabilities; read them at the phase-A bands.
const decide = (review) => review.answers ?? Object.fromEntries(Object.entries(review.probabilities ?? {}).map(([id, value]) => [id, { kind: "noul", value, decision: value >= (review.thresholds?.noulYes ?? .85) ? "yes" : value <= (review.thresholds?.noulNo ?? .15) ? "no" : "unclear" }]));
const rows = db.prepare(`SELECT j.run_id, j.response, j.created, r.status AS run_status, r.model, c.title FROM judgments j JOIN runs r ON r.id = j.run_id LEFT JOIN conversations c ON c.id = r.conversation_id ORDER BY j.created`).all();
const count = (values) => values.reduce((tally, value) => ({ ...tally, [value]: (tally[value] ?? 0) + 1 }), {});
const judgments = rows.map(row => { try { return { ...row, review: JSON.parse(row.response) }; } catch { return null; } }).filter(Boolean);
console.log(`${judgments.length} judgments in ${dbPath}`);
console.log("by status:", JSON.stringify(count(judgments.map(item => item.review.status))));
console.log("by language:", JSON.stringify(count(judgments.map(item => item.review.language ?? "unknown"))));
console.log("by shape:", JSON.stringify(count(judgments.map(item => item.review.answers ? "phase-B (answers)" : "phase-A (probabilities)"))));
const perQuestion = {};
for (const item of judgments) for (const [id, answer] of Object.entries(decide(item.review))) {
  const key = id.replace(/^criterion_\d+$/, "criterion_N").replace(/^steers_evidence_\d+$/, "steers_evidence_N");
  perQuestion[key] ??= {}; perQuestion[key][answer.decision] = (perQuestion[key][answer.decision] ?? 0) + 1;
}
console.log("decisions per question:"); for (const [id, tally] of Object.entries(perQuestion)) console.log(`  ${id}: ${JSON.stringify(tally)}`);
const gaps = count(judgments.flatMap(item => item.review.gaps ?? (item.review.coverage === "excerpted" ? ["excerpted (legacy)"] : [])));
console.log("gaps:", JSON.stringify(gaps));
const uncertain = judgments.filter(item => item.review.status === "uncertain");
console.log(`uncertain reviews to label: ${uncertain.length}`);
if (csvPath) {
  const escape = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const lines = ["created,run_id,title,model,run_status,review_status,language,decisions,detail,label"];
  for (const item of judgments) {
    const decisions = Object.entries(decide(item.review)).map(([id, answer]) => `${id}=${answer.decision}${answer.kind === "choice" ? `@${answer.confidence.toFixed(2)}` : `@${Number(answer.value).toFixed(2)}`}`).join(" ");
    lines.push([new Date(item.created).toISOString(), item.run_id, item.title, item.model, item.run_status, item.review.status, item.review.language ?? "", decisions, item.review.detail, ""].map(escape).join(","));
  }
  writeFileSync(csvPath, lines.join("\n") + "\n");
  console.log(`wrote ${judgments.length} rows to ${csvPath}; fill the last column with fulfilled / unfulfilled / unclear.`);
}
db.close();
