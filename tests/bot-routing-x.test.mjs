import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { suggestBot } from "../lib/team/botRouting.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env };
let workspace;
afterEach(() => {
  closeDb(); workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function fixture() {
  workspace = tempWorkspace();
  useProvider("http://127.0.0.1:1/v1", { SPARK_AGENT_HOME: join(workspace.path, "agent"), AGENT_WORKSPACE: workspace.path });
  saveBot({ ...getBot("researcher"), name: "X Specialist", description: "Research and source checking on X.com / Twitter", instructions: "Research X Search sources and evidence." });
  saveBot({ ...getBot("coder"), name: "General Researcher", description: "Research and source checking", instructions: "Research primary sources and evidence." });
}

test("explicit X research resolves a generic research tie and explains the specialty", () => {
  fixture();
  for (const message of ["Find latest AI news on X.com", "Research model releases on Twitter", "Hledej novinky o AI na X", "Udělej mi rešerši na X.com"]) {
    const suggestion = suggestBot({ botId: "spark", message });
    assert.equal(suggestion?.bot.id, "researcher");
    assert.match(suggestion.reason, /X\.com and Twitter/);
  }
});

test("a generic current researcher offers the X specialist while the current X specialist keeps its task", () => {
  fixture();
  assert.equal(suggestBot({ botId: "coder", message: "Find latest AI news on X.com" })?.bot.id, "researcher");
  assert.equal(suggestBot({ botId: "researcher", message: "Find latest AI news on X.com" }), null);
});

test("generic research, unrelated X text and tied X specialists do not force a transfer", () => {
  fixture();
  assert.equal(suggestBot({ botId: "spark", message: "Find latest AI news" }), null);
  assert.equal(suggestBot({ botId: "coder", message: "Research primary sources" }), null);
  assert.equal(suggestBot({ botId: "spark", message: "Explain the equation x + 1 = 3" }), null);
  saveBot({ ...getBot("coder"), description: "Research on Twitter", instructions: "Research X.com sources and evidence." });
  assert.equal(suggestBot({ botId: "spark", message: "Find latest AI news on X.com" }), null);
});

test("X preference respects the permitted team roster", () => {
  fixture();
  saveBot({ ...getBot(), teammates: ["coder"] });
  assert.equal(suggestBot({ botId: "spark", message: "Find latest AI news on X.com" })?.bot.id, "coder");
});

test("explicit HTML, website and app requests select the coder while its own tasks stay with it", () => {
  fixture();
  saveBot({ ...getBot("coder"), description: "Implementation, debugging and technical design.", instructions: "Be a practical engineering partner." });
  for (const message of ["Build a single-file HTML music visualizer", "Create a website", "Create an app", "Vytvoř webovou aplikaci"]) {
    assert.equal(suggestBot({ botId: "spark", message })?.bot.id, "coder");
    assert.equal(suggestBot({ botId: "coder", message }), null);
  }
  assert.equal(suggestBot({ botId: "spark", message: "Create a website and generate a poster image" }), null, "Multi-domain work stays with the coordinator");
});

test("the ordinary Czech request to make a picture selects an image specialist", () => {
  fixture();
  saveBot({ ...getBot("researcher"), description: "Illustration, graphic design and image generation.", instructions: "Create images and artwork." });
  assert.equal(suggestBot({ botId: "spark", message: "Udělej obrázek vesmírné lodi" })?.bot.id, "researcher");
  assert.equal(suggestBot({ botId: "researcher", message: "Udělej obrázek vesmírné lodi" }), null);
});
