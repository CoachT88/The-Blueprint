/** Daily practice policy, separate from the mechanical dose and progression.
 * Durations are small adherence defaults, not a proven treatment dose.
 * NHS relaxation guidance and individualized contraction guidance:
 * https://www.dynamichealth.nhs.uk/help-and-advice/pelvic-health/male-pelvic-pain/
 * https://www.ouh.nhs.uk/media/in3ekdyl/74150guide.pdf
 */
import {isDateKey} from './dayPlan.js';
export const PRACTICE_VERSION = 1;
export const PRACTICE_EXERCISES = Object.freeze({
    breathing:8, reverseRelease:1, floorRelease:2,
    squat:4, happyBaby:5, pigeon:6, butterfly:7,
    /* Contraction work, scheduled only by a goal's weekly template
       (src/weeklyTemplates.js) and only for a member the page's gate allows.
       See buildPelvicPracticePlan. */
    kegel:0, enduranceHold:3,
    /* Cat-Cow, ROUTINES.recovery[9]. Appended to the library, so no stored
       index moved. A template may list it; no table does yet, and none of the
       automatic rotations below includes it, so promoting it into this map
       puts it in nobody's plan by itself. */
    catCow:9,
});
/** Breathing first, then at most three items: four steps in all. */
export const MAX_PRACTICE_STEPS = 4;
const CONTRACTION_IDS = new Set(['kegel','enduranceHold']);
/* Template doses: [sets, seconds, rest between sets]. Release keeps the
   existing 1 x 45 s and mobility the existing 2 x 45 s with 20 s rest; the two
   contraction items take the library defaults, 1 x 60 s, and Cat-Cow its own
   library default, 2 x 45 s with 15 s rest. */
const TEMPLATE_DOSE = Object.freeze({
    reverseRelease:[1,45,0], floorRelease:[1,45,0],
    squat:[2,45,20], happyBaby:[2,45,20], pigeon:[2,45,20], butterfly:[2,45,20],
    kegel:[1,60,0], enduranceHold:[1,60,0],
    catCow:[2,45,15],
});
const TEMPLATE_MAX_ITEMS = MAX_PRACTICE_STEPS - 1;
/* A template's item list, or null when it is not one this engine will run
   as written. Null falls back to the existing daily behaviour rather than
   silently dropping or truncating what a template asked for. */
function templateItems(items){
    if(!Array.isArray(items)||items.length>TEMPLATE_MAX_ITEMS)return null;
    if(new Set(items).size!==items.length)return null;
    return items.every(id=>typeof id==='string'&&Object.prototype.hasOwnProperty.call(TEMPLATE_DOSE,id))?items:null;
}
/**
 * A template day's items, with every contraction the member may not do
 * replaced by release work in the same position.
 *
 * `isBlocked(index)` is the page's own gate (isExerciseBlocked), injected so
 * the rule has one definition. A contraction is kept only when the gate is
 * present and answers exactly false; no gate, a throw or any other answer
 * withholds it.
 *
 * Substitute: reverseRelease; floorRelease if the day already has that; and
 * if the day already has both, the slot is dropped. No id appears twice.
 */
export function substituteBlockedItems(items, isBlocked){
    const allowed=id=>{
        if(!CONTRACTION_IDS.has(id))return true;
        try{return typeof isBlocked==='function'&&isBlocked(PRACTICE_EXERCISES[id])===false;}catch{return false;}
    };
    const out=[];
    for(const id of items){
        if(allowed(id)){if(!out.includes(id))out.push(id);continue;}
        const sub=['reverseRelease','floorRelease'].find(r=>!items.includes(r)&&!out.includes(r));
        if(sub)out.push(sub);
    }
    return out;
}
const FEEDBACK = new Set(['comfortable','tense','painful']);
export function latestPracticeFeedback(log, now) {
    const end=now instanceof Date?now.getTime():0;
    return (Array.isArray(log)?log:[])
        .filter(x=>x&&FEEDBACK.has(x.pelvicPractice?.feedback)&&Number.isFinite(Date.parse(x.date))&&Date.parse(x.date)<=end)
        .sort((a,b)=>Date.parse(b.date)-Date.parse(a.date))[0]||null;
}
/**
 * `items` (optional) is the goal template's list for this date, breathing
 * excluded. With it, a daily plan is breathing then those items, after
 * substituteBlockedItems(items, isBlocked). Without it, or when it is not a
 * list this engine runs, the plan is exactly the pre-template one. Paused and
 * foundation plans ignore `items` entirely: a tense or painful member keeps
 * the existing pain protocol and is given no added release work.
 */
export function buildPelvicPracticePlan({date,dayKind='primary',profile='',feedback='',painCleared=false,busy=false,items,isBlocked}={}) {
    if(!isDateKey(date))return null;
    const when=new Date(date+'T12:00:00');
    if(!Number.isFinite(when.getTime()))return null;
    const paused=feedback==='painful'&&!painCleared;
    const foundation=busy||feedback==='tense'||(feedback==='painful'&&painCleared);
    const step=(id,sets,duration,restDur=0)=>({id,index:PRACTICE_EXERCISES[id],sets,duration,restDur});
    const steps=paused?[]:[step('breathing',1,120)];
    const listed=paused||foundation?null:templateItems(items);
    if(listed){
        for(const id of substituteBlockedItems(listed,isBlocked)){const [sets,duration,restDur]=TEMPLATE_DOSE[id];steps.push(step(id,sets,duration,restDur));}
    }else if(!paused&&!foundation){
        steps.push(step(profile==='standard'?'floorRelease':'reverseRelease',1,45));
        if(dayKind==='rest'||dayKind==='support-only'){
            const mobility=['happyBaby','squat','butterfly','pigeon'][when.getDay()%4];
            steps.push(step(mobility,2,45,20));
        }
    }
    return {v:1,date,mode:paused?'paused':foundation?'foundation':'daily',steps};
}
export function normalisePelvicPracticePlan(raw) {
    if(!raw||raw.v!==1||!isDateKey(raw.date)||!['daily','foundation','paused'].includes(raw.mode)||!Array.isArray(raw.steps)||raw.steps.length>MAX_PRACTICE_STEPS)return null;
    const seen=new Set();const steps=[];
    for(const s of raw.steps){
        if(!s||!(s.id in PRACTICE_EXERCISES)||s.index!==PRACTICE_EXERCISES[s.id]||seen.has(s.id)
            ||!Number.isInteger(s.sets)||s.sets<1||s.sets>2||!Number.isInteger(s.duration)||s.duration<30||s.duration>120
            ||!Number.isInteger(s.restDur)||s.restDur<0||s.restDur>20)return null;
        seen.add(s.id);steps.push({id:s.id,index:s.index,sets:s.sets,duration:s.duration,restDur:s.restDur});
    }
    if(raw.mode==='paused'?steps.length!==0:steps[0]?.id!=='breathing')return null;
    return {v:1,date:raw.date,mode:raw.mode,steps};
}
export function practiceSeconds(plan, completedIndices=[]) {
    const p=normalisePelvicPracticePlan(plan);if(!p)return 0;
    const done=new Set(completedIndices);
    return p.steps.filter(s=>!done.has(s.index)).reduce((n,s)=>n+s.sets*s.duration+(s.sets-1)*s.restDur,0);
}
export function dailyPracticeItems(plan) {
    const p=normalisePelvicPracticePlan(plan);
    return p&&p.steps.length?[{type:'pelvic-practice',required:true,dose:{v:1,mode:p.mode,steps:p.steps}}]:[];
}
