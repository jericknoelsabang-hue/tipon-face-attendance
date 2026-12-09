/* Role-scoped, read-only timesheet preview. */
'use strict';
(()=>{
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hrs=min=>(Math.max(0,min)/60).toFixed(2);
let page=1;const LIMIT=10;
function summarize(records,interval=0,thresholdHours=8){
 const map=new Map(),round=Math.max(0,Number(interval)||0),limit=(Number(thresholdHours)||8)*60;let excluded=0;
 for(const r of records||[]){
  const a=Date.parse(r.timeIn),b=Date.parse(r.timeOut);
  if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a||b-a>86400000){excluded++;continue;}
  const id=String(r.memberId||'').trim(),day=TIPONCore.phStamp(r.timeIn).slice(0,10);
  if(!id||!day){excluded++;continue;}
  const k=id+'|'+day,v=map.get(k)||{memberId:id,memberName:String(r.memberName||'Name unavailable'),day,sessions:0,minutes:0};
  v.minutes+=(b-a)/60000;v.sessions++;map.set(k,v);
 }
 return {rows:[...map.values()].map(r=>{const roundedMinutes=round?Math.round(r.minutes/round)*round:r.minutes;return {...r,roundedMinutes,potentialOTMinutes:Math.max(0,roundedMinutes-limit)};}).sort((a,b)=>b.day.localeCompare(a.day)||a.memberName.localeCompare(b.memberName)),excluded};
}
function sourceRows(){
 if(!state.user)return [];
 const from=$('timesheetFrom')?.value||'',to=$('timesheetTo')?.value||'',q=String($('timesheetSearch')?.value||'').trim().toLowerCase();
 const valid=!(from&&to&&to<from);
 if($('timesheetDateError'))$('timesheetDateError').hidden=valid;
 if($('timesheetExport'))$('timesheetExport').disabled=!valid;
 if(!valid)throw Error('To Date cannot be earlier than From Date.');
 const names=new Map((state.members||[]).filter(m=>m&&m.id).map(m=>[String(m.id),String(m.name||'').trim()]));
 const sessions=projectTerminalLogEvents((state.punches||[]).filter(p=>!p.deleted&&p.reviewStatus!=='rejected'));
 return sessions.filter(r=>{
  if(!isAdmin()&&!TIPONOrgCore.inScope(state.user,r))return false;
  const stamp=r.timeIn||r.timeOut;if(!stamp||!Number.isFinite(Date.parse(stamp)))return false;
  const day=TIPONCore.phStamp(stamp).slice(0,10);
  if((from&&day<from)||(to&&day>to))return false;
  const name=attendanceMemberName(r,names);
  return !q||[name,r.memberName,r.memberId,memberNumberFor(r.memberId)].join(' ').toLowerCase().includes(q);
 }).map(r=>({...r,memberName:attendanceMemberName(r,names),memberId:memberNumberFor(r.memberId)}));
}
function current(){return summarize(sourceRows(),0,8);}
function render(){
 if(!$('timesheetPreview')||!state.user)return;
 try{
  const data=current(),pages=Math.max(1,Math.ceil(data.rows.length/LIMIT));page=Math.min(pages,Math.max(1,page));const from=(page-1)*LIMIT;
  $('timesheetPageCount').textContent='Showing '+(data.rows.length?from+1:0)+'–'+Math.min(from+LIMIT,data.rows.length)+' of '+data.rows.length+' timesheet records';
  $('timesheetRows').innerHTML=data.rows.slice(from,from+LIMIT).map(r=>'<tr>'+[r.memberName,r.memberId,r.day,r.sessions,hrs(r.minutes)].map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')||'<tr><td colspan="5">No completed shifts match the Timesheet filters.</td></tr>';
  $('timesheetPage').textContent='Page '+page+' of '+pages;$('timesheetPrev').disabled=page<=1;$('timesheetNext').disabled=page>=pages;
 }catch(e){page=1;$('timesheetPageCount').textContent='Showing 0 timesheet records';$('timesheetRows').innerHTML='<tr><td colspan="5">'+esc(e.message||String(e))+'</td></tr>';$('timesheetPage').textContent='Page 1 of 1';$('timesheetPrev').disabled=true;$('timesheetNext').disabled=true;}
}
function exportCsv(){
 let data;try{data=current();}catch(e){showToast(e.message||String(e),'error');return;}
 if(!data.rows.length){showToast('No completed shifts available for these filters.','info');return;}
 const cell=x=>{let v=String(x??'');if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';};
 const grid=[['Member Name','Member ID','Date','Sessions','Elapsed Hours'],...data.rows.map(r=>[r.memberName,r.memberId,r.day,r.sessions,hrs(r.minutes)])];
 const csv='\ufeff'+grid.map(row=>row.map(cell).join(',')).join('\r\n');
 downloadBlob('TIPON_Timesheet_Estimate_'+todayPH()+'.csv',new Blob([csv],{type:'text/csv;charset=utf-8'}));showToast('Timesheet CSV exported.','success');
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

/* Encoding App draft preview. No payroll posting or persistent member changes. */
(()=>{
'use strict';
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fields=['chapa','costCenter','dayType','batch','line','shift','breakMinutes','regular','ot','nd'];
const labels=['Chapa Number','Cost Center','Day Type','Batch Number','Line','Shift','Unpaid Break Minutes','Regular Hours (reviewed)','OT Hours (reviewed)','ND Hours (reviewed)'];
function build(sessions,mode){
 const rows=sessions.map((s,i)=>{
  const start=Date.parse(s.timeIn),end=Date.parse(s.timeOut);
  const flags=[];
  if(!s.memberId)flags.push('Missing Member ID');
  if(!s.paygroup)flags.push('Missing Paygroup');
  if(s.projectionIssue)flags.push('Conflicting punches');
  const valid=Number.isFinite(start)&&Number.isFinite(end)&&end>start&&end-start<=86400000;
  if(!valid)flags.push('Missing or invalid Time In/Out');
  return {...s,key:String(s.key||i),start,end,date:Number.isFinite(start)?new Date(start+28800000).toISOString().slice(0,10):'',elapsed:valid?(end-start)/3600000:null,flags,sessions:1};
 });
 for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){
  const a=rows[i],b=rows[j];
  if(a.memberId===b.memberId&&a.elapsed!==null&&b.elapsed!==null&&a.start<b.end&&b.start<a.end){a.flags.push('Overlapping sessions');b.flags.push('Overlapping sessions');}
 }
 if(mode!=='day')return rows;
 const grouped=new Map();
 for(const row of rows){
  const key=JSON.stringify([row.memberId,row.coop,row.platform,row.date,row.paygroupId||row.paygroup]);
  const list=grouped.get(key)||[];list.push(row);grouped.set(key,list);
 }
 return [...grouped.values()].flatMap(list=>{
  const assignments=new Set(list.map(r=>JSON.stringify([r.siteId||r.location,r.department,r.operationCode])));
  if(assignments.size>1)return list.map(r=>({...r,flags:[...r.flags,'Multiple assignments: confirm Per Hour tagging']}));
  const r={...list[0],key:list.map(x=>x.key).join('|'),sessions:list.length,flags:list.flatMap(x=>x.flags),elapsed:list.every(x=>x.elapsed!==null)?list.reduce((n,x)=>n+x.elapsed,0):null};
  r.timeIn=list.reduce((v,x)=>x.start<Date.parse(v)?x.timeIn:v,r.timeIn);
  r.timeOut=list.reduce((v,x)=>x.end>Date.parse(v)?x.timeOut:v,r.timeOut);
  return [r];
 });
}
function review(row,draft){
 const flags=[...row.flags];
 if(!String(draft.chapa||'').trim())flags.push('Map Chapa Number');
 if(!String(draft.dayType||'').trim())flags.push('Confirm Day Type');
 const values={};
 for(const f of ['breakMinutes','regular','ot','nd']){
  const raw=draft[f];values[f]=raw===''||raw==null?null:Number(raw);
  if(values[f]===null||!Number.isFinite(values[f])||values[f]<0)flags.push('Review '+labels[fields.indexOf(f)]);
 }
 const net=row.elapsed!==null&&values.breakMinutes!==null?row.elapsed-values.breakMinutes/60:null;
 if(net!==null&&net<0)flags.push('Break exceeds recorded time');
 if(values.regular>8)flags.push('Regular hours exceed 8');
 if(net!==null&&values.regular!==null&&values.ot!==null&&values.regular+values.ot>net+0.000001)flags.push('Regular + OT exceed net recorded hours');
 if(values.nd!==null&&values.regular!==null&&values.ot!==null&&values.nd>values.regular+values.ot)flags.push('ND exceeds reviewed working hours');
 return {net,flags:[...new Set(flags)]};
}
const csvCell=v=>'"'+String(v??'').replace(/^[=+\-@\t\r]/,"'$&").replace(/"/g,'""')+'"';
window.TIPONEncodingPreview=Object.freeze({build,review,csvCell});
let drafts=new Map(),rows=[],panel=null,owner='',fingerprint='',page=1;
const by=id=>document.getElementById(id);
const allowed=()=>state.user&&['admin','registrar','supervisor','processor'].includes(state.user.role);
function loadRows(){
 if(!allowed()){rows=[];drafts.clear();owner='';if(panel)panel.hidden=true;return;}
 panel.hidden=false;
 const identity=JSON.stringify([state.orgId,state.user.id]);
 const sources=projectTerminalLogEvents((state.punches||[]).filter(p=>!p.deleted&&p.reviewStatus!=='rejected')).filter(r=>isAdmin()||TIPONOrgCore.inScope(state.user,r));
 const stamp=JSON.stringify(sources);
 if(identity!==owner||stamp!==fingerprint){drafts.clear();owner=identity;fingerprint=stamp;}
 const from=by('encodingFrom').value,to=by('encodingTo').value;
 if(from&&to&&to<from)throw Error('To Date cannot be earlier than From Date.');
 const query=by('encodingSearch').value.trim().toLowerCase();
 const names=new Map((state.members||[]).map(m=>[String(m.id),m.name]));
 rows=build(sources.map(r=>({...r,memberName:attendanceMemberName(r,names),memberNumber:memberNumberFor(r.memberId)})),by('encodingMode').value).filter(r=>(!from||r.date>=from)&&(!to||r.date<=to)&&(!query||[r.memberName,r.memberNumber,r.paygroup].join(' ').toLowerCase().includes(query)));
}
function getDraft(r){if(!drafts.has(r.key))drafts.set(r.key,Object.fromEntries(fields.map(f=>[f,''])));return drafts.get(r.key);}
function result(r){
 const d=getDraft(r),res=review(r,d);
 const total=rows.filter(x=>x.memberId===r.memberId&&x.date===r.date).reduce((n,x)=>n+(Number(getDraft(x).regular)||0),0);
 if(total>8)res.flags.push('Member-day regular total exceeds 8');
 return res;
}
function render(){
 if(!panel)return;
 try{
 loadRows();if(!allowed())return;
 const pages=Math.max(1,Math.ceil(rows.length/10));page=Math.min(page,pages);
 by('encodingRows').innerHTML=rows.slice((page-1)*10,page*10).map((r,index)=>{
 const pos=(page-1)*10+index,d=getDraft(r),res=result(r);
 const basic=[r.memberName,r.memberNumber,r.date,r.paygroup,r.department,r.operationCode,r.location,r.timeIn,r.timeOut,r.sessions,r.elapsed===null?'':r.elapsed.toFixed(4)];
 return '<tr>'+basic.map(v=>'<td>'+escape(v||'—')+'</td>').join('')+fields.map((f,i)=>'<td><input data-row="'+pos+'" data-field="'+f+'" aria-label="'+labels[i]+' for '+escape(r.memberName)+'" '+(i>=6?'type="number" min="0" step="any"':'type="text" maxlength="80"')+' value="'+escape(d[f])+'" style="min-width:110px;width:130px"/></td>').join('')+'<td data-net="'+pos+'">'+(res.net===null?'—':res.net.toFixed(4))+'</td><td data-status="'+pos+'">'+escape(res.flags.join('; ')||'Draft — validation required')+'</td></tr>';
 }).join('')||'<tr><td colspan="23">No attendance sessions match these filters.</td></tr>';
 by('encodingStatus').textContent=rows.length+' draft rows · Page '+page+' of '+pages+' · Edits are temporary and reset on reload or attendance refresh.';
 by('encodingPrev').disabled=page<=1;by('encodingNext').disabled=page>=pages;by('encodingExport').disabled=!rows.length;
 }catch(e){rows=[];by('encodingRows').innerHTML='';by('encodingStatus').textContent=e.message;by('encodingExport').disabled=true;}
}
function exportDraft(){
 render();if(!allowed()||!rows.length)return;
 const headers=['Member Name','Member ID','Date','Paygroup','Department','Operation Code','Work Location','Time In','Time Out','Sessions','Elapsed Hours',...labels,'Net Recorded Hours','Review Flags','Tagging Mode','Status'];
 const grid=[headers,...rows.map(r=>{const d=getDraft(r),res=result(r);return [r.memberName,r.memberNumber,r.date,r.paygroup,r.department,r.operationCode,r.location,r.timeIn,r.timeOut,r.sessions,r.elapsed===null?'':r.elapsed.toFixed(4),...fields.map(f=>d[f]),res.net===null?'':res.net.toFixed(4),res.flags.join('; '),by('encodingMode').value,'DRAFT — NOT FOR PAYROLL IMPORT'];})];
 downloadBlob('KABILANG_Encoding_DRAFT_'+todayPH()+'.csv',new Blob(['\ufeff'+grid.map(r=>r.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
}
function mount(){
 const anchor=by('timesheetPreview');if(!anchor)return;
 panel=document.createElement('section');panel.className='panel table-panel';panel.id='encodingPreview';panel.hidden=true;
 panel.innerHTML='<h3>Encoding App Preview</h3><p>Prepare attendance hours and assignment details for review. Elapsed time includes breaks until you enter unpaid break minutes. Enter validated Regular, OT and ND hours; no payroll calculation or posting is performed.</p><div class="timesheet-toolbar"><label>Tagging preview<select id="encodingMode"><option value="hour">Per Hour — each session</option><option value="day">Per Day — same assignment combined</option></select></label><label>Member / Paygroup<input type="search" id="encodingSearch"/></label><label>From Date<input type="date" id="encodingFrom"/></label><label>To Date<input type="date" id="encodingTo"/></label><button type="button" class="btn quiet" id="encodingRefresh">Refresh Preview</button><button type="button" class="btn primary" id="encodingExport">Export Draft CSV</button></div><p>Chapa Number must be verified against the Encoding App. Cost Center, Batch, Line and Shift are optional until the paygroup requirements are confirmed. ND overlaps working hours and is not added to the total. Tagging selection here does not change the paygroup setup.</p><p id="encodingStatus" role="status"></p><div class="table-wrap"><table><thead><tr>'+['Member','Member ID','Date','Paygroup','Department','OP Code','Work Location','Time In','Time Out','Sessions','Elapsed Hours',...labels,'Net Recorded Hours','Review'].map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody id="encodingRows"></tbody></table></div><div class="admin-list-pager"><button type="button" class="btn quiet" id="encodingPrev">Previous</button><button type="button" class="btn quiet" id="encodingNext">Next</button></div>';
 anchor.after(panel);
 for(const id of ['encodingMode','encodingSearch','encodingFrom','encodingTo'])by(id).addEventListener('change',()=>{page=1;if(id==='encodingMode')drafts.clear();render();});
 by('encodingRefresh').addEventListener('click',render);by('encodingExport').addEventListener('click',exportDraft);
 by('encodingPrev').addEventListener('click',()=>{page=Math.max(1,page-1);render();});by('encodingNext').addEventListener('click',()=>{page++;render();});
 by('encodingRows').addEventListener('input',e=>{
 const input=e.target,row=rows[Number(input.dataset.row)],field=input.dataset.field;
 if(!allowed()||!row||!fields.includes(field))return;
 getDraft(row)[field]=input.value;
 for(const cell of panel.querySelectorAll('[data-status]')){const i=Number(cell.dataset.status),res=result(rows[i]);cell.textContent=res.flags.join('; ')||'Draft — validation required';panel.querySelector('[data-net="'+i+'"]').textContent=res.net===null?'—':res.net.toFixed(4);}
 });
 window.addEventListener('tipon:workspace-data-updated',render);
 // Existing sign-in/logout transitions change the workspace's hidden attribute.
 const workspace=by('appShell');
 if(workspace)new MutationObserver(render).observe(workspace,{attributes:true,attributeFilter:['hidden']});
 render();
}
document.addEventListener('DOMContentLoaded',mount);
})();
