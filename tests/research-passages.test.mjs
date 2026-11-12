import test from "node:test";
import assert from "node:assert/strict";
import { sourcePassage, SOURCE_PASSAGE_SEPARATOR as marker } from "../lib/review/researchPassages.ts";

const gap = () => "Unrelated historical metadata without technical facts. ".repeat(100);
function exactOrderedSlices(source, result, limit) {
  assert.ok(result.length <= limit, `${result.length} exceeds ${limit}`);
  const parts = result.split(marker); assert.ok(parts.length <= 3);
  let position = 0;
  for (const part of parts) {
    assert.ok(part.length > 0);
    const at = source.indexOf(part, position); assert.ok(at >= position, "Every window is an unchanged, ordered source substring.");
    position = at + part.length;
    assert.doesNotMatch(part, /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  }
  return parts;
}

test("short source text is returned unchanged; invalid and zero budgets return no fabricated passage", () => {
  const source = "Text with\noriginal   whitespace, naïve café and 😀.";
  assert.equal(sourcePassage(source, "irrelevant", source.length), source);
  for (const limit of [0, -10, NaN, Infinity]) assert.equal(sourcePassage(source, "Text", limit), "");
});

test("an exact filename outranks repeated generic release JSON metadata and keeps nearby qualification", () => {
  const metadata = '{"name":"ollama-windows-amd64.zip","label":"Windows download release version"}\n'.repeat(200);
  const fact = '"name":"ollama-windows-arm64.zip", "notes":"ARM64 CPU only; it does not enable CUDA or GPU acceleration."';
  const source = metadata + "\n" + fact + "\n" + gap();
  const result = sourcePassage(source, "Ollama Windows download release version contains ollama-windows-arm64.zip with ARM64 CPU and CUDA.", 750);
  assert.match(result, /ollama-windows-arm64\.zip/); assert.match(result, /does not enable CUDA/);
  assert.equal(exactOrderedSlices(source, result, 750).length, 1);
});

test("three distant technical facts get three substantial windows in original order", () => {
  const facts = ["Package alpha-arm64.zip is CPU only.", "Version v2.17 requires Windows 11.", "The option --no-cache disables stored results unless explicitly overridden."];
  const source = gap() + facts[0] + gap() + facts[1] + gap() + facts[2] + gap();
  const result = sourcePassage(source, "alpha-arm64.zip runs on v2.17 with `--no-cache`.", 1800);
  for (const fact of facts) assert.ok(result.includes(fact));
  const parts = exactOrderedSlices(source, result, 1800); assert.equal(parts.length, 3);
  assert.ok(parts.every(part => part.length >= 450));
});

test("technical identifiers and versions do not match longer names, including with Unicode before the true match", () => {
  const wrong = "Model qwen3.60 uses v1.20 with --cache. ".repeat(250);
  const fact = "😀 Žluťoučký: qwen3.6 uses v1.2 with --no-cache; it does not support GPU unless a separate plugin is installed.";
  const source = wrong + gap() + fact + gap();
  const result = sourcePassage(source, 'qwen3.6 v1.2 "--no-cache" supports GPU.', 750);
  assert.ok(result.includes(fact)); exactOrderedSlices(source, result, 750);
});

test("an exact quoted phrase keeps original negation and surrounding conditions", () => {
  const fact = "Before enabling accelerated mode, check the driver. The system does not support \"fast inference\" unless the optional driver is installed. This is experimental.";
  const source = gap() + fact + gap();
  const result = sourcePassage(source, 'The system supports "fast inference".', 600);
  assert.ok(result.includes(fact)); exactOrderedSlices(source, result, 600);
});

test("sentence-ending dots allow exact anchors without accepting longer versions or backup filenames", () => {
  const wrong = "Version v1.20 has alpha-arm64.zip.bak among the metadata. ".repeat(200);
  const fact = "The actual version is v1.2. Download alpha-arm64.zip. It does not support GPU acceleration.";
  const source = wrong + gap() + fact + gap();
  const result = sourcePassage(source, "v1.2 alpha-arm64.zip", 600);
  assert.ok(result.includes(fact)); exactOrderedSlices(source, result, 600);
  const terminal = wrong + gap() + "The correct version is v1.2.";
  assert.ok(sourcePassage(terminal, "v1.2", 500).endsWith("The correct version is v1.2."));
});

test("unquoted command switches and C++ retain their significant punctuation", () => {
  const wrong = "C compiler cache configuration --cache is enabled. ".repeat(200);
  const fact = "C++ requires --no-cache for this fixture; it does not share the C compiler cache.";
  const source = wrong + gap() + fact + gap();
  const result = sourcePassage(source, "C++ uses --no-cache.", 600);
  assert.ok(result.includes(fact)); exactOrderedSlices(source, result, 600);
});

test("overlapping windows merge without duplicated source text or changing source order", () => {
  const near = "alpha-arm64.zip " + "Plain context. ".repeat(18) + "beta-arm64.zip";
  const far = "gamma-arm64.zip requires a separate driver.";
  const source = gap() + near + gap() + far + gap();
  const result = sourcePassage(source, "alpha-arm64.zip beta-arm64.zip gamma-arm64.zip", 1500);
  for (const name of ["alpha-arm64.zip", "beta-arm64.zip", "gamma-arm64.zip"]) assert.ok(result.includes(name));
  assert.equal(exactOrderedSlices(source, result, 1500).length, 2);
});

test("Unicode boundaries and separators stay inside every small and multi-window budget", () => {
  const source = "😀".repeat(800) + "alpha-arm64.zip" + "🦊".repeat(800) + "beta-arm64.zip" + "🌍".repeat(800) + "gamma-arm64.zip" + "😀".repeat(800);
  for (const limit of [1, 2, 3, 24, 25, 449, 450, 750, 925, 1400, 1401, 1402, 1500, 1800]) {
    const result = sourcePassage(source, "alpha-arm64.zip beta-arm64.zip gamma-arm64.zip", limit);
    if (result) exactOrderedSlices(source, result, limit);
    else assert.ok(limit < 2);
  }
});

test("no lexical anchor keeps a bounded original prefix without pretending a relevant passage was found", () => {
  const source = "Unrelated source introduction. 😀 ".repeat(100);
  const result = sourcePassage(source, "qwen3.6 --no-cache package-arm64.zip", 500);
  assert.ok(source.startsWith(result)); assert.equal(exactOrderedSlices(source, result, 500).length, 1);
});
