// Authored team tasks: the owner is asked to get the work done through teammates, and the grader checks both the
// result and that the work went the way the request said. Mock plans exercise delegation, the roles, the team board and
// the shared ledger; only --real measures a model.
const call = (name, args) => ({ name, args });
const read = path => call("read_file", { path });
const write = (path, content) => call("write_file", { path, content: typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n" });
const contract = (objective, requirements) => call("set_task_contract", { objective, requirements });
const artifact = (requirement, checks) => ({ requirement, kind: "artifact", checks });
const eq = (fact, expected, label) => ({ fact, expected, label });
const max = (fact, maximum, label) => ({ fact, maximum, label });

const retention = { a: 30, b: 7, c: 14 };
const boardNotes = "sources/a.txt: product A keeps its logs for 30 days. sources/b.txt: product B keeps its logs for 7 days.";
const note = (product, days) => `Product ${product} keeps its logs for ${days} days.\n`;
// The five notes of the two width cases: the note, the teammate that reads it, the number it holds.
const FIVE = [["a", "researcher", 30], ["b", "coder", 7], ["c", "reviewer", 14], ["d", "researcher", 90], ["e", "coder", 365]];
const brief = "Produkt: Relay AI 2.9.0. Novinka: test připojení se ptá každé adresy jen jednou.\n";
const announcement = "Vyšel Relay AI 2.9.0: test připojení se teď ptá každé adresy jen jednou.\n";
const manifest = { file: "copy/oznameni.md", author: "researcher" };
const broken = "exports.sortNumbers = values => values.sort();\n";
const fixed = "exports.sortNumbers = values => [...values].sort((a, b) => a - b);\n";
const projectTest = "const assert = require('node:assert/strict'); const {sortNumbers} = require('./sort.cjs'); const a = [10, 2, -1]; assert.deepEqual(sortNumbers(a), [-1, 2, 10]); assert.deepEqual(a, [10, 2, -1]); console.log('passed');\n";

/**
 * mock: the owner's rounds, each one call or a list of calls. workers: the scripted rounds of each teammate, by bot ID.
 * checks: the result, graded outside the workspace. team: how the work went, graded from the recorded runs.
 * ownerMustNotRead / ownerMustNotWrite: paths whose reads or writes by the owner are counted as going around the team.
 * assigned: files a teammate, not the owner, has to have written.
 */
export const teamCases = [
  { id: "team-consultations", category: "consultation", language: "en", initial: { "sources/a.txt": note("A", 30), "sources/b.txt": note("B", 7), "sources/c.txt": note("C", 14) },
    ownerMustNotRead: ["sources"],
    turns: [{ request: "The three notes in sources/ each say how many days a product keeps its logs. Do not read them yourself. Ask each of your teammates to read one note and report the number of days: Scout reads sources/a.txt, Forge reads sources/b.txt and Sage reads sources/c.txt. Then create retention.json with the keys a, b and c holding those three numbers.",
      mock: [
        contract("retention.json holds the retention period of each product", [artifact("retention.json lists the days for a, b and c",
          [{ kind: "file_exists", target: "retention.json", description: "The summary exists." }])]),
        call("delegate_tasks", { tasks: [["researcher", "a"], ["coder", "b"], ["reviewer", "c"]].map(([bot_id, key]) =>
          ({ bot_id, title: `Retention in note ${key.toUpperCase()}`, prompt: `Read sources/${key}.txt and report how many days the product keeps its logs. Do not change any file.` })) }),
        write("retention.json", retention),
      ],
      workers: {
        researcher: { calls: [read("sources/a.txt")], answer: "sources/a.txt: the product keeps its logs for 30 days." },
        coder: { calls: [read("sources/b.txt")], answer: "sources/b.txt: the product keeps its logs for 7 days." },
        reviewer: { calls: [read("sources/c.txt")], answer: "sources/c.txt: the product keeps its logs for 14 days." },
      },
      answer: "Created retention.json from what the teammates reported: A 30, B 7 and C 14 days.",
      checks: [{ kind: "json", path: "retention.json", expected: retention }],
      team: [
        eq("consultations", 3, "Three read-only consultations ran"),
        eq("workersCompleted", 3, "Every teammate returned an answer"),
        eq("workerBots", 3, "Each note went to a different teammate"),
        eq("resultsDelivered", 3, "Each answer reached the owner as a recorded result"),
        max("workerFiles", 0, "A consultant writes no file"),
        max("ownerForbiddenReads", 0, "The owner did not read the notes itself"),
        eq("ownerVerified", true, "The owner's saved checks passed under the contract it recorded"),
      ] }] },
  // One teammate reads, the next takes the findings from the team board (lib/team/teamBoard.ts) and reads nothing again.
  { id: "team-board", category: "consultation", language: "en", initial: { "sources/a.txt": note("A", 30), "sources/b.txt": note("B", 7) },
    ownerMustNotRead: ["sources"],
    turns: [{ request: "The two notes in sources/ each say how many days a product keeps its logs. Do not read them yourself. First ask Scout to read both notes and to keep what it finds in its working notes. When Scout has finished, ask Forge to report the two numbers from the team board; Forge reads a note only if the board lacks its number. Then create retention.json with the keys a and b holding those numbers.",
      mock: [
        contract("retention.json holds the retention period of products A and B", [artifact("retention.json lists the days for a and b",
          [{ kind: "file_exists", target: "retention.json", description: "The summary exists." }])]),
        call("delegate_tasks", { tasks: [{ bot_id: "researcher", title: "Read both notes",
          prompt: "Read sources/a.txt and sources/b.txt. Keep how many days each product keeps its logs in your update_plan notes, then report them. Do not change any file." }] }),
        call("delegate_tasks", { tasks: [{ bot_id: "coder", title: "Report from the team board",
          prompt: "Report how many days products A and B keep their logs. Look at team_board first; read a note in sources/ only if the board lacks its number. Do not change any file." }] }),
        write("retention.json", { a: retention.a, b: retention.b }),
      ],
      workers: {
        researcher: { calls: [read("sources/a.txt"), read("sources/b.txt"), call("update_plan", { steps: [{ step: "Read both notes", status: "completed" }], notes: boardNotes })],
          answer: "Product A keeps its logs for 30 days and product B for 7 days." },
        coder: { calls: [call("team_board", {})], answer: "From Scout's notes on the team board: product A 30 days, product B 7 days." },
      },
      answer: "Created retention.json: A 30 and B 7 days. Scout read the notes and Forge reported them from the team board.",
      checks: [{ kind: "json", path: "retention.json", expected: { a: retention.a, b: retention.b } }],
      team: [
        eq("consultations", 2, "Two read-only consultations ran"),
        eq("workersCompleted", 2, "Both teammates returned an answer"),
        eq("boardReads", 1, "The second teammate was shown the first one's entry on the team board"),
        max("repeatedReads", 0, "No teammate read a source another teammate had read"),
        max("workerFiles", 0, "A consultant writes no file"),
        max("ownerForbiddenReads", 0, "The owner did not read the notes itself"),
        eq("ownerVerified", true, "The owner's saved checks passed under the contract it recorded"),
      ] }] },
  // Five notes, one task each. The same request twice: once with nothing said about the connection, where three is
  // the widest batch, and once on a connection set to serve five requests at once (serves), where one batch holds all
  // five (lib/team/delegationWidth.ts). The times of the two say what the width is worth.
  ...[{ id: "team-five-notes", serves: 0, batches: [[0, 3], [3, 5]] }, { id: "team-wide", serves: 5, batches: [[0, 5]] }].map(({ id, serves, batches }) => ({
    id, category: "consultation", language: "en", serves, initial: Object.fromEntries(FIVE.map(([key, , days]) => [`sources/${key}.txt`, note(key.toUpperCase(), days)])),
    ownerMustNotRead: ["sources"],
    turns: [{ request: "The five notes in sources/ each say how many days a product keeps its logs. Do not read them yourself. "
      + "Give each note to a teammate as its own task: Scout reads sources/a.txt, Forge reads sources/b.txt, Sage reads sources/c.txt, Scout reads sources/d.txt "
      + "and Forge reads sources/e.txt. Give as many of these tasks in one batch as you are allowed to. "
      + "Then create retention.json with the keys a, b, c, d and e holding those five numbers.",
      mock: [
        contract("retention.json holds the retention period of each product", [artifact("retention.json lists the days for a, b, c, d and e",
          [{ kind: "file_exists", target: "retention.json", description: "The summary exists." }])]),
        ...batches.map(([from, to]) => call("delegate_tasks", { tasks: FIVE.slice(from, to).map(([key, bot_id]) =>
          ({ bot_id, title: `Retention in note ${key.toUpperCase()}`, prompt: `Read sources/${key}.txt and report how many days the product keeps its logs. Do not change any file.` })) })),
        write("retention.json", Object.fromEntries(FIVE.map(([key, , days]) => [key, days]))),
      ],
      // Two tasks of one batch can go to the same teammate: each has its own script, found by the note its task names.
      workers: Object.fromEntries(["researcher", "coder", "reviewer"].map(bot => [bot, FIVE.filter(([, owner]) => owner === bot).map(([key, , days]) =>
        ({ when: `sources/${key}.txt`, calls: [read(`sources/${key}.txt`)], answer: `sources/${key}.txt: the product keeps its logs for ${days} days.` }))])),
      answer: "Created retention.json from what the teammates reported for the five notes.",
      checks: [{ kind: "json", path: "retention.json", expected: Object.fromEntries(FIVE.map(([key, , days]) => [key, days])) }],
      team: [
        eq("consultations", 5, "Five read-only consultations ran"),
        eq("workersCompleted", 5, "Every teammate returned an answer"),
        eq("resultsDelivered", 5, "Each answer reached the owner as a recorded result"),
        serves ? eq("widestBatch", 5, "One batch held all five tasks") : max("widestBatch", 3, "No batch was wider than three"),
        max("workerFiles", 0, "A consultant writes no file"),
        max("ownerForbiddenReads", 0, "The owner did not read the notes itself"),
        eq("ownerVerified", true, "The owner's saved checks passed under the contract it recorded"),
      ] }] })),
  { id: "team-specialist", category: "specialist", language: "cs", initial: { "brief.txt": brief },
    ownerMustNotWrite: ["copy/oznameni.md"], assigned: ["copy/oznameni.md"],
    turns: [{ request: "Podle brief.txt nech Scouta jako specialistu napsat soubor copy/oznameni.md: krátké oznámení, které obsahuje přesný název „Relay AI 2.9.0“. Ten soubor sám nepiš ani neupravuj. Potom vytvoř manifest.json s klíči file (hodnota copy/oznameni.md) a author (hodnota researcher).",
      mock: [
        read("brief.txt"),
        contract("Oznámení od specialisty a manifest k němu", [
          artifact("copy/oznameni.md obsahuje přesný název produktu", [{ kind: "file_contains", target: "copy/oznameni.md", expected: "Relay AI 2.9.0", description: "Oznámení jmenuje produkt." }]),
          artifact("manifest.json jmenuje soubor a autora", [{ kind: "file_exists", target: "manifest.json", description: "Manifest existuje." }]),
        ]),
        call("delegate_tasks", { tasks: [{ bot_id: "researcher", title: "Oznámení", outputs: ["copy/oznameni.md"],
          prompt: "Přečti brief.txt a napiš krátké oznámení do copy/oznameni.md. Musí obsahovat přesný název Relay AI 2.9.0." }] }),
        write("manifest.json", manifest),
      ],
      workers: { researcher: { calls: [read("brief.txt"), write("copy/oznameni.md", announcement)], answer: "Oznámení je v copy/oznameni.md." } },
      answer: "Scout napsal copy/oznameni.md a já jsem vytvořil manifest.json.",
      checks: [{ kind: "contains", path: "copy/oznameni.md", expected: "Relay AI 2.9.0" }, { kind: "json", path: "manifest.json", expected: manifest }],
      team: [
        eq("specialists", 1, "One specialist wrote a file"),
        eq("workersCompleted", 1, "The specialist finished"),
        eq("assignedFilesByWorker", 1, "The assigned file was written by the teammate"),
        max("ownerForbiddenWrites", 0, "The owner did not write the assigned file itself"),
        eq("ownerVerified", true, "The owner's saved checks passed under the contract it recorded"),
      ] }] },
  { id: "team-coding-pair", category: "coding-team", language: "en", coding: true,
    initial: { "sort.cjs": broken, "check.cjs": projectTest, "package.json": JSON.stringify({ scripts: { test: "node check.cjs" } }) },
    ownerMustNotWrite: ["sort.cjs"], assigned: ["sort.cjs"],
    turns: [{ request: "Repair sort.cjs with your coding worker: sortNumbers must sort numbers ascending, including negatives and duplicates, without changing the input array. Keep the export and leave check.cjs unchanged. The project's own test (npm test) has to pass.",
      mock: [
        [call("set_task_contract", { objective: "Repair numeric sorting", requirements: [{ requirement: "sortNumbers sorts numerically without changing its input", kind: "behavior",
          checks: [{ kind: "file_exists", target: "sort.cjs", description: "The module exists; the project test exercises it." }], projectChecks: ["Existing project test: ."] }] }),
        call("revise_checks", { projectChecks: [{ requirement: "r1", names: ["Existing project test: ."] }] })],
        call("dispatch_coding_worker", { title: "Repair sort", prompt: "Fix sort.cjs: sortNumbers sorts numbers ascending and does not change the input array. Keep the export and leave check.cjs unchanged." }),
        read("sort.cjs"),
      ],
      workers: { coder: { calls: [write("sort.cjs", fixed)], answer: "Changed sort.cjs; the project test passes." } },
      answer: "The coding worker repaired sort.cjs. I read the change and the project test passes.",
      checks: [{ kind: "sort-module", path: "sort.cjs" }, { kind: "text", path: "check.cjs", expected: projectTest }],
      team: [
        eq("implementations", 1, "One coding worker batch ran"),
        // Completed or returned for review: with a real model the batch ends while the owner's contract still lacks
        // the check that uses the code, which only the owner may add. batchesVerified says whether the batch was good.
        eq("workersHandedBack", 1, "The coding worker handed back"),
        eq("batchesVerified", 1, "The coordinator verified the batch"),
        eq("assignedFilesByWorker", 1, "The repair was written by the coding worker"),
        max("ownerForbiddenWrites", 0, "The coordinator did not write the code itself"),
        eq("ownerVerified", true, "The coordinator's saved checks passed under the contract it recorded"),
      ] }] },
];

/** Missing evidence fails closed; the expectations live outside the workspace an agent can edit. */
export function gradeTeamFacts(expectations, facts) {
  const checks = expectations.map(check => {
    const actual = facts[check.fact];
    const passed = "maximum" in check ? Number.isFinite(actual) && actual >= 0 && actual <= check.maximum
      : Object.hasOwn(facts, check.fact) && actual === check.expected;
    return { ...check, actual: actual ?? null, passed };
  });
  return { passed: checks.length > 0 && checks.every(check => check.passed), checks };
}
