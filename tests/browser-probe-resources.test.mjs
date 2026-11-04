import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { browserProbeSource, assessBrowserAssertions } from '../electron/html-verifier-probe.js';

// Application probe, deterministic DOM/GL call counters. No renderer, GPU,
// provider, filesystem effects or desktop interaction are involved.
function fixture(assertions) {
  let time = 0;
  const calls = { state: 0, reads: 0, draws: 0 }, canvases = [];
  class Node { contains() { throw new Error('GL-only checks must not run containment hit tests'); } }
  class Element extends Node {
    constructor(id) { super(); this.id = id; this.parentElement = null; this.tagName = 'CANVAS'; }
    get clientWidth() { throw new Error('GL-only checks must not measure viewport width'); }
    get clientHeight() { throw new Error('GL-only checks must not measure viewport height'); }
    matches(selector) { return selector === 'canvas' || selector === `#${this.id}`; }
    getBoundingClientRect() { return { width: 64, height: 64 }; }
  }
  class GL {
    FRAMEBUFFER_BINDING = 1; CURRENT_PROGRAM = 2; LINK_STATUS = 3; RGBA = 4; UNSIGNED_BYTE = 5;
    drawingBufferWidth = 64; drawingBufferHeight = 64; pixels = 0; desired = 100; valid = true; clipped = false; framebuffer = null;
    getParameter(name) { calls.state++; return name === this.FRAMEBUFFER_BINDING ? this.framebuffer : this.valid ? {} : null; }
    getProgramParameter() { calls.state++; return true; }
    isContextLost() { calls.state++; return false; }
    readPixels(_x, _y, _w, _h, _format, _type, bytes) { calls.reads++; bytes.set([this.pixels, 50, 20, 255]); }
    getExtension() { return null; }
    drawArrays() { calls.draws++; if (this.valid && !this.clipped) this.pixels = this.desired; }
  }
  class Canvas extends Element { getContext() { return this.gl ??= new GL(); } }
  class Document { querySelectorAll(selector) { return canvases.filter(canvas => canvas.matches(selector)); } }
  const window = { WebGLRenderingContext: GL, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
  const original = { getContext: Canvas.prototype.getContext, drawArrays: GL.prototype.drawArrays };
  runInNewContext(browserProbeSource('observe', assertions), { window, document: new Document(), Document, Node, Element, HTMLElement: Element, HTMLCanvasElement: Canvas, HTMLImageElement: class {}, performance: { now: () => time } });
  return {
    calls, original, prototypes: { Canvas, GL }, setTime: value => { time = value; },
    canvas: id => { const canvas = new Canvas(id); canvases.push(canvas); const gl = canvas.getContext('webgl'); gl.canvas = canvas; return gl; },
    observe: (arm = false) => window.observe(assertions, arm),
  };
}
const assertion = (animated = false, selector = '#scene') => ({ assertion: 'webgl_rendered', selector, ...(animated ? { animated } : {}) });
const draws = (gl, count) => { for (let i = 0; i < count; i++) gl.drawArrays(4, 0, 3); };

test('DOM/image-only checks install no GL hooks or synchronization work', () => {
  const state = fixture([{ assertion: 'images_loaded', selector: 'img' }]);
  assert.equal(state.prototypes.Canvas.prototype.getContext, state.original.getContext);
  assert.equal(state.prototypes.GL.prototype.drawArrays, state.original.drawArrays);
  draws(state.canvas('scene'), 10_000);
  assert.equal(state.calls.reads, 0); assert.equal(state.calls.state, 0);
});

test('unrelated canvases perform no GL queries; static proof stops after one successful pair', () => {
  const state = fixture([assertion()]);
  draws(state.canvas('unrelated'), 10_000);
  assert.equal(state.calls.state, 0); assert.equal(state.calls.reads, 0);
  const gl = state.canvas('scene'); draws(gl, 10_000);
  assert.equal(state.calls.reads, 18); assert.equal(state.calls.state, 4);
  const observed = state.observe();
  assert.equal(assessBrowserAssertions([assertion()], observed, observed)[0].passed, true);
  state.setTime(60_000); draws(gl, 10_000);
  assert.equal(state.calls.reads, 18, 'elapsed time alone never rearms successful static proof');
});

test('animated proof rearms only once and preserves actual changed-pixel evidence', () => {
  const checks = [assertion(true)], state = fixture(checks), gl = state.canvas('scene');
  draws(gl, 10_000); state.setTime(250); const first = state.observe(true);
  assert.equal(state.calls.reads, 18);
  gl.desired = 200; state.setTime(300); draws(gl, 10_000); state.setTime(1000);
  const last = state.observe();
  assert.equal(assessBrowserAssertions(checks, first, last)[0].passed, true);
  assert.equal(state.calls.reads, 36); assert.equal(state.calls.state, 8);
  state.observe(true); state.setTime(60_000); draws(gl, 10_000);
  assert.equal(state.calls.reads, 36, 'a repeated observer read cannot rearm a third epoch');
});

for (const failure of ['clipped', 'invalid', 'offscreen']) test(`${failure} initial pass can be followed by a genuine draw in the same frame`, () => {
  const state = fixture([assertion()]), gl = state.canvas('scene');
  if (failure === 'clipped') gl.clipped = true; else if (failure === 'invalid') gl.valid = false; else gl.framebuffer = {};
  draws(gl, 1); gl.clipped = false; gl.valid = true; gl.framebuffer = null; gl.pixels = 0; draws(gl, 10_000);
  const observed = state.observe();
  assert.equal(assessBrowserAssertions([assertion()], observed, observed)[0].passed, true);
  assert.equal(observed[0].elements[0].samplingAttempts, 2);
  assert.ok(state.calls.reads <= 36);
});

test('a context created before its canvas gets the requested selector is observed on later draws', () => {
  const state = fixture([assertion()]), gl = state.canvas('not-yet-selected');
  draws(gl, 5); assert.equal(state.calls.state, 0);
  gl.canvas.id = 'scene'; gl.desired = 200; draws(gl, 1);
  const observed = state.observe();
  assert.equal(assessBrowserAssertions([assertion()], observed, observed)[0].passed, true);
  assert.equal(state.calls.reads, 18);
});

test('invalid/clipped draws and many contexts cannot exceed the page synchronization budget', () => {
  const state = fixture([assertion(true, 'canvas')]);
  for (let i = 0; i < 80; i++) {
    const gl = state.canvas(String(i)); gl.clipped = true;
    draws(gl, 20); state.setTime(i * 300 + 300); draws(gl, 20);
  }
  const observed = state.observe(true); state.setTime(100_000);
  for (let i = 0; i < 20; i++) draws(state.canvas(`later${i}`), 100);
  const last = state.observe();
  assert.equal(last[0].resources.synchronizationAttempts, 64);
  assert.ok(state.calls.reads <= 64 * 18);
  assert.equal(assessBrowserAssertions([assertion(true, 'canvas')], observed, last)[0].passed, false);
});
