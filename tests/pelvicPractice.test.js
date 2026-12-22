import {describe,test,expect} from 'vitest';
import {buildPelvicPracticePlan as build,normalisePelvicPracticePlan as normalise,practiceSeconds,dailyPracticeItems,latestPracticeFeedback} from '../src/pelvicPractice.js';
import {generatePlans,retainPlans} from '../src/programmeGenerate.js';
const base={date:'2026-10-13',profile:'standard'};
describe('small prescribed pelvic practice',()=>{
 test.each(['','tight','standard'])('always includes breathing and no automatic strength: %s',profile=>{
  const p=build({...base,profile});expect(p.steps[0].id).toBe('breathing');expect(p.steps).toHaveLength(2);expect(practiceSeconds(p)).toBe(165);
  expect(p.steps.every(x=>![0,3].includes(x.index))).toBe(true);
 });
 test('unscreened and tension-flagged members get release guidance',()=>{expect(build({...base,profile:''}).steps[1].id).toBe('reverseRelease');expect(build({...base,profile:'tight'}).steps[1].id).toBe('reverseRelease');});
 test('rest days rotate one mobility exercise within a six-minute budget',()=>{
  const choices=new Set();for(let d=11;d<=17;d++){const p=build({...base,date:`2026-10-${d}`,dayKind:'rest'});expect(p.steps).toHaveLength(3);expect(practiceSeconds(p)).toBe(275);choices.add(p.steps[2].id);}
  expect(choices).toEqual(new Set(['happyBaby','squat','butterfly','pigeon']));
 });
 test('support-only days receive practice without a primary mission',()=>{expect(practiceSeconds(build({...base,dayKind:'support-only'}))).toBe(275);});
 test('busy days retain a two-minute foundation without adding later debt',()=>{expect(practiceSeconds(build({...base,busy:true}))).toBe(120);expect(practiceSeconds(build({...base,date:'2026-10-14'}))).toBe(165);});
 test('increased tension reduces the next practice to gentle breathing',()=>{expect(build({...base,feedback:'tense'}).mode).toBe('foundation');expect(practiceSeconds(build({...base,feedback:'tense'}))).toBe(120);});
 test('pain pauses work until the member reports symptoms have settled',()=>{expect(build({...base,feedback:'painful'}).steps).toEqual([]);expect(practiceSeconds(build({...base,feedback:'painful',painCleared:true}))).toBe(120);});
 test('already performed library exercises are excluded from remaining time',()=>{const p=build({...base,dayKind:'rest'});expect(practiceSeconds(p,[8,p.steps[2].index])).toBe(45);expect(practiceSeconds(p,p.steps.map(x=>x.index))).toBe(0);});
 test('resolved items fit dated daily practice and never create supporting/primary work',()=>{const items=dailyPracticeItems(build(base));expect(items[0].type).toBe('pelvic-practice');expect(items[0].dose.steps[0].duration).toBe(120);expect(items[0]).not.toHaveProperty('tier');});
 test('malformed dates, oversized doses, duplicates and contractions cannot execute',()=>{
  expect(build({...base,date:'2026-02-31'})).toBeNull();const p=build(base);
  for(const steps of [[{...p.steps[0],duration:3600}],[p.steps[0],p.steps[0]],[{...p.steps[0],index:0}],[]])expect(normalise({...p,steps})).toBeNull();
 });
 test('feedback is read from real, timestamped, completed practice; future records cannot dominate',()=>{
  const log=[{date:'2026-10-12T20:00:00Z',pelvicPractice:{feedback:'painful'}},{date:'2026-10-13T20:00:00Z',pelvicPractice:{feedback:'comfortable'}},{date:'2026-11-01T00:00:00Z',pelvicPractice:{feedback:'painful'}}];
  expect(latestPracticeFeedback(log,new Date('2026-10-13T21:00:00Z')).pelvicPractice.feedback).toBe('comfortable');
 });
 test('generation adds practice without changing an existing primary prescription',()=>{
  const input={key:'everything',presets:{all:['rest','length','girth','rest','stamina','length','rest']},now:new Date('2026-10-13T12:00:00'),tier:'beginner'};
  const baseline=generatePlans(input);const extended=generatePlans({...input,dailyPracticeFor:(date,slot)=>dailyPracticeItems(build({date,dayKind:slot==='rest'?'rest':'primary'}))});
  expect(extended.ok).toBe(true);extended.plans.forEach((p,i)=>{expect(p.primarySession).toEqual(baseline.plans[i].primarySession);expect(p.mode).toBe(baseline.plans[i].mode);expect(p.dailyPractice).toHaveLength(1);});
  const kept=retainPlans(baseline.plans,extended.plans,{today:base.date});expect((kept.plans||kept).find(p=>p.date===base.date)).toEqual(baseline.plans.find(p=>p.date===base.date));
 });
});

