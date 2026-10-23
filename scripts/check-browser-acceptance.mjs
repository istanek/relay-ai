// Real Electron/Chromium + software WebGL, local fixtures only. No provider calls or personal profiles.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { launchFolder, tempWorkspace } from '../tests/helpers.mjs';
const root = resolve(fileURLToPath(new URL('..', import.meta.url))), require = createRequire(import.meta.url);
const owned = tempWorkspace(), profile = join(owned.path, 'profile'), workspace = join(owned.path, 'workspace');
mkdirSync(workspace); mkdirSync(profile);
const proofPath = resolve(process.argv.find(value => value.startsWith('--proof='))?.slice(8) || join(root, 'tests/.tmp/browser-acceptance-proof.json'));
const recordedPath = process.argv.find(value => value.startsWith('--recorded-html='))?.slice('--recorded-html='.length);
const recordedOnly = process.argv.includes('--recorded-only');
assert.ok(!recordedOnly || recordedPath, 'recorded-only requires an explicit recorded HTML path');
const renderer = process.argv.find(value => value.startsWith('--renderer='))?.slice('--renderer='.length) || 'swiftshader';
assert.ok(['native', 'swiftshader'].includes(renderer), 'renderer must be native or swiftshader');
const proof = { scope: 'Actual isolated Electron/Chromium with local fixtures; no model/provider calls or page input', renderer, platform: process.platform, arch: process.arch, checks: {}, passed: false };
const shaders = `const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl'); if(!gl)throw Error('WebGL unavailable');
const compile=(type,src)=>{const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;};
const program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'));
gl.attachShader(program,compile(gl.FRAGMENT_SHADER,'precision mediump float;uniform float tone;void main(){gl_FragColor=vec4(tone,.2,.4,1.);}'));gl.linkProgram(program);gl.useProgram(program);
const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
const p=gl.getAttribLocation(program,'p');gl.enableVertexAttribArray(p);gl.vertexAttribPointer(p,2,gl.FLOAT,false,0,0);const tone=gl.getUniformLocation(program,'tone');
function draw(t){gl.uniform1f(tone,t);gl.drawArrays(gl.TRIANGLES,0,3);}`;
const canvasPage = code => `<!doctype html><style>canvas{width:200px;height:200px}</style><canvas id="scene" width="64" height="64"></canvas><script>${code}</script>`;
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const fixtures = {
  'plain.html': '<!doctype html><h1>Ordinary page</h1>',
  'images.html': `<!doctype html><img width="40" height="40" src="${image}"><img width="40" height="40" src="${image}">`,
  'hidden.html': `<!doctype html><img style="display:none" src="${image}">`,
  'words.html': canvasPage('/* WebGL, ink, bg-canvas: text proves no drawing. */'),
  'css.html': canvasPage(`const c=document.querySelector('canvas'); c.style.animation='move 1s infinite'; c.getContext('2d').fillRect(0,0,64,64);`)+ '<style>@keyframes move{to{transform:translateX(40px)}}</style>',
  'static.html': canvasPage(shaders + 'draw(.8);'),
  'clipped.html': canvasPage(shaders.replace('[-1,-1,3,-1,-1,3]', '[4,4,5,4,4,5]') + 'gl.clearColor(.8,.2,.4,1);gl.clear(gl.COLOR_BUFFER_BIT);draw(.8);'),
  'static-css.html': canvasPage(shaders + `draw(.8);canvas.style.animation='move 1s infinite';`) + '<style>@keyframes move{to{transform:translateX(40px)}}</style>',
  'animated.html': canvasPage(shaders + 'function animate(t){draw((Math.sin(t/700)+1)/2);requestAnimationFrame(animate)}requestAnimationFrame(animate);'),
  'late-selector.html': canvasPage(shaders.replace("const canvas=document.querySelector('canvas')", "const canvas=document.createElement('canvas')") + 'canvas.width=64;canvas.height=64;canvas.id="late";document.body.append(canvas);draw(.8);'),
  'timeout.html': '<!doctype html><script>while(true){}</script>',
};
for (const [name, text] of Object.entries(fixtures)) writeFileSync(join(workspace, name), text);
if (recordedPath) {
  const bytes = readFileSync(resolve(recordedPath));
  assert.ok(bytes.length <= 2 * 1024 * 1024, 'recorded HTML must fit the verifier limit');
  writeFileSync(join(workspace, 'recorded-incident.html'), bytes);
  proof.recorded = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, copiedHtmlOnly: true };
}
proof.fixtureHashes = Object.fromEntries(Object.keys(fixtures).map(name => [name, createHash('sha256').update(readFileSync(join(workspace, name))).digest('hex')]));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)$/i.test(key)));
env.SPARK_BROWSER_ACCEPTANCE_PROFILE = profile;
env.SPARK_BROWSER_ACCEPTANCE_RENDERER = renderer;
let app;
try {
  console.log('Launching owned Electron browser verifier');
  app = await _electron.launch({ executablePath: require('electron'), args: [join(root, 'scripts/browser-acceptance-shell.cjs')], cwd: launchFolder(profile), env, timeout: 30000 });
  await app.firstWindow();
  proof.runtime = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }));
  const verify = (file, assertions = []) => app.evaluate(async (_electron, input) => globalThis.__sparkChatVerifyHtml(input), { root: workspace, file, assertions });
  const gl = { assertion: 'webgl_rendered', selector: '#scene' }, images = { assertion: 'images_loaded', selector: 'img', minCount: 2 };
  for (const [name, file, assertions, expected] of recordedOnly ? [] : [
    ['ordinary', 'plain.html', [], true], ['images', 'images.html', [images], true], ['hiddenImage', 'hidden.html', [{ ...images, minCount: 1 }], false],
    ['wordsOnly', 'words.html', [gl], false], ['cssOnly', 'css.html', [gl], false], ['clippedDraw', 'clipped.html', [gl], false], ['staticDraw', 'static.html', [gl], true],
    ['cssIsNotGlAnimation', 'static-css.html', [{ ...gl, animated: true }], false], ['realGlAnimation', 'animated.html', [{ ...gl, animated: true }], true],
    ['lateSelector', 'late-selector.html', [{ ...gl, selector: '#late' }], true],
  ]) { console.log(`Checking ${name}`); const result = await verify(file, assertions); proof.checks[name] = result; assert.equal(result.passed, expected, `${name}: ${JSON.stringify(result)}`); }
  if (!recordedOnly) {
    assert.equal(proof.checks.images.assertions[0].resources.readPixels, 0, 'image-only checks do not sample GL');
    assert.ok(proof.checks.staticDraw.assertions[0].resources.readPixels <= 36, 'static shader readback stays bounded');
    assert.ok(proof.checks.realGlAnimation.assertions[0].resources.readPixels <= 72, 'animation readback stays bounded');
  }
  if (recordedPath) {
    console.log('Checking explicitly supplied recorded HTML once');
    const result = await verify('recorded-incident.html', [{ ...gl, selector: 'canvas' }]);
    proof.checks.recorded = result;
    assert.equal(result.passed, true, `Recorded HTML: ${JSON.stringify(result)}`);
    assert.equal(result.externalRequests.length, 0, 'recorded fixture is self-contained');
    assert.ok(result.assertions[0].resources.synchronizationAttempts <= 4, 'one recorded canvas has at most four initial attempts');
    assert.equal(createHash('sha256').update(readFileSync(resolve(recordedPath))).digest('hex'), proof.recorded.sha256, 'original incident file remains unchanged');
  }
  if (!recordedOnly) proof.checks.stop = await app.evaluate(async (_electron, root) => {
    const controller = new AbortController(), started = Date.now();
    const timer = setTimeout(() => controller.abort(new Error('Owned verifier Stop')), 100);
    try { await globalThis.__sparkChatVerifyHtml({ root, file: 'timeout.html', assertions: [{ assertion: 'visible', selector: 'canvas' }] }, controller.signal); return { stopped: false }; }
    catch (error) { return { stopped: error.message === 'Owned verifier Stop', elapsedMs: Date.now() - started }; }
    finally { clearTimeout(timer); }
  }, workspace);
  if (!recordedOnly) assert.equal(proof.checks.stop.stopped, true);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'every verifier window is cleaned up');
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally { mkdirSync(resolve(proofPath, '..'), { recursive: true }); writeFileSync(proofPath, JSON.stringify(proof, null, 2)+'\n'); await app?.close(); }
console.log(JSON.stringify({ passed: proof.passed, proof: proofPath, error: proof.error, checks: Object.keys(proof.checks) }));
