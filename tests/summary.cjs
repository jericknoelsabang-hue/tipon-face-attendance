'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const front={window:{addEventListener(){}},document:{addEventListener(){}}};vm.createContext(front);vm.runInContext(fs.readFileSync(__dirname+'/../timesheet-preview.js','utf8'),front);
const back={};vm.createContext(back);vm.runInContext(fs.readFileSync(__dirname+'/../backend-patch/AttendanceSummary.gs','utf8'),back);
const pair=(id,start,end,more={})=>({memberId:id,timeIn:start,timeOut:end,...more});
for(const [name,calc] of [['browser',front.window.TIPONTimesheet.summarize],['Apps Script',back.tiponSummarizePairs]]){
 test(name+': multiple pairs allocate overtime after eight total hours',()=>{
  const x=calc([pair('A','2026-12-10T08:00:00+08:00','2026-12-10T13:00:00+08:00'),pair('A','2026-12-10T14:00:00+08:00','2026-12-10T18:00:00+08:00')]).rows;
  assert.equal(x.length,2);assert.equal(x[0].regularMinutes,300);assert.equal(x[1].regularMinutes,180);assert.equal(x[1].potentialOTMinutes,60);assert.ok(x.every(r=>r.tagging==='Per Hour'));
 });
 test(name+': overnight night differential and NDOT do not double count',()=>{
  const [x]=calc([pair('A','2026-12-10T18:00:00+08:00','2026-12-11T06:00:00+08:00')]).rows;
  assert.equal(x.regularMinutes,480);assert.equal(x.potentialOTMinutes,240);assert.equal(x.nightMinutes,240);assert.equal(x.ndotMinutes,240);assert.equal(x.tagging,'Per Day');assert.equal(x.day,'2026-12-10');
 });
 test(name+': incomplete, invalid and overlapping pairs cannot inflate worked time',()=>{
  const p=pair('A','2026-12-10T08:00:00+08:00','2026-12-10T09:00:00+08:00',{key:'one'});
  const x=calc([p,p,pair('A',p.timeIn,''),pair('A',p.timeOut,p.timeIn),pair('A',p.timeIn,p.timeOut,{key:'overlap'}),pair('A',p.timeIn,p.timeOut,{projectionIssue:'conflict'})]);
  assert.equal(x.rows.length,1);assert.equal(x.rows[0].minutes,60);assert.equal(x.excluded,4);
 });
 test(name+': member internal identity and separate days keep independent totals',()=>{
  const x=calc([pair('001','2026-12-10T08:00:00+08:00','2026-12-10T09:00:00+08:00',{memberKey:'a'}),pair('001','2026-12-10T10:00:00+08:00','2026-12-10T11:00:00+08:00',{memberKey:'b'}),pair('001','2026-12-11T08:00:00+08:00','2026-12-11T09:00:00+08:00',{memberKey:'a'})]).rows;
  assert.equal(x.length,3);assert.ok(x.every(r=>r.tagging==='Per Day'&&r.potentialOTMinutes===0));
 });
}
test('authenticated backend limits rows to the actor scope and disallows kiosk access',()=>{
 Object.assign(back,{tp5Must_:(yes,msg)=>{if(!yes)throw Error(msg);},tp5Read_:()=>[],tp5AllEvents_:()=>[{memberId:'A',coop:'own',timeIn:'2026-12-10T00:00:00Z',timeOut:'2026-12-10T01:00:00Z'},{memberId:'B',coop:'other',timeIn:'2026-12-10T00:00:00Z',timeOut:'2026-12-10T01:00:00Z'}],tp5ApplyAttendanceCorrections_:x=>x,TIPONOrgCore:{project:x=>x,inScope:(actor,row)=>actor.coop===row.coop},tp5Reply_:x=>x});
 assert.equal(back.tp5AttendanceSummary_({role:'registrar',coop:'own'},{}).summary.length,1);
 assert.equal(back.tp5AttendanceSummary_({role:'admin'},{}).summary.length,2);
 assert.throws(()=>back.tp5AttendanceSummary_({role:'kiosk'},{}),/requires/);
});
