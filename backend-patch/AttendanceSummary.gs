/* One completed pair per row; Philippine calendar date is the Time In date.
 * Exact elapsed time, no automatic break deduction. Regular cap: 8 hours/day.
 * Night window: 22:00–06:00 Asia/Manila. ND and NDOT are subsets of regular/OT.
 */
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
    shift:ph(r.a)+' – '+ph(r.b),department:String(r.department||''),workOrder:String(r.workOrder||r.workOrderNumber||''),
    operationCode:String(r.operationCode||''),costCenter:String(r.costCenter||r.paygroupCostCenter||'')});
   used+=minutes;
  }
 }
 rows.sort((a,b)=>b.day.localeCompare(a.day)||a.memberName.localeCompare(b.memberName)||a.a-b.a);
 return {rows,excluded};
}

// Called only after the existing router has authenticated the actor.
function tp5SummaryCostCenter_(row,paygroups){
 var id=String(row.paygroupId||''),norm=function(v){return String(v||'').replace(/\s+/g,' ').trim().toLowerCase();};
 if(id){var direct=paygroups.find(function(pg){return String(pg.id)===id;});if(direct&&direct.costCenter)return String(direct.costCenter);}
 var name=norm(row.paygroup),legacyName=norm(row.costCenter||row.paygroupCostCenter||row.costCenterSnapshot);
 var scopeMatch=function(pg){return (!row.coop||String(pg.coop||'')===String(row.coop))&&(!row.platform||norm(pg.platform)===norm(row.platform));};
 var matches=name?paygroups.filter(function(pg){return scopeMatch(pg)&&norm(pg.name||pg.paygroup||pg.paygroupName)===name;}):[];
 if(!matches.length&&legacyName)matches=paygroups.filter(function(pg){return scopeMatch(pg)&&norm(pg.name||pg.paygroup||pg.paygroupName)===legacyName;});
 var department=norm(row.department),code=norm(row.operationCode);
 if(!matches.length&&department&&code)matches=paygroups.filter(function(pg){
  return scopeMatch(pg)&&(pg.departments||[]).some(function(x){return norm(x)===department;})&&
   (pg.operationCodes||[]).some(function(x){return norm(x)===code;});
 });
 var centers={};matches.forEach(function(pg){var value=String(pg.costCenter||'').trim();if(value)centers[value]=true;});
 var values=Object.keys(centers);
 if(values.length===1)return values[0];
 var raw=String(row.costCenter||row.paygroupCostCenter||'');
 var rawIsPaygroup=raw&&paygroups.some(function(pg){return norm(pg.name||pg.paygroup||pg.paygroupName)===norm(raw);});
 return rawIsPaygroup?'':raw;
}

function tp5SummaryPaygroup_(row,paygroups){
 var id=String(row.paygroupId||''),norm=function(v){return String(v||'').replace(/\\s+/g,' ').trim().toLowerCase();};
 var scopeMatch=function(pg){return (!row.coop||String(pg.coop||'')===String(row.coop))&&(!row.platform||norm(pg.platform)===norm(row.platform));};
 var name=norm(row.paygroup||row.paygroupName),legacy=norm(row.costCenter||row.paygroupCostCenter||row.costCenterSnapshot),matches=[];
 if(id)matches=paygroups.filter(function(pg){return String(pg.id)===id;});
 if(!matches.length&&name)matches=paygroups.filter(function(pg){return scopeMatch(pg)&&norm(pg.name||pg.paygroup||pg.paygroupName)===name;});
 if(!matches.length&&legacy)matches=paygroups.filter(function(pg){return scopeMatch(pg)&&norm(pg.name||pg.paygroup||pg.paygroupName)===legacy;});
 var department=norm(row.department),code=norm(row.operationCode);
 if(!matches.length&&department&&code)matches=paygroups.filter(function(pg){
  return scopeMatch(pg)&&(pg.departments||[]).some(function(v){return norm(v)===department;})&&
   (pg.operationCodes||[]).some(function(v){return norm(v)===code;});
 });
 var names={};matches.forEach(function(pg){var value=String(pg.name||pg.paygroup||pg.paygroupName||'').trim();if(value)names[value]=true;});
 var values=Object.keys(names);return values.length===1?values[0]:(name?String(row.paygroup||row.paygroupName||''):'');
}

function tp5HasWeeklySchedule_(member){
 if(!member)return false;
 var schedule=member.workSchedule&&typeof member.workSchedule==='object'?member.workSchedule:{
  enabled:member.workScheduleEnabled!==false,
  days:Array.isArray(member.workDays)?member.workDays:String(member.workDays||'').split(/[,;\\s]+/).filter(Boolean),
  start:member.workStart||'',end:member.workEnd||''
 };
 var days=Array.isArray(schedule.days)?schedule.days.filter(function(d){return d!==null&&d!=='';}):[];
 return schedule.enabled!==false&&days.length>0&&!!String(schedule.start||'')&&!!String(schedule.end||'');
}

function tp5AttendanceSummary_(actor,q){
 tp5Must_(actor&&(actor.role==='admin'||actor.role==='registrar'),'Summary requires an approved Administrator or User.','FORBIDDEN');
 var members=new Map(tp5Read_('members').map(function(m){return [String(m.id),m];}));
 var events=tp5ApplyAttendanceCorrections_(tp5AllEvents_()).filter(function(e){return !e.deleted&&e.reviewStatus!=='rejected'&&(actor.role==='admin'||TIPONOrgCore.inScope(actor,e));});
 var paygroups=tp5Read_('paygroups').filter(function(pg){return !pg.deleted;});
 var sessions=TIPONOrgCore.project(events).map(function(r){var m=members.get(String(r.memberId)),paygroup=tp5SummaryPaygroup_(r,paygroups),pg=paygroups.filter(function(x){return String(x.id)===String(r.paygroupId||'');})[0],costCenter=tp5SummaryCostCenter_(r,paygroups);return Object.assign({},r,{paygroup:paygroup,department:String(r.department||pg&&pg.department||''),workOrder:String(r.workOrder||r.workOrderNumber||pg&&pg.workOrder||''),costCenter:costCenter,paygroupCostCenter:costCenter,hasWeeklyWorkSchedule:tp5HasWeeklySchedule_(m),memberKey:r.memberId,memberId:m&&m.memberNumber||r.memberId,memberName:m&&m.name||r.memberName});});
 var data=tiponSummarizePairs(sessions,0,8),from=String(q.from||''),to=String(q.to||'');
 tp5Must_((!from||/^\d{4}-\d{2}-\d{2}$/.test(from))&&(!to||/^\d{4}-\d{2}-\d{2}$/.test(to))&&!(from&&to&&to<from),'Select a valid date range.');
 data.rows=data.rows.filter(function(r){return (!from||r.day>=from)&&(!to||r.day<=to);});
 return tp5Reply_({summary:data.rows,excluded:data.excluded,summaryVersion:'1',nightWindow:'22:00–06:00 Asia/Manila',regularHoursPerDay:8});
}
function testTIPONAttendanceSummary(){
 var result=tiponSummarizePairs([{memberId:'TEST',timeIn:'2026-12-09T08:00:00+08:00',timeOut:'2026-12-09T13:00:00+08:00'},{memberId:'TEST',timeIn:'2026-12-09T14:00:00+08:00',timeOut:'2026-12-09T18:00:00+08:00'}]);
 if(result.rows.length!==2||result.rows[1].potentialOTMinutes!==60||result.rows[0].tagging!=='Per Hour')throw Error('Summary self-test failed');
 console.log('Summary self-test passed: two pairs, 8 regular hours, 1 overtime hour, Per Hour tagging.');
}

