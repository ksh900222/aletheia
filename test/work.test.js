process.env.ALETHEIA_TEST_MEMORY='1';
const test=require('node:test');
const assert=require('node:assert/strict');
const {solve}=require('../src/work/calendar');
const task=id=>({id,title:'개발'+id,planned_start:'2026-12-18',planned_end:'2026-12-18',person:'나',hours:8});
const edge=(id,relation,lag_days=0)=>({pred_type:'schedule',pred_id:1,succ_type:'schedule',succ_id:id,link_type:'strong',on_delay:'auto_shift',relation,lag_days});
test('business calendar propagation, float, targets and overbooking',()=>{
 const r=solve([task(1),{...task(2),hours:16,target:'2026-12-23'},task(3)],
 [edge(2,'FS')],[{name:'나',capacity:8,days:[1,2,3,4,5],leave:['2026-12-21']}],['2026-12-22']);
 const by=id=>r.jobs.find(t=>t.id===id);
 assert.equal(by(2).start,'2026-12-23');
 assert.equal(r.finish,'2026-12-24');
 assert.equal(by(2).late,1);
 assert.equal(by(1).float,0);
 assert.equal(by(3).float,6);
 assert.deepEqual(r.overloads.map(r=>[r.date,r.hours]),[['2026-12-18',16]]);
});
test('SS and FF constraints, milestones and completed work',()=>{
 const {jobs}=solve([{...task(1),hours:16},{...task(2),milestone:true},task(3),{...task(4),status:'done'}],
 [edge(2,'SS',3),edge(3,'FF',1)],[]);
 assert.deepEqual(jobs.map(t=>[t.hours,t.end]),[[16,'2026-12-21'],[0,'2026-12-21'],[8,'2026-12-22']]);
 assert.throws(()=>solve([task(1)],[edge(1,'SS')],[]),/순환/);
});
