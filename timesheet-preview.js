/* Role-scoped, read-only timesheet preview. */
'use strict';
(()=>{
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hrs=min=>(Math.max(0,min)/60).toFixed(2);
let page=1;const LIMIT=10;
/* One completed pair per row; Philippine calendar date is the Time In date.
 * Exact elapsed time, no automatic break deduction. Regular cap: 8 hours/day.
 * Night window: 22:00–06:00 Asia/Manila. ND and NDOT are subsets of regular/OT.
 */
function summaryPaygroup(row){
 const groups=(typeof state!=='undefined'&&Array.isArray(state.paygroups)?state.paygroups:[]).filter(pg=>pg&&!pg.deleted);
 const norm=v=>String(v||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
 const inScope=pg=>(!row.coop||norm(pg.coop)===norm(row.coop))&&(!row.platform||norm(pg.platform)===norm(row.platform));
 let matches=[];
 const id=String(row.paygroupId||'');
 if(id)matches=groups.filter(pg=>String(pg.id)===id);
 const name=String(row.paygroup||row.paygroupName||'').trim();
 if(!matches.length&&name)matches=groups.filter(pg=>inScope(pg)&&norm(pg.name||pg.paygroup||pg.paygroupName)===norm(name));
 if(!matches.length&&row.department&&row.operationCode){
  const department=norm(row.department),code=norm(row.operationCode);
  matches=groups.filter(pg=>inScope(pg)&&(pg.departments||[]).some(v=>norm(v)===department)&&
   (pg.operationCodes||[]).some(v=>norm(v)===code));
 }
 const names=[...new Set(matches.map(pg=>String(pg.name||pg.paygroup||pg.paygroupName||'').trim()).filter(Boolean))];
 return names.length===1?names[0]:name;
}
function memberHasWeeklySchedule(member){
 if(!member)return false;
 const schedule=member.workSchedule&&typeof member.workSchedule==='object'?member.workSchedule:{
  enabled:member.workScheduleEnabled!==false,
  days:Array.isArray(member.workDays)?member.workDays:String(member.workDays||'').split(/[,;\\s]+/).filter(Boolean),
  start:member.workStart||'',end:member.workEnd||''
 };
 const days=Array.isArray(schedule.days)?schedule.days.filter(d=>d!==null&&d!==''):[];
 return schedule.enabled!==false&&days.length>0&&!!String(schedule.start||'')&&!!String(schedule.end||'');
}
function tiponSummarizePairs(records,interval=0,thresholdHours=8){
 const groups=new Map(),seen=new Set();let excluded=0;
 const limit=(Number(thresholdHours)>0?Number(thresholdHours):8)*60;
 const ph=ms=>new Date(ms+28800000).toISOString().slice(0,19).replace('T',' ');
 const night=(start,end)=>{
  let total=0;
  const first=Math.floor((start+28800000)/86400000)*86400000-28800000;
  for(let day=first-86400000;day<end;day+=86400000){
   total+=Math.max(0,Math.min(end,day+30*3600000)-Math.max(start,day+22*3600000));
  }
  return total/60000;
 };
 for(const r of records||[]){
  if(!r||r.deleted||r.reviewStatus==='rejected')continue;
  const a=Date.parse(r.timeIn),b=Date.parse(r.timeOut),id=String(r.memberKey||r.memberId||'').trim();
  if(r.projectionIssue||!id||!Number.isFinite(a)||!Number.isFinite(b)||b<=a||b-a>86400000){excluded++;continue;}
  const key=r.key||r.sessionId;
  if(key&&seen.has(id+'|'+key))continue;
  if(key)seen.add(id+'|'+key);
  const day=ph(a).slice(0,10),k=id+'|'+day;
  const list=groups.get(k)||[];list.push({...r,day,a,b});groups.set(k,list);
 }
 const rows=[];
 for(const list of groups.values()){
  list.sort((a,b)=>a.a-b.a||String(a.key||'').localeCompare(String(b.key||'')));
  let used=0,lastEnd=-Infinity;
  const valid=list.filter(r=>{if(r.a<lastEnd){excluded++;return false;}lastEnd=r.b;return true;});
  for(const r of valid){
   const minutes=(r.b-r.a)/60000,regularMinutes=Math.min(minutes,Math.max(0,limit-used));
   const split=r.a+regularMinutes*60000,otMinutes=minutes-regularMinutes;
   rows.push({...r,memberName:String(r.memberName||'Name unavailable'),minutes,roundedMinutes:minutes,
    regularMinutes,potentialOTMinutes:otMinutes,nightMinutes:night(r.a,split),ndotMinutes:night(split,r.b),
    sessions:valid.length,scheduleStatus:r.hasWeeklyWorkSchedule?'With Schedule':'Without Schedule',tagging:r.hasWeeklyWorkSchedule?'—':valid.length>1?'Per Hour':'Per Day',
    shift:ph(r.a)+' – '+ph(r.b),paygroup:summaryPaygroup(r),department:String(r.department||''),
    operationCode:String(r.operationCode||''),workOrder:String(r.workOrder||r.workOrderNumber||''),costCenter:summaryCostCenter(r)});
   used+=minutes;
  }
 }
 rows.sort((a,b)=>b.day.localeCompare(a.day)||a.memberName.localeCompare(b.memberName)||a.a-b.a);
 return {rows,excluded};
}
const summarize=tiponSummarizePairs;
const HEADERS=['#','Paygroup','Member Name','Member ID','Department','OP CODE','Work Order','Cost Center','SHIFT','Regular hrs','Overtime hrs','Night diff. hrs','NDOT hrs','Schedule','Tagging'];
const cells=(r,i)=>[i+1,r.paygroup,r.memberName,r.memberId,r.department,r.operationCode,r.workOrder,r.costCenter,r.shift,hrs(r.regularMinutes),hrs(r.potentialOTMinutes),hrs(r.nightMinutes),hrs(r.ndotMinutes),r.scheduleStatus,r.tagging];
function sourceRows(){
 if(!state.user)return [];
 const from=$('timesheetFrom')?.value||'',to=$('timesheetTo')?.value||'',q=String($('timesheetSearch')?.value||'').trim().toLowerCase();
 const valid=!(from&&to&&to<from);
 if($('timesheetDateError'))$('timesheetDateError').hidden=valid;
 if($('timesheetExport'))$('timesheetExport').disabled=!valid;
 if(!valid)throw Error('To Date cannot be earlier than From Date.');
 const names=new Map((state.members||[]).filter(m=>m&&m.id).map(m=>[String(m.id),String(m.name||'').trim()]));
 const memberMap=new Map((state.members||[]).filter(m=>m&&m.id).map(m=>[String(m.id),m]));
 const sessions=projectTerminalLogEvents((state.punches||[]).filter(p=>!p.deleted&&p.reviewStatus!=='rejected'));
 return sessions.filter(r=>{
  if(!isAdmin()&&!TIPONOrgCore.inScope(state.user,r))return false;
  const stamp=r.timeIn||r.timeOut;if(!stamp||!Number.isFinite(Date.parse(stamp)))return false;
  const day=TIPONCore.phStamp(stamp).slice(0,10);
  if((from&&day<from)||(to&&day>to))return false;
  const name=attendanceMemberName(r,names);
  return !q||[name,r.memberName,r.memberId,memberNumberFor(r.memberId)].join(' ').toLowerCase().includes(q);
 }).map(r=>({...r,memberKey:r.memberId,memberName:attendanceMemberName(r,names),memberId:memberNumberFor(r.memberId),hasWeeklyWorkSchedule:memberHasWeeklySchedule(memberMap.get(String(r.memberId)))}));
}
function summaryCostCenter(row){
 const groups=(typeof state!=='undefined'&&Array.isArray(state.paygroups)?state.paygroups:[]).filter(pg=>pg&&!pg.deleted);
 const clean=v=>String(v||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
 const centers=items=>[...new Set(items.map(pg=>String(pg.costCenter||'').trim()).filter(Boolean))];
 const id=String(row.paygroupId||'');
 if(id){const pg=groups.find(item=>String(item.id)===id);if(pg?.costCenter)return String(pg.costCenter);}
 const department=clean(row.department),operationCode=clean(row.operationCode);
 if(!department||!operationCode)return String(row.costCenter||row.paygroupCostCenter||'');
 const matches=groups.filter(pg=>{
  const inScope=(!row.coop||String(pg.coop||'')===String(row.coop))&&
   (!row.platform||clean(pg.platform)===clean(row.platform));
  const hasDepartment=(pg.departments||[]).some(value=>clean(value)===department);
  const hasOperationCode=(pg.operationCodes||[]).some(value=>clean(value)===operationCode);
  return inScope&&hasDepartment&&hasOperationCode;
 });
 const values=centers(matches);
 return values.length===1?values[0]:String(row.costCenter||row.paygroupCostCenter||'');
}
function current(){return summarize(sourceRows(),0,8);}
function render(){
 if(!$('timesheetPreview')||!state.user)return;
 try{
  const data=current(),pages=Math.max(1,Math.ceil(data.rows.length/LIMIT));page=Math.min(pages,Math.max(1,page));const from=(page-1)*LIMIT;
  $('timesheetPageCount').textContent='Showing '+(data.rows.length?from+1:0)+'–'+Math.min(from+LIMIT,data.rows.length)+' of '+data.rows.length+' timesheet records';
  $('timesheetRows').innerHTML=data.rows.slice(from,from+LIMIT).map((r,i)=>'<tr>'+cells(r,from+i).map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')||'<tr><td colspan="15">No completed shifts match the Summary filters.</td></tr>';
  $('timesheetPage').textContent='Page '+page+' of '+pages;$('timesheetPrev').disabled=page<=1;$('timesheetNext').disabled=page>=pages;
 }catch(e){page=1;$('timesheetPageCount').textContent='Showing 0 timesheet records';$('timesheetRows').innerHTML='<tr><td colspan="15">'+esc(e.message||String(e))+'</td></tr>';$('timesheetPage').textContent='Page 1 of 1';$('timesheetPrev').disabled=true;$('timesheetNext').disabled=true;}
}
function exportCsv(){
 let data;try{data=current();}catch(e){showToast(e.message||String(e),'error');return;}
 if(!data.rows.length){showToast('No completed shifts available for these filters.','info');return;}
 const cell=x=>{let v=String(x??'');if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';};
 const grid=[HEADERS,...data.rows.map(cells)];
 const csv='\ufeff'+grid.map(row=>row.map(cell).join(',')).join('\r\n');
 downloadBlob('TIPON_Summary_'+todayPH()+'.csv',new Blob([csv],{type:'text/csv;charset=utf-8'}));showToast('Summary CSV exported.','success');
}
function bind(){
 if(!$('timesheetPreview'))return;
 for(const id of ['timesheetSearch','timesheetFrom','timesheetTo'])$(id)?.addEventListener(id==='timesheetSearch'?'input':'change',()=>{page=1;render();});
 $('timesheetPrev')?.addEventListener('click',()=>{page=Math.max(1,page-1);render();});
 $('timesheetNext')?.addEventListener('click',()=>{page++;render();});
 $('timesheetExport')?.addEventListener('click',exportCsv);
 window.addEventListener('tipon:workspace-data-updated',render);
}
document.addEventListener('DOMContentLoaded',bind);
window.TIPONTimesheet=Object.freeze({summarize,render});
})();
