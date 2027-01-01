// Accept a partial review only after a new scene, render and complete assessment.
import {isDeepStrictEqual as same} from "node:util";
import {assess,reviewPhoto,reviewBudget} from "../skills/relay-blender/photo_workflow.mjs";
export const selection=/^v(?:[0-9]|1[0-2])(?:-partial(?:-retry)?)?(?:-camera)?(?:-objects)?(?:-(?:soft-)?fit)?$/;
const byId=parts=>new Map(parts.map(p=>[p.id,p]));
const edges=["parent","like","on"];

// Local preparation may fail before the provider receives a request. Such a
// round has no answer to replay and cannot justify selecting another draft.
export function failedBeforeDispatch(result,row){
 const prior=row.round===1?"v0":result.history[row.round-2]?.selected;
 const reason=row.reasons?.[0];
 return Boolean(result.optimization && row.round<=result.optimization.limit && row.accept===false &&
  !row.candidate && !row.full && !row.partial && !row.edits && !row.unchanged && !row.incomplete &&
  "v"+row.reviewed===prior && row.selected===prior && typeof reason==="string" && reason &&
  result.warnings?.some(w=>w.round===row.round && w.error===reason));
}

// Estimate the cause of an indirect loss from first-hit mesh labels. Build-local
// numeric indices and object ordinals may both change between the two drafts.
function occluders(before,after,refs,changed){
 const a=before.visibility,b=after.visibility;
 if(!a||!b||a.width!==b.width||a.height!==b.height||a.cells.length!==b.cells.length)return [];
 const owners=scene=>new Map(Object.entries(scene.geometry.parts).map(([id,prefix])=>[prefix,id]));
 const old=owners(before),owner=owners(after);
 const result=[];
 for(const ref of refs){
  const prev=new Set(before.geometry.refs?.[ref]),next=new Set(after.geometry.refs?.[ref]);
  // An unchanged background object can also grow beyond its observed box
  // when a foreground piece moves away. Attribute that to the previous
  // first hit. Newly visible samples inside the target are desirable.
  const box=before.alignment.rows.find(r=>r.id===ref)?.box;
  const counts=new Map(),exposed=new Map();
  let lost=0,revealed=0;
  for(let i=0;i<a.cells.length;i++){
   const first=a.labels[a.cells[i]],hit=b.labels[b.cells[i]];
   if(prev.has(first)){
    if(next.has(hit))continue;
    lost++;
    const id=owner.get(hit);
    if(id&&changed.has(id))counts.set(id,(counts.get(id)??0)+1);
   }else if(box&&prev.size&&next.has(hit)){
    const x=(i%a.width+.5)/a.width,y=(Math.floor(i/a.width)+.5)/a.height;
    if(x>=box[0]&&y>=box[1]&&x<=box[2]&&y<=box[3])continue;
    revealed++;
    const id=old.get(first);
    if(id&&changed.has(id))exposed.set(id,(exposed.get(id)??0)+1);
   }
  }
  for(const [id,n] of counts)if(n>=Math.max(5,lost*.20))result.push({ref,id,cells:n,lost});
  for(const [id,n] of exposed)if(n>=Math.max(5,revealed*.20))result.push({ref,id,cells:n,revealed});
 }
 return result;
}

export function isolate(before,after,decision){
 const seed=before.draft, proposal=after.draft;
 const old=byId(seed.parts), next=byId(proposal.parts);
 const bad=new Set(), children=new Map(),parents=new Map(),refs=new Set();
 const changed=new Set(proposal.parts.filter(p=>!same(old.get(p.id),p)).map(p=>p.id));
 for(const issue of decision.reasons){
  if(issue.startsWith("Lost alignment of "))refs.add(issue.slice("Lost alignment of ".length));
  const loss=issue.match(/^Lost (?:support for|part) ([\w-]+)$/);
  if(loss)bad.add(loss[1]);
 }
 const warnings=scene=>new Set(scene.geometry.warnings.map(w=>scene.draft.parts[w.index]?.id));
 const prior=warnings(before);
 for(const id of warnings(after))if(id&&!prior.has(id))bad.add(id);
 const existing=new Set(before.alignment.physical?.issues);
 for(const issue of after.alignment.physical?.issues??[]){
  if(existing.has(issue))continue;
  const pair=issue.match(/^([\w-]+) and ([\w-]+) may intersect$/);
  for(const id of pair?pair.slice(1):[issue.split(" ")[0]])if(next.has(id))bad.add(id);
 }
 const covered=occluders(before,after,refs,changed);
 for(const {id} of covered)bad.add(id);
 // An unchanged parent cannot propagate a rollback to unrelated siblings.
 // Follow both old and new dependencies so that a reparented object stays valid.
 const neighbors=(links,id)=>{if(!links.has(id))links.set(id,new Set());return links.get(id)};
 for(const part of [...seed.parts,...proposal.parts]){
  if(refs.has(part.ref))bad.add(part.id);
  for(const key of edges){
   const parent=part[key];
   if(!next.has(parent))continue;
   neighbors(parents,part.id).add(parent);
   neighbors(children,parent).add(part.id);
  }
 }
 const ancestors=new Set(bad);
 for(const id of ancestors)for(const peer of parents.get(id)??[])ancestors.add(peer);
 for(const id of ancestors)if(changed.has(id))bad.add(id);
 for(const id of bad)for(const peer of children.get(id)??[])bad.add(peer);
 const reverted=[...changed].filter(id=>bad.has(id)),kept=[...changed].filter(id=>!bad.has(id));
 if(!reverted.length||!kept.length)return null;
 const parts=proposal.parts.map(p=>bad.has(p.id)?old.get(p.id):p).filter(Boolean);
 // Do not let a global reframe move restored pieces. Keep the material edits.
 const draft={...proposal,parts};
 if(seed.room){
  draft.room={...proposal.room};
  for(const k of ["distance","cameraX"]){
   if(Object.hasOwn(seed.room,k))draft.room[k]=seed.room[k];else delete draft.room[k];
  }
 }
 return {draft,kept,reverted,covered};
}