import {substituteBlockedItems,PRACTICE_EXERCISES,MAX_PRACTICE_STEPS} from '../src/pelvicPractice.js';
import {WEEK_TEMPLATES} from '../src/weeklyTemplates.js';
/* The page's gate in daily mode, as the three member states give it: only a
   member screened standard may do contraction work. The real isExerciseBlocked
   is injected in the app and exercised by tests/e2e/goal-weekly-templates. */
const GATE={
 standard:i=>false,
 tight:i=>[0,3].includes(i),
 unscreened:i=>[0,3].includes(i),
};
const ids=p=>p.steps.map(s=>s.id);
describe('a goal template drives the daily practice',()=>{
 test('daily mode with items: breathing, then the items in order, with template doses',()=>{
  const p=build({...base,items:['enduranceHold','squat','happyBaby'],isBlocked:GATE.standard});
  expect(p.mode).toBe('daily');
  expect(p.steps).toEqual([
   {id:'breathing',index:8,sets:1,duration:120,restDur:0},
   {id:'enduranceHold',index:3,sets:1,duration:60,restDur:0},
   {id:'squat',index:4,sets:2,duration:45,restDur:20},
   {id:'happyBaby',index:5,sets:2,duration:45,restDur:20}]);
  expect(normalise(p)).toEqual(p);
  expect(build({...base,items:[],isBlocked:GATE.standard}).steps.map(s=>s.id)).toEqual(['breathing']);
 });
 test('contraction ids are added to the closed vocabulary at their library indices',()=>{
  expect(PRACTICE_EXERCISES.kegel).toBe(0);expect(PRACTICE_EXERCISES.enduranceHold).toBe(3);expect(MAX_PRACTICE_STEPS).toBe(4);
 });
 /* Every contraction day in every table, for each member state. */
 const contractionDays=[];
 for(const [goal,week] of Object.entries(WEEK_TEMPLATES))week.forEach((d,i)=>{if(d.items.some(x=>x==='kegel'||x==='enduranceHold'))contractionDays.push([goal,i,d.items]);});
 test('the tables have contraction days to test',()=>{expect(contractionDays.length).toBe(9);});
 test.each(contractionDays)('%s day %i: standard keeps the contraction, tight and unscreened get release in place',(goal,i,items)=>{
  const std=build({...base,items:[...items],isBlocked:GATE.standard});
  expect(ids(std)).toEqual(['breathing',...items]);
  for(const who of ['tight','unscreened']){
   const p=build({...base,items:[...items],isBlocked:GATE[who]});
   expect(p.steps.some(s=>[0,3].includes(s.index)),who).toBe(false);
   expect(p.steps).toHaveLength(1+items.length);                 // nothing dropped in these tables
   items.forEach((id,k)=>{
    const got=p.steps[k+1].id;
    if(id==='kegel'||id==='enduranceHold')expect(['reverseRelease','floorRelease'],who).toContain(got);
    else expect(got).toBe(id);
   });
   expect(new Set(ids(p)).size).toBe(p.steps.length);
   expect(normalise(p)).toEqual(p);
  }
 });
 test('substitution prefers reverseRelease, then floorRelease, then drops the slot',()=>{
  expect(substituteBlockedItems(['kegel','squat'],GATE.tight)).toEqual(['reverseRelease','squat']);
  expect(substituteBlockedItems(['kegel','reverseRelease'],GATE.tight)).toEqual(['floorRelease','reverseRelease']);
  expect(substituteBlockedItems(['enduranceHold','reverseRelease','floorRelease'],GATE.tight)).toEqual(['reverseRelease','floorRelease']);
  expect(substituteBlockedItems(['kegel','enduranceHold','squat'],GATE.tight)).toEqual(['reverseRelease','floorRelease','squat']);
 });
 test('without a gate, or with a gate that throws or answers anything but false, contractions are withheld',()=>{
  for(const gate of [undefined,null,()=>undefined,()=>0,()=>{throw new Error('x');},()=>true])
   expect(substituteBlockedItems(['kegel','squat'],gate)).toEqual(['reverseRelease','squat']);
  expect(ids(build({...base,items:['kegel']}))).toEqual(['breathing','reverseRelease']);
 });
 test('tense, painful-cleared, busy and paused ignore the items: the existing pain protocol stands',()=>{
  const items=['kegel','reverseRelease'];
  expect(build({...base,items,isBlocked:GATE.standard,feedback:'tense'})).toEqual(build({...base,feedback:'tense'}));
  expect(build({...base,items,isBlocked:GATE.standard,feedback:'painful',painCleared:true})).toEqual(build({...base,feedback:'painful',painCleared:true}));
  expect(build({...base,items,isBlocked:GATE.standard,busy:true})).toEqual(build({...base,busy:true}));
  expect(build({...base,items,isBlocked:GATE.standard,feedback:'painful'}).steps).toEqual([]);
 });
 test('no items, or a list the engine will not run as written, keeps the pre-template behaviour',()=>{
  const plain=build({...base,dayKind:'rest'});
  for(const items of [undefined,null,'kegel',['plank'],['catcow'],['breathing'],['squat','squat'],['squat','pigeon','happyBaby','butterfly']])
   expect(build({...base,dayKind:'rest',items,isBlocked:GATE.standard}),JSON.stringify(items)).toEqual(plain);
 });
 test('the validator takes four steps and refuses a fifth; every stored three-step plan stays valid',()=>{
  const four=build({...base,items:['kegel','floorRelease','pigeon'],isBlocked:GATE.standard});
  expect(four.steps).toHaveLength(4);expect(normalise(four)).toEqual(four);
  expect(normalise({...four,steps:[...four.steps,{id:'squat',index:4,sets:2,duration:45,restDur:20}]})).toBeNull();
  const stored={v:1,date:'2026-10-13',mode:'daily',steps:[{id:'breathing',index:8,sets:1,duration:120,restDur:0},{id:'floorRelease',index:2,sets:1,duration:45,restDur:0},{id:'squat',index:4,sets:2,duration:45,restDur:20}]};
  expect(normalise(stored)).toEqual(stored);
  expect(normalise({...stored,steps:[{...stored.steps[0]},{id:'kegel',index:3,sets:1,duration:60,restDur:0}]})).toBeNull(); // id/index must agree
 });
});
describe('Cat-Cow is in the practice vocabulary and in no automatic plan',()=>{
 const cat={id:'catCow',index:9,sets:2,duration:45,restDur:15};
 test('it is appended at its library index, so nothing stored has moved',()=>{
  expect(PRACTICE_EXERCISES.catCow).toBe(9);
  expect(Object.entries(PRACTICE_EXERCISES).filter(([id])=>id!=='catCow').every(([,i])=>i<9)).toBe(true);
 });
 test('a template that lists it gets the library dose, in that position',()=>{
  const p=build({...base,dayKind:'rest',items:['reverseRelease','catCow'],isBlocked:GATE.standard});
  expect(p.mode).toBe('daily');
  expect(p.steps).toEqual([{id:'breathing',index:8,sets:1,duration:120,restDur:0},{id:'reverseRelease',index:1,sets:1,duration:45,restDur:0},cat]);
  expect(normalise(p)).toEqual(p);
  expect(practiceSeconds(p)).toBe(120+45+2*45+15);
 });
 test.each(['standard','tight','unscreened'])('it is not a contraction: a member the gate blocks still gets it (%s)',state=>{
  const p=build({...base,items:['kegel','floorRelease','catCow'],isBlocked:GATE[state]});
  if(state==='standard')expect(ids(p)).toEqual(['breathing','kegel','floorRelease','catCow']);
  else expect(ids(p)).toEqual(['breathing','reverseRelease','floorRelease','catCow']);   // release takes the contraction's place; Cat-Cow stays
 });
 test('paused and foundation plans ignore it, like every other listed item',()=>{
  const items=['floorRelease','catCow'];
  expect(build({...base,items,isBlocked:GATE.standard,feedback:'painful'}).steps).toEqual([]);
  expect(build({...base,items,isBlocked:GATE.standard,feedback:'tense'})).toEqual(build({...base,feedback:'tense'}));
  expect(build({...base,items,isBlocked:GATE.standard,busy:true})).toEqual(build({...base,busy:true}));
 });
 test('a stored plan holding it is valid, and the id and index must still agree',()=>{
  const stored={v:1,date:'2026-10-13',mode:'daily',steps:[{id:'breathing',index:8,sets:1,duration:120,restDur:0},cat]};
  expect(normalise(stored)).toEqual(stored);
  expect(normalise({...stored,steps:[stored.steps[0],{...cat,index:4}]})).toBeNull();
  expect(normalise({...stored,steps:[stored.steps[0],{...cat,id:'squat'}]})).toBeNull();
 });
 test('no automatic plan ever holds it: every date, kind, profile and mode without a template',()=>{
  for(let d=1;d<=28;d++)for(const dayKind of ['primary','rest','support-only'])for(const profile of ['','tight','standard'])
   for(const extra of [{},{busy:true},{feedback:'tense'},{feedback:'painful',painCleared:true},{feedback:'painful'}]){
    const p=build({date:`2026-10-${String(d).padStart(2,'0')}`,dayKind,profile,...extra});
    expect(ids(p),JSON.stringify({d,dayKind,profile,extra})).not.toContain('catCow');
   }
 });
 test('no goal table lists it yet: it is available, pinned to no weekday, until the owner chooses days',()=>{
  for(const [goal,week] of Object.entries(WEEK_TEMPLATES))week.forEach((d,i)=>expect(d.items,`${goal} day ${i}`).not.toContain('catCow'));
 });
});
