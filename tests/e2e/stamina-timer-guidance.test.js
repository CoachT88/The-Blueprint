import {beforeAll,afterAll,beforeEach,describe,test,expect} from 'vitest';
import {openApp,signIn} from './harness.js';

/* THE TIMER ON THE STAMINA EXERCISE, AS THE MEMBER MEETS IT.
   A member asked whether to start the one-minute timer when the urge is close and
   stop it when he is ready to resume. This drives the real exercise screen and
   checks, for every tier and for a deload week, that the explanation is on screen
   before the member presses START, that it is true of the timer on that screen,
   and that the timer does what the explanation says: it runs the whole set on its
   own, with the member never touching it. Set sizes are read, never changed. */
const SHOTS=process.env.SHOTS||'';
const TIERS={beginner:{sec:60,sets:2,clock:'1:00'},intermediate:{sec:120,sets:3,clock:'2:00'},advanced:{sec:180,sets:4,clock:'3:00'},elite:{sec:240,sets:5,clock:'4:00'}};
const SAY=['Start the timer when you begin the set','leave it running until the set ends','stop stroking','take your hand off completely','let the urge settle fully before you stroke again','practise recognising and managing your arousal','not to go the whole set without stopping'];

describe('the stamina set explains its timer before the member starts',()=>{
 let app;
 beforeAll(async()=>{app=await openApp();await signIn(app.page,{id:'stamina-timer'});},60000);
 afterAll(async()=>{await app?.close();});
 beforeEach(async()=>{await app.page.setViewportSize({width:390,height:844});await app.page.evaluate(()=>{
  if(session.timer){session.timer.cancel();session.timer=null;}
  session._aborting=true;goToStep(0);session._aborting=false;
  _finishState='idle';_launchedPrescription=null;_launchLegacyDraft=false;
  localStorage.removeItem('bp_session_draft_'+currentUser.id);localStorage.removeItem(getTodaySorenessKey());
  persisted.programme=window.__legacyProgramme();persisted.dayPlans=[];persisted.primaryGoal='all';persisted.pelvicProfile='';persisted.sessionLog=[];
  persisted.allTimeSessionCount=0;persisted.difficulty='beginner';
  persisted.schedule=Array(7).fill('rest');persisted.completedDays=Array(7).fill(false);
  persisted.seenMilestones=MILESTONES.map(x=>x.id);localStorage.setItem('bp_push_prompted_'+currentUser.id,'1');
  document.getElementById('milestone-modal').classList.remove('show');document.getElementById('session-summary-modal').classList.remove('show');
  if(window.__realDeload){window.isDeloadWeek=window.__realDeload;delete window.__realDeload;}
 });});

 /* Opens the first stamina exercise, exactly as the guided screen does before a set. */
 const SHOW=`(tier)=>{
   persisted.difficulty=tier;goToStep(4);
   session.dailyPelvicPhase=false;session.dailyPracticeOnly=false;
   session.routineType='stamina';session.exerciseIndex=0;session.setIndex=1;session.directionalIndex=0;
   updateExUI();
   const q=id=>document.getElementById(id),r=id=>q(id).getBoundingClientRect(),ex=getCurEx();
   return {title:ex.title,sets:ex.sets,duration:ex.duration,clock:q('ex-timer').innerText,
    cue:q('ex-cue-text').innerText,cueBottom:Math.round(r('ex-cue-text').bottom),cueClipped:q('ex-cue-text').scrollHeight>q('ex-cue-text').clientHeight+1,cueShown:!q('ex-active-cue').classList.contains('hidden')&&r('ex-cue-text').height>0,
    live:q('ex-live-text').innerText,button:q('ex-btn').innerText,
    buttonTop:Math.round(r('ex-btn').top),buttonBottom:Math.round(r('ex-btn').bottom),viewport:innerHeight,
    running:!!(session.timer&&session.timer.isRunning())};
 }`;

 for(const [tier,want] of Object.entries(TIERS)){
  test(`${tier}: the explanation is above the start button, the set is ${want.sec} seconds, and the words name no length`,async()=>{
   const r=await app.page.evaluate(`(${SHOW})('${tier}')`);
   expect(r.title).toBe('Edging \u2014 Controlled Hold');
   expect(r.sets).toBe(want.sets);expect(r.duration).toBe(want.sec);      // what the tier has always prescribed
   expect(r.clock).toBe(want.clock);                                      // and the timer the member sees shows the whole set
   expect(r.button).toBe('START ROUND 1');
   expect(r.running).toBe(false);                                         // nothing has started: this is the moment before
   expect(r.cueShown).toBe(true);expect(r.cueClipped).toBe(false);
   expect(r.cueBottom).toBeLessThanOrEqual(r.buttonTop);                  // it sits above the start button, so it is read before pressing it
   for(const phrase of SAY)expect(r.cue,phrase).toContain(phrase);
   expect(r.live).toBe(r.cue);                                            // and the same words sit in Setup and technique
   expect(r.cue).not.toMatch(/\d/);                                       // so it is as true for 1:00 as for 4:00
   expect(r.buttonBottom).toBeLessThanOrEqual(r.viewport);                // the button is still on the first screen at 390 wide
   if(SHOTS){await app.page.screenshot({path:`${SHOTS}/stamina-${tier}-390.png`});}
  });
 }

 test('a deload week shortens the set and the same words are still true of it',async()=>{
  const r=await app.page.evaluate(`(()=>{window.__realDeload=window.isDeloadWeek;window.isDeloadWeek=()=>true;return (${SHOW})('beginner')})()`);
  expect(r.duration).toBe(36);expect(r.sets).toBe(1);                      // 60 x 0.6, one set fewer: already how the app shapes a deload
  expect(r.cue).toContain('leave it running until the set ends');
  expect(r.cue).not.toMatch(/\d/);
 });

 test('a smaller phone still reads it and reaches the button without a second screen of scrolling',async()=>{
  await app.page.setViewportSize({width:375,height:667});
  const r=await app.page.evaluate(`(${SHOW})('beginner')`);
  expect(r.buttonBottom).toBeLessThanOrEqual(r.viewport);expect(r.cueBottom).toBeLessThanOrEqual(r.buttonTop);expect(r.cueClipped).toBe(false);
  if(SHOTS){await app.page.screenshot({path:`${SHOTS}/stamina-beginner-375.png`});}
  await app.page.setViewportSize({width:320,height:568});
  const s=await app.page.evaluate(`(${SHOW})('beginner')`);
  expect(s.cue).toContain('leave it running until the set ends');expect(s.cueClipped).toBe(false);
  await app.page.locator('#ex-btn').scrollIntoViewIfNeeded();
  const box=await app.page.locator('#ex-btn').boundingBox();
  expect(box.y+box.height).toBeLessThanOrEqual(570);                       // reachable: one scroll brings the whole button into the 568 px screen
  if(SHOTS){await app.page.screenshot({path:`${SHOTS}/stamina-beginner-320-top.png`});
   await app.page.screenshot({path:`${SHOTS}/stamina-beginner-320-scrolled.png`});}
 });

 test('once started the timer keeps counting down while the member does nothing to it, and a Beginner is shown the whole loop at once',async()=>{
  await app.page.evaluate(`(${SHOW})('beginner')`);
  await app.page.locator('#ex-btn').click();
  await app.page.waitForTimeout(400);                                     // the first tick has run
  const a=await app.page.evaluate(()=>({running:session.timer.isRunning(),rem:session.timer.getRemaining(),cue:document.getElementById('ex-cue-text').innerText,pauseShown:getComputedStyle(document.getElementById('ex-pause-btn')).display!=='none'}));
  expect(a.running).toBe(true);expect(a.rem).toBeGreaterThanOrEqual(58);
  expect(a.pauseShown).toBe(true);                                        // Pause exists, for interruptions; the words never ask for it
  expect(a.cue).not.toContain('Start the timer when you begin');          // the in-set cues take over, as they always have
  expect(a.cue).toBe('Stroke slowly. When the urge builds, hand off completely and wait until it has gone, then stroke again.');
  expect(a.cue).not.toMatch(/start again/i);                              // a 60 second set opens on this cue, not on a reply to one it never shows
  if(SHOTS){await app.page.screenshot({path:`${SHOTS}/stamina-beginner-running.png`});}
  await app.page.waitForTimeout(2000);                                    // the member feels the urge here: hand off, wait, and the timer is left alone
  const b=await app.page.evaluate(()=>({running:session.timer.isRunning(),rem:session.timer.getRemaining()}));
  expect(b.running).toBe(true);
  expect(a.rem-b.rem).toBeGreaterThanOrEqual(2);expect(a.rem-b.rem).toBeLessThanOrEqual(3);
  await app.page.evaluate(()=>{session.timer.cancel();session.timer=null;});
 });

 test('a longer set opens the way it always has, on Slow strokes',async()=>{
  await app.page.evaluate(`(${SHOW})('intermediate')`);
  await app.page.locator('#ex-btn').click();
  await app.page.waitForTimeout(400);
  expect(await app.page.locator('#ex-cue-text').innerText()).toBe('Slow strokes, 2 to 3 seconds per pass.');
  await app.page.evaluate(()=>{session.timer.cancel();session.timer=null;});
 });
});