const summary=scene=>({candidate:"v"+scene.index,mean:scene.alignment.mean,
 colorError:scene.alignment.pixels.colorError,edgeError:scene.alignment.pixels.edgeError,
 secondary:scene.alignment.secondary?.pixels});
function progress(previous,next){
 const a=previous.alignment,b=next.alignment;
 const better=(x,y)=>x&&y&&x.colorError+x.edgeError-y.colorError-y.edgeError>=.004;
 return b.mean-a.mean>=.005||better(a.pixels,b.pixels)||better(a.secondary?.pixels,b.secondary?.pixels)||
  (!a.secondary&&!!b.secondary)||next.geometry.warnings.length<previous.geometry.warnings.length||
  b.physical?.issueCount<a.physical?.issueCount||
  (next.geometry.residualWarnings?.length??0)<(previous.geometry.residualWarnings?.length??0);
}

export async function revise({initial,features,ask,compile,rounds,deadline,width,modelMs,record=()=>{}}){
 let best=initial,stall=0,stopReason="round limit",lastIssues=[];
 const history=[],warnings=[],seen=[initial.draft];
 for(let i=1;i<=rounds;i++){
  const now=Date.now();
  const budget=reviewBudget(deadline,now,best.compileMs,best.previewMs,width,modelMs);
  if(!budget.start){
   stopReason="render reserve";
   warnings.push({round:i,error:"Skipped remaining revisions to reserve time for final rendering"});
   break;
  }
  const item={round:i,reviewed:best.index,accept:false};
  try{
   const reviewer=(label,prompt,images)=>ask(label,prompt,images,budget.respondBy,
    {alignment:best.alignment,round:i,draftHash:best.geometry.draft});
   const revision=await reviewPhoto(features,best.draft,best.geometry,best.alignment,reviewer,best.renders,i,history.at(-1));
   modelMs=Date.now()-now;
   lastIssues=item.issues=revision.issues;
   if(same(best.draft,revision.draft)){
    item.unchanged=true;
    stopReason="no edits";
   }else if(seen.some(draft=>same(draft,revision.draft))){
    item.reasons=["Repeated proposal"];
    stall++;
   }else{
    seen.push(revision.draft);
    let next=await compile(revision.draft,i,budget.compileBy);
    let decision=assess(best,next);
    Object.assign(item,summary(next),decision);
    // Restoring one foreground group may expose a second conflict. Reduce
    // the set once more, never reintroducing a previously rejected change.
    for(const suffix of ["-partial","-partial-retry"]){
     if(decision.accept||budget.compileBy-Date.now()<=next.compileMs*1.35)break;
     const partial=isolate(best,next,decision);
     if(!partial||seen.some(draft=>same(draft,partial.draft)))break;
     const {draft,...edits}=partial;
     seen.push(draft);
     if(!item.full){
      item.full={...summary(next),...decision};
      item.edits=edits;
     }else{
      item.partial={...summary(next),...decision,edits:item.edits};
      item.edits={kept:edits.kept,reverted:[...item.edits.reverted,...edits.reverted],
       covered:[...item.edits.covered,...edits.covered]};
     }
     next=await compile(draft,i+suffix,budget.compileBy);
     decision=assess(best,next);
     Object.assign(item,summary(next),decision);
    }
    stall=decision.accept&&progress(best,next)?0:stall+1;
    if(decision.accept)best=next;
   }
  }catch(error){
   if(error.code==="INCOMPLETE_PHOTO_REVIEW")item.incomplete=true;
   item.reasons=[String(error.message).slice(0,250)];
   warnings.push({round:i,error:item.reasons[0]});
   if(item.reasons[0]==="Replay diverged from the reviewed draft")stopReason="archive exhausted";
   stall++;
  }
  item.selected="v"+best.index;
  history.push(item);
  record(item);
  if(item.unchanged||stopReason==="archive exhausted")break;
  if(stall>=2){stopReason="two rounds without material improvement";break}
 }
 return {best,history,warnings,lastIssues,optimization:{limit:rounds,completed:history.length,stopReason}};
}
