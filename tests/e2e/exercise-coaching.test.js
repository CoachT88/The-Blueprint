import {beforeAll,afterAll,beforeEach,describe,test,expect} from 'vitest';
import {openApp,signIn} from './harness.js';

/* PAYOFF AND SIGNS OF PROGRESS, AS THE MEMBER SEES THEM.
   tests/coachingCopy.test.js reads the page text and checks the copy. This file
   drives the real exercise screen and checks that the copy lands where it
   should, that it can never push the timer or the stop cue away, that a record
   with nothing to show shows nothing, and that the two gated routines stay
   dark while their flags are false. */
describe('payoff and signs of progress on the exercise screen',()=>{
 let app;
 beforeAll(async()=>{
  app=await openApp();await signIn(app.page,{id:'coaching'});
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

 /* Reads what #ex-coaching shows after updateExUI() for one exercise. */
 const SHOW=`(type,index)=>{
   session.dailyPelvicPhase=false;session.dailyPracticeOnly=false;
   session.routineType=type;session.exerciseIndex=index;session.setIndex=1;session.directionalIndex=0;
   updateExUI();
   const el=document.getElementById('ex-coaching');
   return {hidden:el.classList.contains('hidden'),amber:el.classList.contains('amber'),
    labels:[...el.querySelectorAll('dt')].map(x=>x.textContent),
    lines:[...el.querySelectorAll('dd')].map(x=>x.textContent),kids:el.children.length};
 }`;

 test('every exercise shows its own payoff and signs of progress, and the Erection Quality session shows none',async()=>{
  const rows=await app.page.evaluate(`(()=>{const show=${SHOW};
   return Object.entries(ROUTINES).flatMap(([type,exercises])=>exercises.map((ex,index)=>
    ({type,title:ex.title,payoff:ex.payoff,signs:ex.signsOfProgress,...show(type,index)})));})()`);
  /* 16 distinct exercises plus the EQ session's three, which are views over
     three recovery records and so are iterated again on purpose. */
  expect(rows).toHaveLength(19);
  for(const r of rows){
   if(r.type==='eq'){
    /* Gated: the routine is unreviewed, so the block stays hidden and empty
       even though the underlying recovery records have copy. */
    expect(r.hidden,`${r.title} (eq)`).toBe(true);expect(r.kids,`${r.title} (eq)`).toBe(0);
    continue;
   }
   expect(r.hidden,r.title).toBe(false);
   expect(r.labels,r.title).toEqual(['The payoff','Possible signs of progress']);
   expect(r.lines,r.title).toEqual([r.payoff,r.signs]);
   expect(r.amber,r.title).toBe(r.type==='recovery');
  }
 });

 test('the optional Saturday extra shows none, and the same exercise shows it again on an ordinary day',async()=>{
  const r=await app.page.evaluate(`(()=>{const show=${SHOW};
   const ordinary=show('stamina',0);
   session.isExtra=true;const extra=show('stamina',0);
   session.isExtra=false;const after=show('stamina',0);
   return {ordinary,extra,after};})()`);
  expect(r.ordinary.hidden).toBe(false);
  expect(r.extra.hidden).toBe(true);expect(r.extra.kids).toBe(0);
  expect(r.after.hidden).toBe(false);expect(r.after.lines).toEqual(r.ordinary.lines);
 });

 test('a record with either field missing, a blank field or a gated tag hides the block with no empty labels',async()=>{
  const rows=await app.page.evaluate(()=>{
   const el=document.getElementById('ex-coaching');
   const full={payoff:'Helps you last longer.',signsOfProgress:'You settle faster, and spikes ease.'};
   const read=()=>({hidden:el.classList.contains('hidden'),kids:el.children.length,text:el.textContent});
   const cases={
    complete:full,
    noPayoff:{signsOfProgress:full.signsOfProgress},
    noSigns:{payoff:full.payoff},
    blankPayoff:{...full,payoff:''},
    blankSigns:{...full,signsOfProgress:'   '},
    notStrings:{payoff:7,signsOfProgress:['x']},
    gatedWithCopy:{...full,gatedReviewOnly:true},
    noRecord:null,
   };
   const out={};
   for(const [k,rec] of Object.entries(cases)){renderCoaching(el,rec,false);out[k]=read();}
   renderCoaching(el,full,false);out.afterGated=read();
   return out;
  });
  expect(rows.complete.hidden).toBe(false);expect(rows.complete.kids).toBe(4);
  for(const k of ['noPayoff','noSigns','blankPayoff','blankSigns','notStrings','gatedWithCopy','noRecord']){
   expect(rows[k],k).toEqual({hidden:true,kids:0,text:''});
  }
  /* And a hidden block does not leave the previous exercise's words behind. */
  expect(rows.afterGated.hidden).toBe(false);expect(rows.afterGated.text).toContain('Helps you last longer.');
 });

 test('it sits inside Setup and technique, under When to stop and above How to do it, and moves nothing above it',async()=>{
  const r=await app.page.evaluate(`(()=>{const show=${SHOW};
   persisted.allTimeSessionCount=0;show('stamina',0);
   const q=id=>document.getElementById(id);
   const before=q('ex-btn').getBoundingClientRect().top;
   const tech=q('guide-technique');
   const after=(()=>{tech.open=false;const a=q('ex-btn').getBoundingClientRect().top;tech.open=true;return a;})();
   const follows=(a,b)=>!!(q(a).compareDocumentPosition(q(b))&Node.DOCUMENT_POSITION_FOLLOWING);
   return {inside:tech.contains(q('ex-coaching')),
    afterStop:follows('dont-feel-msg','ex-coaching'),beforeHowto:follows('ex-coaching','howto-panel'),
    ctaBeforeDetails:follows('ex-btn','guide-technique'),
    ctaTopOpen:before,ctaTopClosed:after};})()`);
  expect(r.inside).toBe(true);
  expect(r.afterStop).toBe(true);expect(r.beforeHowto).toBe(true);
  /* The main button is above the accordion in the page, so opening it, with
     the new block inside, cannot move the button or the timer. */
  expect(r.ctaBeforeDetails).toBe(true);
  expect(Math.abs(r.ctaTopOpen-r.ctaTopClosed)).toBeLessThan(1);
 });

 test('collapsed by default for an experienced member, and one tap on Setup and technique reveals it',async()=>{
  await app.page.evaluate(`(()=>{const show=${SHOW};persisted.allTimeSessionCount=FULL_SAFETY_SESSIONS;show('stamina',1);})()`);
  expect(await app.page.locator('#guide-technique').getAttribute('open')).toBeNull();
  expect(await app.page.locator('#ex-coaching').isVisible()).toBe(false);
  expect(await app.page.locator('#ex-btn').isVisible()).toBe(true);
  await app.page.locator('#ex-info-btn').click();
  await expect.poll(()=>app.page.locator('#ex-coaching').isVisible()).toBe(true);
  const text=await app.page.locator('#ex-coaching').innerText();
  expect(text).toMatch(/the payoff/i);expect(text).toMatch(/signs of progress/i);
  expect(text).toContain('Second step of your stamina session.');expect(text).not.toMatch(/blue balls|last longer/i);
 });

 test('every exercise wraps cleanly on a 320px screen with no clipped or overflowing text',async()=>{
  await app.page.setViewportSize({width:320,height:568});
  const rows=await app.page.evaluate(`(()=>{const show=${SHOW};
   persisted.allTimeSessionCount=0;
   return Object.entries(ROUTINES).filter(([t])=>t!=='eq').flatMap(([type,exercises])=>exercises.map((ex,index)=>{
    show(type,index);document.getElementById('guide-technique').open=true;
    const el=document.getElementById('ex-coaching');const box=el.getBoundingClientRect();
    return {title:ex.title,right:box.right,width:window.innerWidth,
     overflow:[el,...el.querySelectorAll('dd,dt')].some(n=>n.scrollWidth>n.clientWidth+1),
     ctaVisible:(()=>{const b=document.getElementById('ex-btn').getBoundingClientRect();return b.width>0&&b.height>0})()};
   }));})()`);
  expect(rows).toHaveLength(16);
  for(const r of rows){
   expect(r.right,r.title).toBeLessThanOrEqual(r.width);
   expect(r.overflow,r.title).toBe(false);
   expect(r.ctaVisible,r.title).toBe(true);
  }
 });

 test('hydration names 3L as the tracker goal, not a minimum, inside the collapsed hydration card',async()=>{
  await app.page.evaluate(()=>goToStep(0));
  expect(await app.page.locator('#hydration-body').isVisible()).toBe(false);
  expect(await app.page.locator('#hydration-coaching').isVisible()).toBe(false);
  await app.page.locator('#hydration-toggle').click();
  await expect.poll(()=>app.page.locator('#hydration-coaching').isVisible()).toBe(true);
  const text=await app.page.locator('#hydration-coaching').innerText();
  expect(text).toMatch(/The HQ tracker uses 3L a day as its goal/);
  expect(text).toMatch(/your own needs vary/);
  expect(text).not.toMatch(/minimum|baseline/i);
  expect(text).toMatch(/Pale yellow urine/);
 });

 test('sleep shows its copy only once the optional Sleep row is opened',async()=>{
  await app.page.evaluate(()=>goToStep(1));
  expect(await app.page.locator('#sleep-coaching').isVisible()).toBe(false);
  await app.page.locator('details:has(#sleep-btns) > summary').click();
  await expect.poll(()=>app.page.locator('#sleep-coaching').isVisible()).toBe(true);
  expect(await app.page.locator('#sleep-coaching').innerText()).toMatch(/recover between sessions/);
 });

 test('both gated routines are tagged and both flags are still false',async()=>{
  const r=await app.page.evaluate(()=>({
   eq:EQ_SESSIONS_ENABLED,extra:EXTRA_SESSIONS_ENABLED,
   gated:HABIT_PROTOCOLS.filter(h=>h.gatedReviewOnly).map(h=>[h.id,h.gate,coachingFields(h)]),
  }));
  expect(r.eq).toBe(false);expect(r.extra).toBe(false);
  expect(r.gated).toEqual([['eqSession','EQ_SESSIONS_ENABLED',null],['saturdayStaminaExtra','EXTRA_SESSIONS_ENABLED',null]]);
 });
});
