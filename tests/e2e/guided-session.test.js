import {beforeAll,afterAll,beforeEach,describe,test,expect} from 'vitest';
import {openApp,signIn} from './harness.js';

describe('the guided session uses real execution and completion',()=>{
 let app;
 beforeAll(async()=>{
  app=await openApp();await signIn(app.page,{id:'guided'});
  await app.page.evaluate(()=>{
   window.__spoken=[];window.__cancels=0;
   Object.defineProperty(window,'SpeechSynthesisUtterance',{configurable:true,value:class{constructor(text){this.text=text;}}});
   Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{speak:u=>window.__spoken.push(u),cancel:()=>window.__cancels++}});
  });
 },60000);
 afterAll(async()=>{await app?.close();});
 beforeEach(async()=>{await app.page.evaluate(()=>{
  session._aborting=true;goToStep(0);session._aborting=false;
  _finishState='idle';_launchedPrescription=null;_launchLegacyDraft=false;
  _guideSpeech=null;_guideAudioUser=null;_guideActive=false;window.__spoken=[];window.__cancels=0;
  window.speechSynthesis.speak=u=>window.__spoken.push(u);
  localStorage.removeItem('bp_guide_audio_'+currentUser.id);
  localStorage.removeItem('bp_session_draft_'+currentUser.id);localStorage.removeItem(getTodaySorenessKey());
  persisted.programme=window.__legacyProgramme();persisted.dayPlans=[];persisted.primaryGoal='all';persisted.pelvicProfile='';persisted.sessionLog=[];
  persisted.allTimeSessionCount=0;
  persisted.schedule=Array(7).fill('rest');persisted.completedDays=Array(7).fill(false);
  persisted.seenMilestones=MILESTONES.map(x=>x.id);localStorage.setItem('bp_push_prompted_'+currentUser.id,'1');
  document.getElementById('milestone-modal').classList.remove('show');document.getElementById('session-summary-modal').classList.remove('show');
  goToStep(0);startDailyPelvicCare(true);
 });});
 test('the prescribed practice opens with a setup cue, visible controls, and audio off',async()=>{
  expect(await app.page.locator('#ex-cue-text').textContent()).toMatch(/comfortable position/i);
  expect(await app.page.locator('#guide-technique').getAttribute('open')).not.toBeNull();
  expect(await app.page.locator('#guide-audio-btn').getAttribute('aria-pressed')).toBe('false');
  await app.page.locator('#ex-btn').click();
  expect(await app.page.locator('#guide-technique').getAttribute('open')).toBeNull();
  const r=await app.page.evaluate(()=>({running:session.timer.isRunning(),duration:getCurEx().duration,sets:getCurEx().sets,spoken:window.__spoken.length}));
  expect(r).toEqual({running:true,duration:120,sets:1,spoken:0});
 });
 test('every exercise renders numbered beginner instructions, feel and stop cues',async()=>{
  const rows=await app.page.evaluate(()=>{
   session.dailyPelvicPhase=false;session.dailyPracticeOnly=false;
   return Object.entries(ROUTINES).flatMap(([type,exercises])=>exercises.map((ex,index)=>{
    session.routineType=type;session.exerciseIndex=index;session.setIndex=1;session.directionalIndex=0;
    updateExUI();
    const steps=[...document.querySelectorAll('#howto-steps .howto-step p')].map(x=>x.textContent);
    return {title:ex.title,steps,open:document.getElementById('guide-technique').open,
     howtoVisible:document.getElementById('howto-panel').classList.contains('show'),
     duplicateDetail:document.getElementById('ex-detail-card').classList.contains('show'),
     feel:document.getElementById('feel-msg').textContent,stop:document.getElementById('dont-feel-msg').textContent};
   }));
  });
  /* 16 distinct exercises plus the EQ session's three. Cat-Cow brought the
     recovery library to ten. ROUTINES.eq is a view over recovery[8],
     recovery[2] and recovery[4] rather than new content, so those three are
     counted twice here on purpose: iterating them is what proves they still
     render their own instructions, feel and stop cues when the routine type
     is 'eq' and the list comes from currentRoutine(). */
  expect(rows).toHaveLength(19);
  for(const row of rows){
   expect(row.open,row.title).toBe(true);expect(row.howtoVisible,row.title).toBe(true);
   expect(row.steps.length,row.title).toBeGreaterThanOrEqual(4);
   expect(row.feel.length,row.title).toBeGreaterThan(12);expect(row.stop.length,row.title).toBeGreaterThan(12);
   expect(row.duplicateDetail,row.title).toBe(false);
  }
  const reverse=rows.find(x=>x.title==='Reverse Kegel Stretch');
  /* Owner decision, 2026-12-30: the Reverse Kegel cue is explicit. On the
     inhale, a very light outward push with the muscle used to pass pee or
     gas, just enough to feel it open. This replaces the earlier release-only
     wording ("let go to start peeing ... Do not push"), which was itself a
     correction of a "gently bear down" instruction. What must not change:
     it is the pelvic floor only (belly soft, breath easy), it is never a
     bear-down (the phrase is banned in exerciseCopy.test.js), it always
     carries no straining or forcing, and the stop line (dontFeel) is
     untouched. The Pelvic Floor Release card below is a different drill and
     still teaches letting go, not pushing. */
  expect(reverse.steps.join(' ')).toMatch(/very light outward push/);
  expect(reverse.steps.join(' ')).toMatch(/just enough to feel it open/);
  expect(reverse.steps.join(' ')).toMatch(/No straining, forcing or pushing down/);
  expect(reverse.steps.join(' ')).toMatch(/keep your belly soft/);
  expect(reverse.steps.join(' ')).not.toMatch(/bear(ing)? down/i);
  expect(reverse.stop).toBe('Pushing or straining, a hard belly, breath-holding, pain or pressure. Stop rather than trying harder.');
  const release=rows.find(x=>x.title==='Pelvic Floor Release');
  expect(release.steps.join(' ')).toMatch(/let gas pass easily/);
  expect(release.steps.join(' ')).toMatch(/not a push/);
  const breath=rows.find(x=>x.title==='Diaphragmatic breathing');
  expect(breath.steps.join(' ')).not.toMatch(/bear down/i);
  /* And the de-duplication itself: breathing no longer teaches the release,
     so the two steps cannot read as one instruction given twice. */
  expect(breath.steps.join(' ')).not.toMatch(/gas pass easily|start peeing/);
  /* Cat-Cow carries the joint-specific stop cues it needs. */
  const cat=rows.find(x=>x.title==='Cat-Cow');
  expect(cat.steps.join(' ')).toMatch(/wrists/);
  expect(cat.steps.join(' ')).toMatch(/knees/);
  expect(cat.stop).toMatch(/wrists, knees, hips, lower back or pelvis/);
 });
 test('an experienced member can open the full guide before starting',async()=>{
  await app.page.evaluate(()=>{persisted.allTimeSessionCount=FULL_SAFETY_SESSIONS;updateExUI();});
  expect(await app.page.locator('#guide-technique').getAttribute('open')).toBeNull();
  await app.page.locator('#ex-info-btn').click();
  await expect.poll(()=>app.page.locator('#howto-panel').isVisible()).toBe(true);
  /* Seven: the breathing guide has a straw / pursed-lips step and keeps its
     own short pelvic-easing line, which it needs when it is the only activity
     of the day. The pause and longer-exhale options are offered only inside the
     EQ session, where the controls exist -- see the EQ foundation suite. The
     number is the tripwire: the full guide must render every step it has. */
  expect(await app.page.locator('#howto-steps .howto-step').count()).toBe(7);
  expect(await app.page.evaluate(()=>session.timer?.isRunning()||false)).toBe(false);
 });
 test('audio requires a tap, does not repeat on every tick, and cancels when paused or left',async()=>{
  await app.page.locator('#guide-audio-btn').click();await app.page.locator('#ex-btn').click();
  const before=await app.page.evaluate(()=>window.__spoken.length);expect(before).toBeGreaterThan(0);
  await app.page.evaluate(()=>{for(let i=0;i<20;i++)updateActiveCue(document.getElementById('ex-cue-text').textContent);});
  expect(await app.page.evaluate(()=>window.__spoken.length)).toBe(before);
  await app.page.locator('#ex-pause-btn').click();
  const paused=await app.page.evaluate(()=>({running:session.timer.isRunning(),cancels:window.__cancels}));
  expect(paused.running).toBe(false);expect(paused.cancels).toBeGreaterThan(0);
  await app.page.evaluate(()=>updateActiveCue('Do not speak while paused.'));
  expect(await app.page.evaluate(()=>window.__spoken.length)).toBe(before);
  await app.page.locator('#ex-pause-btn').click();expect(await app.page.evaluate(()=>session.timer.isRunning())).toBe(true);
  const cancels=await app.page.evaluate(()=>window.__cancels);await app.page.locator('#ex-home-btn').click();
  expect(await app.page.evaluate(()=>window.__cancels)).toBeGreaterThan(cancels);
  expect(await app.page.evaluate(()=>session.step)).toBe(0);
 });
 test('an unavailable voice cannot block the timer or on-screen instruction',async()=>{
  await app.page.evaluate(()=>{window.speechSynthesis.speak=()=>{throw Error('voice unavailable')};});
  await app.page.locator('#guide-audio-btn').click();await app.page.locator('#ex-btn').click();
  expect(await app.page.evaluate(()=>session.timer.isRunning())).toBe(true);
  expect(await app.page.locator('#guide-status').textContent()).toMatch(/unavailable/i);
  expect(await app.page.locator('#guide-audio-btn').getAttribute('aria-pressed')).toBe('false');
  expect((await app.page.locator('#ex-cue-text').textContent()).length).toBeGreaterThan(5);
 });
 test('technique can be opened during a set without stopping or changing its dose',async()=>{
  await app.page.locator('#ex-btn').click();await app.page.locator('#ex-info-btn').click();
  expect(await app.page.locator('#guide-technique').getAttribute('open')).not.toBeNull();
  await expect.poll(()=>app.page.locator('#ex-info-panels').isVisible()).toBe(true);
  expect(await app.page.evaluate(()=>({running:session.timer.isRunning(),duration:getCurEx().duration}))).toEqual({running:true,duration:120});
 });
 test('completion saves once with optional details collapsed and keeps daily practice separate',async()=>{
  await app.page.evaluate(()=>{session.setIndex=getCurEx().sets;onSetDone();});
  expect(await app.page.locator('#guided-success-title').textContent()).toBe('Practice finished');
  expect(await app.page.locator('#session-extra-details').getAttribute('open')).toBeNull();
  expect(await app.page.locator('#finish-session-btn').isVisible()).toBe(true);
  await app.page.locator('[data-pelvic-comfort="comfortable"]').click();await app.page.locator('#finish-session-btn').click();
  const r=await app.page.evaluate(()=>{finishSession();return {count:persisted.sessionLog.length,log:persisted.sessionLog[0],week:currentWeekCompletion().completed};});
  expect(r.count).toBe(1);expect(r.log.workKind).toBe('dailyPractice');expect(r.log.pelvicPractice.feedback).toBe('comfortable');expect(r.week).toBe(0);
 });
 test('optional notes remain available before saving',async()=>{
  await app.page.evaluate(()=>{session.setIndex=getCurEx().sets;onSetDone();});
  await app.page.locator('#session-extra-details summary').click();
  await app.page.locator('#session-note-input').fill('Breathing felt comfortable.');
  await app.page.locator('#finish-session-btn').click();
  expect(await app.page.evaluate(()=>persisted.sessionLog[0].note)).toBe('Breathing felt comfortable.');
 });
});
