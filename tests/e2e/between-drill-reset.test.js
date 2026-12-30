import {beforeAll,afterAll,beforeEach,describe,test,expect} from 'vitest';
import {openApp,signIn} from './harness.js';

/* THE BETWEEN-DRILL RESET, AS THE MEMBER SEES IT.
   The reset (a mini breath and a reverse kegel) runs between the sets of a
   drill. RE-LUBE belongs on it only where the work uses lube. This drives the
   real rest screen for every exercise in every routine and reads what it
   shows: RE-LUBE for Wet Jelq, Uli, Edging and the Lateral Compression rests
   inside the stamina session, and nothing for the length drills, the recovery
   drills or the Erection Quality routine. tests/breathResetCopy.test.js reads
   the page text for the inhale-only wording. */
describe('the between-drill reset',()=>{
 let app;
 beforeAll(async()=>{
  app=await openApp();await signIn(app.page,{id:'betweenreset'});
 },60000);
 afterAll(async()=>{await app?.close();});
 beforeEach(async()=>{await app.page.setViewportSize({width:390,height:844});await app.page.evaluate(()=>{
  session._aborting=true;goToStep(0);session._aborting=false;
  _finishState='idle';_launchedPrescription=null;_launchLegacyDraft=false;
  localStorage.removeItem('bp_session_draft_'+currentUser.id);localStorage.removeItem(getTodaySorenessKey());
  persisted.programme=window.__legacyProgramme();persisted.dayPlans=[];persisted.primaryGoal='all';persisted.pelvicProfile='';persisted.sessionLog=[];
  persisted.allTimeSessionCount=0;
  persisted.schedule=Array(7).fill('rest');persisted.completedDays=Array(7).fill(false);
  persisted.seenMilestones=MILESTONES.map(x=>x.id);localStorage.setItem('bp_push_prompted_'+currentUser.id,'1');
  document.getElementById('milestone-modal').classList.remove('show');document.getElementById('session-summary-modal').classList.remove('show');
  goToStep(0);startDailyPelvicCare(true);
  session.isExtra=false;
 });});

 /* Opens the rest screen for one exercise exactly as a finished set does,
    reads it, and closes it again. */
 const REST=`(type,index,isExtra)=>{
   session.dailyPelvicPhase=false;session.dailyPracticeOnly=false;
   session.routineType=type;session.exerciseIndex=index;session.setIndex=1;session.directionalIndex=0;
   session.isExtra=!!isExtra;
   if(session.timer){session.timer.cancel();session.timer=null}
   startRest();
   const ov=document.getElementById('rest-overlay'),rl=document.getElementById('rest-relube'),ins=document.getElementById('rest-instruction');
   const out={title:getCurEx().title,shown:!ov.classList.contains('hidden'),relubeHidden:rl.classList.contains('hidden'),
    text:ins.innerText.trim(),relubeVisibleText:rl.classList.contains('hidden')?'':rl.innerText.trim()};
   skipRest();
   return out;
 }`;

 test('RE-LUBE shows on the hands-on drills that use lube, and on nothing else',async()=>{
  const rows=await app.page.evaluate(`(()=>{const rest=${REST};
   return Object.entries(ROUTINES).flatMap(([type,exercises])=>exercises.map((ex,index)=>
    ({type,usesLube:ex.usesLube===true,isRecovery:ex.isRecovery===true,...rest(type,index,false)})));})()`);
  /* 16 distinct exercises plus the Erection Quality routine's three views. */
  expect(rows).toHaveLength(19);
  for(const r of rows) expect(r.shown,`${r.type}: ${r.title}`).toBe(true);
  const by=(type)=>rows.filter(r=>r.type===type);
  /* Length drills: no lube, so no reminder. */
  expect(by('length').map(r=>r.relubeHidden)).toEqual([true,true]);
  /* Girth circuit and the stamina session: the reminder is there. */
  expect(by('girth').map(r=>r.relubeHidden)).toEqual([false,false]);
  expect(by('stamina').map(r=>r.relubeHidden)).toEqual([false,false]);
  /* Every recovery drill and the three Erection Quality views: hidden. */
  expect(by('recovery')).toHaveLength(10);
  expect(by('recovery').every(r=>r.relubeHidden)).toBe(true);
  expect(by('eq')).toHaveLength(3);
  expect(by('eq').every(r=>r.relubeHidden)).toBe(true);
  /* The three flagged records are exactly the ones that opt in. */
  expect(rows.filter(r=>r.usesLube).map(r=>r.title)).toEqual(['Wet Jelq','Uli \u2014 Manual Clamp','Edging \u2014 Controlled Hold']);
 });

 test('RE-LUBE stays hidden on every step of an Erection Quality session on Monday, Wednesday and Friday, flag on',async()=>{
  /* The launch week: the EQ session is built per date, so its three steps are read the way a member meets them,
     for each of the three session days. The flag is flipped in the page only and put back. */
  const rows=await app.page.evaluate(`(()=>{const rest=${REST};
   EQ_SESSIONS_ENABLED=true;
   try{
    persisted.primaryGoal='eq';persisted.schedule=goalSchedule('eq').slice();
    const out=[];
    for(const date of ['2026-11-09','2026-11-11','2026-11-13']){
     session.eqStepIndices=eqStepIndicesFor(date);session.eqRoutine=eqStepsFrom(session.eqStepIndices);
     for(let i=0;i<session.eqRoutine.length;i++) out.push({date,...rest('eq',i,false)});
    }
    return out;
   }finally{EQ_SESSIONS_ENABLED=false;session.eqRoutine=null;session.eqStepIndices=null;}})()`);
  expect(rows).toHaveLength(9);
  for(const r of rows){
   expect(r.shown,`${r.date}: ${r.title}`).toBe(true);
   expect(r.relubeHidden,`${r.date}: ${r.title}`).toBe(true);
   expect(r.text).toBe('MINI BREATH + REVERSE KEGEL.');
  }
  /* Monday's mobility step is Cat-Cow, not the Deep Squat fallback. */
  expect(rows.filter(r=>r.date==='2026-11-09').map(r=>r.title)).toEqual(['Diaphragmatic breathing','Pelvic Floor Release','Cat-Cow']);
  expect(await app.page.evaluate(()=>({eq:EQ_SESSIONS_ENABLED,extra:EXTRA_SESSIONS_ENABLED}))).toEqual({eq:false,extra:false});
 });

 test('what keeps RE-LUBE off an EQ session: every step is a recovery step and none opts in to lube',async()=>{
  const steps=await app.page.evaluate(()=>['2026-11-09','2026-11-11','2026-11-13'].flatMap(d=>
   eqStepsFrom(eqStepIndicesFor(d)).map(s=>({date:d,title:s.title,isRecovery:s.isRecovery===true,usesLube:s.usesLube===true}))));
  expect(steps).toHaveLength(9);
  for(const s of steps){
   expect(s.isRecovery,`${s.date}: ${s.title}`).toBe(true);
   expect(s.usesLube,`${s.date}: ${s.title}`).toBe(false);
  }
 });

 test('the heading reads "Mini breath + reverse kegel." with RE-LUBE added only when it applies',async()=>{
  const r=await app.page.evaluate(`(()=>{const rest=${REST};
   return {edging:rest('stamina',0),pulls:rest('length',0),kegel:rest('recovery',1),jelq:rest('girth',0)};})()`);
  expect(r.edging.text).toBe('MINI BREATH + REVERSE KEGEL. RE-LUBE.');
  expect(r.jelq.text).toBe('MINI BREATH + REVERSE KEGEL. RE-LUBE.');
  expect(r.pulls.text).toBe('MINI BREATH + REVERSE KEGEL.');
  expect(r.kegel.text).toBe('MINI BREATH + REVERSE KEGEL.');
  expect(r.pulls.text).not.toMatch(/LUBE/);
  expect(r.edging.relubeVisibleText).toMatch(/RE-LUBE/);
  expect(r.pulls.relubeVisibleText).toBe('');
 });

 test('a lube drill does not leave RE-LUBE behind on the next drill that does not use it',async()=>{
  const r=await app.page.evaluate(`(()=>{const rest=${REST};
   const a=rest('stamina',0);const b=rest('length',1);const c=rest('stamina',1);const d=rest('recovery',0);
   return [a,b,c,d].map(x=>({title:x.title,hidden:x.relubeHidden,text:x.text}));})()`);
  expect(r.map(x=>x.hidden)).toEqual([false,true,false,true]);
  expect(r[1].text).not.toMatch(/LUBE/);expect(r[3].text).not.toMatch(/LUBE/);
 });

 test('the girth round rest says re-lubricate and shows RE-LUBE; the Saturday extra changes nothing about it',async()=>{
  const r=await app.page.evaluate(()=>{
   const out={};
   session.dailyPelvicPhase=false;session.dailyPracticeOnly=false;
   session.routineType='girth';session.exerciseIndex=1;session.setIndex=1;session.girthRound=1;session.girthTotalRounds=3;session.isExtra=false;
   if(session.timer){session.timer.cancel();session.timer=null}
   startGirthRoundRest();
   out.girth={hidden:document.getElementById('rest-relube').classList.contains('hidden'),next:document.getElementById('rest-next-label').innerText,
    text:document.getElementById('rest-instruction').innerText.trim()};
   session.timer.cancel();session.timer=null;stopBoxBreathing();document.getElementById('rest-overlay').classList.add('hidden');
   const rest=(type,index,extra)=>{
    session.routineType=type;session.exerciseIndex=index;session.setIndex=1;session.isExtra=extra;
    if(session.timer){session.timer.cancel();session.timer=null}
    startRest();const h=document.getElementById('rest-relube').classList.contains('hidden');skipRest();return h;
   };
   out.stamina={ordinary:rest('stamina',0,false),extra:rest('stamina',0,true)};
   session.isExtra=false;
   return out;
  });
  expect(r.girth.hidden).toBe(false);
  expect(r.girth.next).toMatch(/Re-lubricate now\. Round 1 of 3 up next\./);
  expect(r.girth.text).toBe('MINI BREATH + REVERSE KEGEL. RE-LUBE.');
  expect(r.stamina).toEqual({ordinary:false,extra:false});
 });

 test('a step saved before the flag existed still gets the right answer',async()=>{
  /* The routine is looked up from ROUTINES by type, not read off the step, so
     a frozen or resumed step without usesLube behaves the same. */
  const r=await app.page.evaluate(()=>{
   const bare={title:'Edging \u2014 Controlled Hold',sets:3,duration:120};
   const recovery={title:'Happy Baby',sets:3,duration:45,isRecovery:true};
   session.routineType='stamina';const a=restShowsRelube(bare);
   session.routineType='length';const b=restShowsRelube({title:'Directional Pulls',sets:3,duration:30});
   session.routineType='stamina';const c=restShowsRelube(recovery);
   session.routineType='nonsense';const d=restShowsRelube(bare);
   return {a,b,c,d,e:restShowsRelube(null)};
  });
  expect(r).toEqual({a:true,b:false,c:false,d:false,e:false});
 });

 test('it is labelled Between-drill reset, has no Full versions footer, and starts closed',async()=>{
  const r=await app.page.evaluate(()=>{
   const ov=document.getElementById('rest-overlay');
   const closedFirst=ov.classList.contains('hidden');
   session.dailyPelvicPhase=false;session.dailyPracticeOnly=false;
   session.routineType='stamina';session.exerciseIndex=0;session.setIndex=1;session.isExtra=false;
   if(session.timer){session.timer.cancel();session.timer=null}
   startRest();
   const text=ov.innerText;
   const hasLink=!!document.getElementById('rest-crosslink');
   skipRest();
   return {closedFirst,text,hasLink};
  });
  expect(r.closedFirst).toBe(true);
  expect(r.text).toMatch(/BETWEEN-DRILL RESET/i);
  expect(r.text).not.toMatch(/ACTIVE REST/i);
  expect(r.hasLink).toBe(false);
  expect(r.text).not.toMatch(/FULL VERSIONS/i);
  /* the inhale is where the floor opens, with a very light outward push, and the screen says so */
  expect(r.text).toMatch(/INHALE 4S\s+belly widens, light push out with the muscle you use to pass pee or gas, no straining/i);
  expect(r.text).toMatch(/LIGHT PELVIC FLOOR PUSH OUT/i);
  /* the muscle is named once on the screen (the reminder box), not again in the label */
  expect((r.text.match(/PEE OR GAS/gi)||[]).length).toBe(1);
  expect(r.text).toMatch(/EXHALE 4S\s+slow breath out, the floor returns on its own/i);
 });

 test('on a phone the heading and the reminder wrap inside the screen and stay on it, with RE-LUBE on and off',async()=>{
  for(const [w,h] of [[390,844],[375,667],[360,640],[320,568]]){
   await app.page.setViewportSize({width:w,height:h});
   const r=await app.page.evaluate(`(()=>{const rest=(type,index)=>{
     session.dailyPelvicPhase=false;session.dailyPracticeOnly=false;
     session.routineType=type;session.exerciseIndex=index;session.setIndex=1;session.isExtra=false;
     if(session.timer){session.timer.cancel();session.timer=null}
     startRest();
     const box=id=>{const b=document.getElementById(id).getBoundingClientRect();return {left:b.left,right:b.right,bottom:b.bottom,w:document.getElementById(id).scrollWidth,cw:document.getElementById(id).clientWidth}};
     const o={ins:box('rest-instruction'),link:box('rest-reminder'),skip:box('rest-skip-btn'),vw:innerWidth,vh:innerHeight};
     skipRest();return o;};
     return {lube:rest('stamina',0),plain:rest('length',0)};})()`);
   for(const [k,v] of Object.entries(r)){
    for(const part of ['ins','link']){
     expect(v[part].left,`${w}px ${k} ${part} left`).toBeGreaterThanOrEqual(0);
     expect(v[part].right,`${w}px ${k} ${part} right`).toBeLessThanOrEqual(v.vw);
     expect(v[part].w,`${w}px ${k} ${part} scrollWidth`).toBeLessThanOrEqual(v[part].cw+1);
    }
    expect(v.skip.right,`${w}px ${k} skip`).toBeLessThanOrEqual(v.vw);
    /* the reminder is the last block on the screen: it must still be on it */
    expect(v.link.bottom,`${w}x${h} ${k} reminder bottom`).toBeLessThanOrEqual(v.vh);
   }
  }
 });

 test('the four phases read INHALE + light pelvic floor push out, HOLD, EXHALE + relax, HOLD, and the block never changes height',async()=>{
  const r=await app.page.evaluate(()=>{
   session.dailyPelvicPhase=false;session.dailyPracticeOnly=false;
   session.routineType='stamina';session.exerciseIndex=0;session.setIndex=1;session.isExtra=false;
   if(session.timer){session.timer.cancel();session.timer=null}
   startRest();
   const label=document.getElementById('box-phase-label'),sub=document.getElementById('box-phase-sub'),count=document.getElementById('box-phase-count');
   const seen=[];
   for(let i=0;i<4;i++){
    _boxPhaseIdx=i;renderBoxPhase();
    seen.push({label:label.innerText.trim(),sub:sub.innerText.replace(/\u00a0/g,' ').trim(),subH:Math.round(sub.getBoundingClientRect().height),countTop:Math.round(count.getBoundingClientRect().top)});
   }
   skipRest();
   return seen;
  });
  expect(r.map(x=>[x.label.toUpperCase(),x.sub.toUpperCase()])).toEqual([
   ['INHALE','LIGHT PELVIC FLOOR PUSH OUT'],['HOLD',''],['EXHALE','RELAX'],['HOLD',''],
  ]);
  /* an empty HOLD sub would collapse its line and make the number jump every four seconds */
  expect(new Set(r.map(x=>x.subH)).size).toBe(1);
  expect(new Set(r.map(x=>x.countTop)).size).toBe(1);
 });

 test('both session flags stay false',async()=>{
  const f=await app.page.evaluate(()=>({eq:EQ_SESSIONS_ENABLED,extra:EXTRA_SESSIONS_ENABLED}));
  expect(f).toEqual({eq:false,extra:false});
 });
});
