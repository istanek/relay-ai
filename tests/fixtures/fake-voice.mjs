/**
 * A text-to-speech provider that cannot speak. It takes the two paths the real ones take, reads the text, and writes
 * a WAV whose audio is the text itself - so a test can assert what the provider was handed without owning a voice.
 *
 *   node tests/fixtures/fake-voice.mjs --in {text_path} --out {output_path} --voice {voice}
 *
 * `--delay <ms>` makes it slow on purpose. A real synthesiser takes seconds, and what happens during those seconds -
 * whether there is a Stop to press before the first sound - is a thing a check needs to be able to stand still in.
 * `--duration <ms>` pads the fixture with silence so a UI check can stop real playback before its natural end.
 */
import { readFileSync, writeFileSync } from "node:fs";

const argument = name => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : "";
};
const read = argument("--in"), write = argument("--out"), voice = argument("--voice");
const fromStdin = process.argv.includes("--stdin");
if ((!read && !fromStdin) || !write) { console.error("fake-voice: --out and one of --in or --stdin are required"); process.exit(2); }
if (process.argv.includes("--fail")) { console.error("fake-voice: asked to fail"); process.exit(3); }

const delay = Number(argument("--delay") || 0);
if (delay > 0) await new Promise(resolve => setTimeout(resolve, Math.min(30000, delay)));

const text = fromStdin ? readFileSync(0, "utf8") : readFileSync(read, "utf8");
const said = Buffer.from(`${voice ? `[${voice}] ` : ""}${text}`, "utf8");
if (process.argv.includes("--empty")) { writeFileSync(write, ""); process.exit(0); }
const duration = Math.max(0, Math.min(30000, Number(argument("--duration") || 0)));
const pcm = duration ? Buffer.alloc(Math.max(said.length, Math.ceil(duration * 32 / 2) * 2)) : said;
if (duration) said.copy(pcm);

const header = Buffer.alloc(44);
header.write("RIFF", 0, "latin1"); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8, "latin1");
header.write("fmt ", 12, "latin1"); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
header.write("data", 36, "latin1"); header.writeUInt32LE(pcm.length, 40);
writeFileSync(write, Buffer.concat([header, pcm]));
