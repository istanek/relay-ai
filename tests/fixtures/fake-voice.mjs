/**
 * A text-to-speech provider that cannot speak. It takes the two paths the real ones take, reads the text, and writes
 * a WAV whose audio is the text itself - so a test can assert what the provider was handed without owning a voice.
 *
 *   node tests/fixtures/fake-voice.mjs --in {text_path} --out {output_path} --voice {voice}
 */
import { readFileSync, writeFileSync } from "node:fs";

const argument = name => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : "";
};
const read = argument("--in"), write = argument("--out"), voice = argument("--voice");
if (!read || !write) { console.error("fake-voice: --in and --out are required"); process.exit(2); }
if (process.argv.includes("--fail")) { console.error("fake-voice: asked to fail"); process.exit(3); }

const said = Buffer.from(`${voice ? `[${voice}] ` : ""}${readFileSync(read, "utf8")}`, "utf8");
if (process.argv.includes("--empty")) { writeFileSync(write, ""); process.exit(0); }

const header = Buffer.alloc(44);
header.write("RIFF", 0, "latin1"); header.writeUInt32LE(36 + said.length, 4); header.write("WAVE", 8, "latin1");
header.write("fmt ", 12, "latin1"); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
header.write("data", 36, "latin1"); header.writeUInt32LE(said.length, 40);
writeFileSync(write, Buffer.concat([header, said]));
