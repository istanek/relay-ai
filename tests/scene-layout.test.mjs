import test from "node:test";
import assert from "node:assert/strict";
import { auditLayout } from "../lib/review/sceneLayout.ts";

const mark = (id, box, props) => ({
  id, box, kind: "other", material: "wood", color: "#704030", confidence: .9, ...props
});
const match = ({ id, box, material, color }, props) => ({ id, box, material, color, lost: [], ...props });
const facade = [
  mark("left-window", [.08,.24,.28,.48], { kind: "window", material: "glass", details: ["mullion", "arched lintel"] }),
  mark("right-window", [.68,.24,.88,.48], { kind: "window", material: "glass" }),
  mark("sign", [.06,.56,.32,.69], { label: "store sign" })
];
const [left, right, sign] = facade;
const good = facade.map(m => match(m));
const reason = (list, id) => list.find(issue => issue.id === id)?.reason ?? "";

test("separate thin posts cannot both borrow a single visible instance", () => {
  const refs = [mark("post-1",[.10,.25,.11,.70]),mark("post-2",[.13,.25,.14,.70])];
  const repeated = refs.map(m=>match(m,{box:[.115,.25,.125,.70]}));
  repeated[1].box[2] += .0005;
  const errors = auditLayout(refs,repeated,refs.map(m=>match(m)));
  assert.equal(errors.length,2);
  assert.ok(errors.every(e=>/same visible instance.*regression/.test(e.reason)));
  assert.deepEqual(auditLayout(refs,refs.map(m=>match(m))),[]);
});

test("weather permits finish changes on terrain but preserves its position and surrounding objects", () => {
  const lawn = mark("lawn",[.1,.7,.9,1],{kind:"terrain",color:"#48762e",material:"vegetation"});
  const snow = match(lawn,{color:"#fffefa",material:"unknown"});
  const prior = [match(lawn),match(sign)];
  assert.deepEqual(auditLayout([lawn,sign],[snow,match(sign,{color:"#ac7c6c"})],prior),[]);
  assert.equal(auditLayout([lawn,sign],[{...snow,box:null},match(sign,{material:"stone"})],prior).length,2);
});

test("scene layout preserves IDs under reordering, lighting changes and annotation jitter", () => {
  const view = facade.map(r => match(r, {
    color: "#855545", material: r.material.toUpperCase(), box: r.box.map((v, i) => v + (i < 2 ? .009 : -.009))
  })).reverse();
  const copy = structuredClone(view);
  assert.deepEqual(auditLayout(facade, view, good), []);
  assert.deepEqual(copy, view);
  assert.deepEqual(auditLayout([mark("sky", [0,0,1,.1], { color:"unknown", material:"unknown" })],
    [match(left, { id:"sky", box:[0,0,1,.1] })]), []);
});

test("incomplete or ambiguous inventories never pass an audit", () => {
  const issues = auditLayout(facade, [match(sign, { box:null }), match(left), match(left), match(left,{ id:"ghost" })]);
  assert.match(reason(issues, left.id), /Duplicate/);
  assert.match(reason(issues, right.id), /Missing/);
  assert.match(reason(issues, sign.id), /missing instance/);
  assert.match(reason(issues, "ghost"), /Unknown/);
  assert.match(reason(auditLayout([...facade, sign], good), sign.id), /Duplicate/);
  assert.match(reason(auditLayout(facade, good, good.slice(1)), left.id), /previous/);
  assert.ok(auditLayout([], []).length);
  for (const box of [[.5,.4,.3,.2], [.1,.4,.5], [0,0,NaN,1], [0,0,.2,1.1]]) {
    assert.match(reason(auditLayout([left], [match(left,{ box })]), left.id), /Invalid box/);
  }
  const many = Array.from({ length:49 }, (_, i) => ({ ...sign, id:"label-" + i }));
  assert.deepEqual(auditLayout(many.slice(1), many.slice(1).map(m => match(m))), []);
  assert.ok(auditLayout(many, many.map(m => match(m))).length);
});

test("facade audit reports incorrect window order and identifies a lost architectural detail", () => {
  const results = auditLayout(facade, [
    match(left, { box:right.box, lost:["arched lintel"] }),
    match(right, { box:left.box }),
    match(sign, { box:[.08,.04,.32,.18] })
  ]);
  assert.match(reason(results, left.id), /horizontal shift.*left\/right.*lost details 2/);
  assert.match(reason(results, right.id), /left\/right/);
  assert.match(reason(results, sign.id), /vertical shift.*up\/down/);
});

test("workshop audit catches wrong dimensions and finishes, including uncertain observations", () => {
  const lathe = mark("lathe",[.1,.2,.4,.8], { label:"lathe", material:"metal" });
  const result = auditLayout([lathe], [match(lathe, {
    color:"#21d1e6", material:"plastic", box:[.18,.4,.32,.6]
  })]);
  assert.match(result[0].reason, /width rescaled.*height rescaled.*color changed.*material changed/);
  const unsure = [{ ...lathe, confidence:.34 }];
  assert.match(auditLayout(unsure, [match(lathe, { color:"unknown", material:"unknown" })])[0].reason,
    /unverified color.*unverified material.*uncertain/);
  assert.match(auditLayout(unsure, [match(lathe,{ box:null })])[0].reason, /missing.*uncertain/);
});

test("a better average cannot conceal a local regression, even within the usual tolerance", () => {
  const prior = [match(left), match(right, { box:[.32,.08,.52,.32] }), match(sign, { box:null })];
  const next = [match(left, { box:[.105,.24,.305,.48] }), match(right), match(sign)];
  assert.deepEqual(auditLayout(facade,next), []);
  const issues = auditLayout(facade,next,prior);
  assert.equal(issues.length, 1);
  assert.match(reason(issues,left.id), /horizontal shift.*regression/);
  for (const patch of [{ material:"stone" }, { color:"#0ac7e3" }, { box:null }, { lost:["mullion"] }]) {
    const changed = [match(left,patch),match(right),match(sign)];
    assert.match(reason(auditLayout(facade,changed,prior),left.id), /regression/);
    assert.doesNotMatch(reason(auditLayout(facade,changed,changed),left.id), /regression/);
  }
});
