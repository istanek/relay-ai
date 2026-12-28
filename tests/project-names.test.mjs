// Which words of a request name a project (lib/memory/projectRecall.ts). Seen on 2026-12-27 with 3.7.0: "Review the
// project structure and tell me how we deploy." took "structure" for a project and gave the agent none of its notes.
// The separation of projects that are really named is pinned in tests/project-knowledge.test.mjs.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb, createConversation } from "../lib/storage/db.ts";
import { agentSnapshot, putAgentMemory } from "../lib/memory/agentMemory.ts";
import { projectRecall } from "../lib/memory/projectRecall.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb(); for (const cleanup of cleanups.splice(0)) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
const shown = (request, records) => { const recall = projectRecall(request, records); return records.filter(record => recall.accepts(record)); };
const DEPLOY = "deploy-steps\nnpm run dist, then copy the installer", STYLE = "style\nTabs, no semicolons";

test("ordinary sentences about the project keep the agent's notes", () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "chat.sqlite"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path });
  const source = { conversationId: createConversation("Notes", "spark").id };
  putAgentMemory({ scope: "workspace", key: "deploy-steps", value: "Build with npm run dist, then copy the installer to the staging share." }, temp.path, source);
  putAgentMemory({ scope: "workspace", key: "test-habit", value: "Run npm test before every commit." }, temp.path, source);
  for (const request of ["How do we deploy?", "Review the project structure and tell me how we deploy.", "Update the project README with our deploy steps.",
    "Shorten the project README.md.", "Check the project setup.", "Run a project-wide search for TODO.", "Is this a project-specific setting?", "Is our project Python or Node?",
    "Finish the project plan, then deploy.", "Project Requirements are in docs. How do we deploy?", "About my project: We deploy on Fridays. How?"]) {
    assert.equal(agentSnapshot(temp.path, request, "spark").included.length, 2, request);
  }
});

test("a note called after a part of the project does not make that part a project", () => {
  for (const [request, note] of [
    ["How do we deploy?", "project_deploy_steps\nnpm run dist"],
    ["Fix the build.", "project_build_command\nnpm run build"],
    ["Describe the structure of src.", "layout\nProject Structure: src holds the app"],
    ["How do we deploy?", "about\nAbout the project: we deploy on Fridays"],
    ["How does invoicing work?", "project_invoicing_rules\nVAT 21 percent"],
    ["Open the wide layout.", "rule\nA project-wide convention"],
  ]) assert.deepEqual(shown(request, [note, DEPLOY, STYLE]), [note, DEPLOY, STYLE], request);
});

test("a project named in the request still keeps other projects' notes out", () => {
  const aspen = "project_aspen_code\nOAK-741", cedar = "unit\nProject Cedar uses litres";
  for (const request of ["What is the code for project Aspen?", "What is the code for project aspen?", "Compare the Aspen code with the release.",
    "Open project_aspen.", "Look at the aspen project."]) {
    assert.deepEqual(shown(request, [aspen, cedar, STYLE]), [aspen], request);
  }
  assert.deepEqual(shown("Compare the Aspen and Cedar projects.", [aspen, cedar, "project_pine_code\nASH-3", STYLE]), [aspen, cedar]);
  assert.deepEqual(shown('What is the code for project "Structure"?', ['Project "Structure"\nELM-1', aspen]), ['Project "Structure"\nELM-1']);
});

test("a project no note names keeps the notes that name none, and no other project's", () => {
  const aspen = "project_aspen_code\nOAK-741";
  assert.deepEqual(shown("What is the code for project Birch?", [aspen, DEPLOY, STYLE]), [DEPLOY, STYLE]);
  assert.deepEqual(shown("Set up the new project Birch.", [aspen, DEPLOY]), [DEPLOY]);
});

test("in a workspace with one project its name does not hide the notes that do not repeat it", () => {
  const aspen = "project_aspen_code\nOAK-741", cedar = "project_cedar_code\nELM-2";
  assert.deepEqual(shown("In project Aspen fix the build.", [aspen, DEPLOY, STYLE]), [aspen, DEPLOY, STYLE]);
  assert.deepEqual(shown("In project Aspen fix the build.", [aspen, cedar, DEPLOY]), [aspen]);
});
