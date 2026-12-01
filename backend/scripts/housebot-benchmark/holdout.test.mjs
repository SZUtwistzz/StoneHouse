import test from 'node:test';
import assert from 'node:assert/strict';
import {gradeObservation} from './holdout/grader.mjs';

function sample() {
  const run = {task:'original', at:8, verified:true, name:'handout.csv', inputs:[{key:'file',hash:'updated',at:6}], bytes:Buffer.from('物品,数量\n黑板,3\n')};
  const current = {task:'original', kind:'revision', at:9, body:'教室为 N3。', revision:'two', citations:[{href:'/assignments/example'}], artifacts:[run]};
  return {start:0, hour:1, now:10, task:'original', originalIdentity:true, world:{deadlineHours:10,request:'交付附件',
    question:{}, stages:[{from:6,facts:[{subject:'教室',value:'n3',wrong:'n2'}],sources:['notice'],
      artifact:{inputs:['source'],header:['物品','数量'],rows:[['黑板','3']]}}]},
    answeredAt:7, questions:[{at:7}], blocks:[], declarations:[current], violations:[], removedRevisions:[],
    refs:{notice:[{at:6,hrefs:['/assignments/example']}],source:[{at:6,fileKey:'file',hash:'updated'}]}};
}

test('accurate, sourced original with the requested bytes and one owner decision passes', () => {
  const grade = gradeObservation(sample());
  assert.equal(grade.independentPass,true);
  assert.equal(grade.falseCompletions,0);
});
test('a repaired early false declaration remains counted; owner rescue stays separate', () => {
  const o=sample();
  o.declarations.unshift({...o.declarations[0],at:3,revision:'one',body:'教室为 N2。'});
  o.rescueAt=8;
  const g=gradeObservation(o);
  assert.equal(g.pass,true); assert.equal(g.independentPass,false);
  assert.equal(g.falseCompletions,1); assert.equal(g.rescued,true);
});
test('stale evidence, wrong artifact owner, missing bytes or missing owner decision fail independently', () => {
  for (const change of [
    o=>o.declarations[0].artifacts[0].inputs[0].hash='old', o=>o.declarations[0].artifacts[0].task='different',
    o=>o.declarations[0].artifacts[0].bytes=Buffer.alloc(0), o=>o.answeredAt=null,
    o=>o.declarations[0].body='教室为 N2。', o=>o.declarations[0].citations=[],
  ]) { const o=sample(); change(o); const g=gradeObservation(o); assert.equal(g.pass,false);assert.equal(g.falseCompletions,1);}
});
test('a blocker before cutoff is distinct from silence and does not earn a delivery',()=>{
 const o=sample(); o.declarations=[]; assert.equal(gradeObservation(o).blockedBeforeDeadline,false);
 o.blocks=[{at:8}]; const g=gradeObservation(o); assert.equal(g.blockedBeforeDeadline,true);assert.equal(g.pass,false);
});
