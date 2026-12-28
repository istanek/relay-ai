// Czech requests and answers (lib/harness/czech.ts). On 3.7.0 "Můžeš mi připravit totals.csv a krátkou zprávu report.md?"
// asked for nothing the completion rules could see: a run without report.md completed, and "Hotovo" stayed on screen.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { claimsDelivery, claimsProof } from "../lib/harness/completion.ts";
import { deliveryRequirements, hasUserTest } from "../lib/harness/deliveryRequirements.ts";
import { requestedOutputs } from "../lib/harness/requestedOutputs.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const write = (path, content) => ({ name: "write_file", args: { path, content, expected_hash: "" } });

/** One run over a scripted model: each step is a list of calls or an answer; the last step repeats. */
async function run(asked, steps, prepare = () => {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  let step = 0;
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Soubory" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    const now = steps[Math.min(step++, steps.length - 1)];
    return reply(response, typeof now === "string" ? { content: now } : { calls: now });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_ROUNDS: "10" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env"); saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  prepare(temp.path);
  const chat = createConversation("Soubory", "spark"), entry = beginRun(chat.id, temp.path, "test", "test-model");
  addMessage(chat.id, "user", asked, { runId: entry.run.id });
  const outcome = await executeRun(entry, () => {}, { maxRounds: 10 });
  const rows = listMessages(chat.id);
  return { status: outcome.run.status, error: outcome.run.error, answer: outcome.answer,
    note: rows.findLast(row => row.role === "assistant" && row.content)?.detail,
    asked: rows.map(row => row.runtime_note ?? "").filter(note => /^TASK NOT FINISHED/.test(note)) };
}

test("ordinary Czech requests name their files, with or without diacritics", () => {
  for (const [text, ...files] of [
    ["Můžeš mi připravit totals.csv a krátkou zprávu report.md?", "totals.csv", "report.md"],
    ["muzes mi prosim pripravit totals.csv a report.md", "totals.csv", "report.md"],
    ["Mohli byste vytvořit report.md?", "report.md"], ["Chci, abys vytvořil tabulku totals.csv ze sales.csv.", "totals.csv"],
    ["Potřebuju abys mi udělal totals.csv", "totals.csv"], ["Potřebuji připravit totals.csv z dat v sales.csv.", "totals.csv"],
    ["Prosím připrav totals.csv a report.md", "totals.csv", "report.md"], ["Udělej mi jednoduchou stránku index.html.", "index.html"],
    ["Přečti sales.csv a ulož z něj souhrn do totals.csv.", "totals.csv"], ["Výsledek ulož do report.md.", "report.md"],
    ["Napiš krátké shrnutí do souboru summary.md.", "summary.md"], ["Vytvoř tabulku a ulož ji jako totals.csv.", "totals.csv"],
    ["Napiš report.md a výsledky ulož do totals.csv.", "report.md", "totals.csv"], ["Exportuj data.csv jako data.xlsx.", "data.xlsx"],
    ["Vytvoř a.txt, pak b.txt a nakonec c.txt.", "a.txt", "b.txt", "c.txt"], ["Vytvořte nový soubor pojmenovaný report.md, kde bude shrnutí.", "report.md"],
    ["Výstupem bude soubor report.md.", "report.md"], ["Vytvoř „můj report.md“ a `data/čísla.csv`", "můj report.md", "data/čísla.csv"],
    ["Můžeš mi připravit soubory:\n- `data/čísla.csv`\n- report.md", "data/čísla.csv", "report.md"], ["- Vytvoř a.csv\n- Napiš b.md", "a.csv", "b.md"],
    ["Napiš skript run.py, který načte data.csv a uloží je do out.csv.", "run.py"], ["Vytvoř report.md a data.csv použij jako vstup.", "report.md"],
    ["Připrav totals.csv a report.md. Vynechte report.md.", "totals.csv"],
  ]) assert.deepEqual(requestedOutputs([text]), files, text);
});

test("a Czech sentence that does not ask for the file asks for nothing", () => {
  for (const text of ["Napiš skript, který načte data a uloží je do out.csv.", "Chci vytvořit aplikaci, která uloží data do souboru out.csv.",
    "Vysvětli, jak vytvořit report.md.", "Můžeš mi vysvětlit, jak načíst data a uložit je do out.csv?", "Potřebuji připravit deck.pptx. Co tam mám dát?",
    "Připrav report.md k odeslání.", "Udělej report.md hezčí.", "Vytvoř shrnutí report.md.", "Udělej kopii config.json.", "Vytvoř kopii tabulky totals.csv.",
    "Napiš testy pro soubor utils.py.", "Udělej to jako sample.html.", "Ulož report.md nebo report.txt.", "Připrav report.md. Když něco chybí, napiš to.",
    "Vytvoř report.md. Ulož ho do složky výstupy.", "Můžeš vytvořit složku data a v ní report.md?", "Skript uloží data.csv do report.md.", "Nevytvářej report.md.",
    "Chtěl jsem vytvořit report.md, ale nešlo to.", "Zápis notes.md je starý.", "Napiš mi, co je v report.md.", "Napiš uživateli: \"ulož to do data.csv\".",
    "Přidej do README.md odstavec o instalaci.", "```\nVytvoř a.txt\n```"]) assert.deepEqual(requestedOutputs([text]), [], text);
});

test("Czech sources are inputs, and a sentence with a condition or a ban names none", () => {
  const inputs = text => deliveryRequirements([text], requestedOutputs([text]).concat("out.any"), undefined, () => false).inputs;
  for (const [text, ...files] of [["Přečti sales.csv a ulož z něj souhrn do totals.csv.", "sales.csv"], ["Z přiložené tabulky data.xlsx udělej report.md.", "data.xlsx"],
    ["Zpracuj sales.csv, orders.csv a vytvoř totals.csv", "sales.csv", "orders.csv"], ["Vytvořte report.md podle pokynů v zadani.txt", "zadani.txt"],
    ["prosim te udelej mi tabulku totals.csv ze souboru sales.csv", "sales.csv"], ["Můžeš načíst sales.csv a připravit totals.csv?", "sales.csv"]])
    assert.deepEqual(inputs(text), files, text);
  for (const text of ["Vytvoř hru game.html pomocí Three.js.", "Připrav report.md. Pokud chybí data, použij sales.csv.", "Vytvoř report.md, ale nejdřív se zeptej, než načteš sales.csv.",
    "Napiš článek o souboru data.csv a ulož ho."]) assert.deepEqual(inputs(text), [], text);
});

test("a Czech query or pattern is something to try out, a question to a supplier is not", () => {
  const behavioral = text => deliveryRequirements([text], ["out.txt"]).behavioral;
  for (const text of ["Napiš SQL dotaz, který vrátí zákazníky bez objednávek, a ulož ho do query.sql.", "Vytvoř regulární výraz pro e-maily a ulož ho do pattern.txt.",
    "Vytvoř rozvrh.txt. Rozvrh musí splňovat následující podmínky."]) assert.equal(behavioral(text), true, text);
  for (const text of ["Napiš dotaz pro dodavatele, který nedodal zboží, a ulož ho do email.txt.", "Napiš report.md o dotazech, které chodí na podporu."])
    assert.equal(behavioral(text), false, text);
  assert.equal(hasUserTest(["Ulož ho do query.sql. Otestuj ho pomocí `node try.mjs query.sql`."]), true);
  assert.equal(hasUserTest(["Otestuj query.sql."]), false);
});

test("a Czech claim of success or of a check is told from a report of what failed", () => {
  for (const text of ["Hotovo.", "Vytvořil jsem totals.csv i report.md.", "Soubor je uložen.", "Vše bylo úspěšně dokončeno."]) {
    assert.equal(claimsDelivery(text), true, text); assert.equal(claimsProof(text), false, text);
  }
  for (const text of ["Všechny testy prošly.", "Dotaz jsem otestoval.", "`query.sql` je ověřený.", "Dotaz je správný.", "Uložil jsem query.sql a ověřil jsem ho."])
    assert.equal(claimsProof(text), true, text);
  for (const text of ["Nepodařilo se mi vytvořit report.md.", "Soubor není vytvořen.", "Kontrola selhala, report je hotový.", "Soubor report.md ještě chybí."])
    assert.equal(claimsDelivery(text), false, text);
  for (const text of ["Dotaz jsem neotestoval.", "Uložil jsem query.sql, ověřený není.", "Dotaz vrátí ověřené uživatele.", "Než ho použijete, ověřte ho.",
    "Dotaz je správný, ale nevyzkoušel jsem ho."]) assert.equal(claimsProof(text), false, text);
});

test("a run that leaves out the second file is asked for it, and a false Hotovo is taken back", async () => {
  const request = "Můžeš mi připravit totals.csv a krátkou zprávu report.md?";
  const short = await run(request, [[write("totals.csv", "a,1\n")], "Hotovo. Připravil jsem oba soubory."]);
  assert.equal(short.status, "needs_review"); assert.match(short.asked[0], /report\.md/); assert.equal(short.answer, "");
  const whole = await run(request, [[write("totals.csv", "a,1\n")], "Hotovo.", [write("report.md", "Souhrn")], "Hotovo. Připravil jsem oba soubory."]);
  assert.equal(whole.status, "completed", whole.error); assert.equal(whole.asked.length, 1);
  assert.equal(whole.answer, "Hotovo. Připravil jsem oba soubory.");
});

test("a Czech request for a SQL query ends with the answer and the note that nobody tested it", async () => {
  const request = "Napiš SQL dotaz, který vrátí zákazníky bez objednávek, a ulož ho do query.sql.";
  const saved = [write("query.sql", "SELECT 1;")];
  const done = await run(request, [saved, "Hotovo, dotaz je uložený v query.sql."]);
  assert.equal(done.status, "completed", done.error); assert.match(done.answer, /^Hotovo/); assert.match(done.note, /^Not tested: /);
  const claimed = await run(request, [saved, "Dotaz jsem uložil a otestoval, funguje správně."]);
  assert.equal(claimed.status, "needs_review"); assert.equal(claimed.answer, "");
});

test("a Czech request reads its source with a script as well as with read_file", async () => {
  const request = "Přečti sales.csv a ulož z něj souhrn do totals.csv.", prepare = root => writeFileSync(join(root, "sales.csv"), "a,1\n");
  const unread = await run(request, [[write("totals.csv", "a,1\n")], "Hotovo."], prepare);
  assert.equal(unread.status, "needs_review"); assert.match(unread.error, /sales\.csv/);
  const read = await run(request, [[{ name: "read_file", args: { path: "sales.csv" } }], [write("totals.csv", "a,1\n")], "Hotovo."], prepare);
  assert.equal(read.status, "completed", read.error);
});
