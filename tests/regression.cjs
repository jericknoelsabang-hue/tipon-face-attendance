const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const Core=require('../core.js'),Org=require('../org-core.js'),Export=require('../exporter.js');
const source=name=>fs.readFileSync(require('node:path').join(__dirname,'..',name),'utf8');
const actor={id:'user-1',role:'registrar',coop:'Asiapro',platform:'IMG',username:'test-user'};
const event=(id,type,timestamp)=>({id,sessionId:'session-1',memberId:'TEST-1',memberName:'Synthetic Member',coop:'Asiapro',platform:'IMG',siteId:'site-1',type,timestamp,orgId:'org-1',cloudAck:true});
test('Authenticated new-organization login isolates IndexedDB and preserves the legacy attendance queue',async()=>{
 const app=source('app.js'),auth=source('auth.js'),workspace=source('organization.js');
 assert.match(app,/const TP5_ACTIVE_DB_KEY='tp5-active-organization-database-v1'/);
 assert.match(app,/function openDB\(name=currentOrganizationDatabaseName\(\)\)/);
 assert.match(app,/indexedDB\.open\(name,4\)/);
  assert.match(app,/punches\.createIndex\('memberId','memberId'\)/);
 assert.match(app,/if\(!freshOnlineLogin\|\|!navigator\.onLine\)/);
 assert.match(app,/await crypto\.subtle\.digest\('SHA-256'/);
 assert.match(app,/localStorage\.setItem\(TP5_ACTIVE_DB_KEY,scopedName\)/);
 assert.match(auth,/const switched=await ensureOrganizationDatabase\(session\.orgId/);
 assert.doesNotMatch(auth,/void remember\(current,challenge\.salt\)/);
 assert.match(auth,/if\(freshLogin&&session\.onlineVerified===true&&session\.salt&&session\.proof\)/);
 assert.match(workspace,/if\(bound&&bound\.orgId!==state\.orgId\)throw Error\('Organization storage isolation failed/);
 assert.doesNotMatch(app,/indexedDB\.deleteDatabase\(/);
 const functionBody=app.slice(app.indexOf('async function ensureOrganizationDatabase('),app.indexOf('function getAll(store)',app.indexOf('async function ensureOrganizationDatabase(')));
 assert.ok(functionBody.startsWith('async function ensureOrganizationDatabase('));
 const legacy={name:'legacy',meta:{'tp5-boundOrganization':{id:'tp5-boundOrganization',orgId:'old-org'}},outbox:[{id:'unsynced-old-punch'}],closed:false,close(){this.closed=true;}};
 const names=new Map(),prefs=new Map(),state={members:[{id:'old-member'}],punches:[{id:'old-event'}],sites:[],users:[],offices:[],schedules:[],accounts:[],devices:[],reviews:[],lastGPS:{accuracy:10}};
 const ctx={DB_NAME:'tipon-face-local-v1',TP5_ACTIVE_DB_KEY:'tp5-active-organization-database-v1',navigator:{onLine:true},
  crypto:require('node:crypto').webcrypto,TextEncoder,state,db:legacy,
  localStorage:{setItem:(k,v)=>prefs.set(k,v),getItem:k=>prefs.get(k)||null},
  async getOne(store,id){return ctx.db?.meta?.[id]||null;},
  async saveOne(store,record){ctx.db.meta[record.id]=record;},
  async initializeLocal(){ctx.state.deviceId='device-test';},
  async openDB(name){if(!names.has(name))names.set(name,{name,meta:{},outbox:[],close(){this.closed=true;}});return names.get(name);}
 };
 vm.createContext(ctx);
 vm.runInContext(functionBody,ctx);
 const changed=await ctx.ensureOrganizationDatabase('new-org',{freshOnlineLogin:true});
 assert.equal(changed,true);
 assert.equal(legacy.closed,true);
 assert.equal(legacy.outbox.length,1,'legacy offline outbox is never cleared');
 assert.equal(legacy.meta['tp5-boundOrganization'].orgId,'old-org');
 assert.equal(ctx.db.meta['tp5-boundOrganization'].orgId,'new-org');
 assert.equal(ctx.state.members.length,0);
 assert.equal(ctx.state.punches.length,0);
 assert.ok(ctx.db.name.startsWith('tipon-face-local-v1-org-'));
 assert.equal(prefs.get('tp5-active-organization-database-v1'),ctx.db.name);
 assert.equal(await ctx.ensureOrganizationDatabase('new-org',{freshOnlineLogin:true}),false);
 ctx.db=legacy;legacy.closed=false;ctx.navigator.onLine=false;
 await assert.rejects(ctx.ensureOrganizationDatabase('new-org',{freshOnlineLogin:true}),/Sign in online/);
 assert.equal(legacy.closed,false,'offline attempts cannot switch or delete the old database');
 ctx.navigator.onLine=true;
 await assert.rejects(ctx.ensureOrganizationDatabase('new-org',{freshOnlineLogin:false}),/Sign in online/);
});

test('Kiosk registration explains required approved Work Location and enforces fresh captured GPS',()=>{
 const auth=source('auth.js'),html=source('index.html');
 const start=auth.indexOf('  function kioskRegistrationErrorMessage(');
 const end=auth.indexOf('  function setKioskRegistrationStatus(',start);
 assert.ok(start>=0&&end>start);
 const ctx={String,Error,Object};
 vm.createContext(ctx);
 vm.runInContext(auth.slice(start,end)+'\nthis.translate=kioskRegistrationErrorMessage;',ctx);
 const message=ctx.translate({code:'GEOFENCE',message:'Physical Kiosk GPS must match a configured work location within 150 meters.'});
 assert.match(message,/Administrator: open Work Locations List/);
 assert.match(message,/150 meters/);
 const setup=ctx.translate({code:'KIOSK_SETUP_REQUIRED'});
 assert.match(setup,/new database has no approved Work Locations/);
 const other=ctx.translate({code:'USERNAME',message:'Username is already in use.'});
 assert.equal(other,'Username is already in use.');
 assert.match(auth,/registrationGpsCapturedAt>120000/);
 assert.match(auth,/registrationGpsCapturedAt=Date\.now\(\)/);
 assert.match(auth,/registrationGpsAccuracy=null;registrationGpsCapturedAt=0/);
 assert.match(auth,/setKioskRegistrationStatus\(message,true\)/);
 assert.doesNotMatch(auth,/setText\('registrationStatus',err\.message\)/);
 assert.match(html,/Admin setup required:<\/b> Log in as Administrator/);
 assert.match(html,/id="registerOfficeLat"[^>]+readonly/);
 assert.match(html,/id="registerOfficeLng"[^>]+readonly/);
 assert.match(html,/id="registrationStatus" role="status" aria-live="polite"/);
});

test('User Dashboard is denied; terminal and logs are allowed',()=>{
  assert.equal(Org.allowed(actor,'dashboard'),false);
  assert.equal(Org.allowed(actor,'scanner'),true);
  assert.equal(Org.allowed(actor,'terminalLogs'),true);
  assert.equal(Org.canUseTerminal({...actor,status:'disabled'}),false);
});
test('Time In/Out pairs across devices; duplicate and early punches are blocked',()=>{
  const input=event('in','IN','2026-10-28T23:00:00Z');
  const output={...event('out','OUT','2026-10-29T08:00:00Z'),deviceId:'other-device'};
  const row=Org.project([input,output])[0];
  assert.equal(row.timeIn,input.timestamp);assert.equal(row.timeOut,output.timestamp);
  assert.throws(()=>Core.transition([input],'TEST-1','in',Date.parse(output.timestamp)),/open Time In/i);
  assert.throws(()=>Core.transition([input],'TEST-1','out',Date.parse(input.timestamp)+1000),/90 seconds/);
  assert.equal(Core.transition([input],'TEST-1','out',Date.parse(output.timestamp)).type,'OUT');
  assert.equal(Org.project([{...input,deleted:true},{...output,deleted:true}]).length,0);
});
test('Backend correction normalizer removes duplicate directions before strict projection',()=>{
  const patch=source('backend-patch/AttendanceCorrection.gs');
  const start=patch.indexOf('function tp5ProjectAttendanceSafe_('),end=patch.indexOf('/** Apply the audited correction overlay',start);
  assert.ok(start>=0&&end>start);
  const ctx={TIPONOrgCore:{project(events){
    const keys=new Set();for(const item of events){const key=item.sessionId+'|'+item.type;assert.equal(keys.has(key),false);keys.add(key);}
    return events;
  }},Date,Map,Array,String,Number};
  vm.createContext(ctx);vm.runInContext(patch.slice(start,end),ctx);
  const events=[event('a','IN','2026-10-29T00:00:00Z'),event('b','IN','2026-10-29T00:01:00Z'),event('c','OUT','2026-10-29T08:00:00Z')];
  const projected=ctx.tp5ProjectAttendanceSafe_(events);
  assert.equal(projected.length,2);assert.equal(projected[0].id,'a');assert.equal(projected[1].id,'c');
});
test('Duplicate directions in one legacy session remain projectable for correction',()=>{
  const first={...event('in-first','IN','2026-10-29T00:00:00Z')};
  const duplicate={...event('in-duplicate','IN','2026-10-29T00:01:00Z')};
  const out1={...event('out-first','OUT','2026-10-29T08:00:00Z')};
  const out2={...event('out-duplicate','OUT','2026-10-29T08:05:00Z')};
  const row=Org.project([first,duplicate,out1,out2])[0];
  assert.equal(Date.parse(row.timeIn),Date.parse(first.timestamp));
  assert.equal(Date.parse(row.timeOut),Date.parse(out2.timestamp));
  assert.equal(row.eventIds.length,4);
});
test('Previous-day Time Out automatically starts the new Philippine day with Time In',()=>{
  const yesterdayOut=event('out-yesterday','OUT','2026-10-28T08:41:00Z');
  const now=Date.parse('2026-10-29T05:51:00Z');
  const tx=Core.transition([yesterdayOut],'TEST-1','out',now);
  assert.equal(tx.type,'IN');
  assert.equal(tx.mode,'in');
  assert.equal(tx.dateSwitched,true);
  assert.equal(tx.previousDay,'2026-10-28');
  assert.equal(tx.currentDay,'2026-10-29');
});
test('Same-day duplicate Time Out remains blocked after date-aware mode resolution',()=>{
  const todayOut=event('out-today','OUT','2026-10-29T05:30:00Z');
  assert.throws(()=>Core.transition([todayOut],'TEST-1','out',Date.parse('2026-10-29T05:51:00Z')),/Already timed out today/);
});
test('Multiple attendance sessions are allowed until eight completed duty hours',()=>{
  const day='2026-10-29',firstIn={...event('in-1','IN','2026-10-29T00:00:00Z'),sessionId:'session-1'},
    firstOut={...event('out-1','OUT','2026-10-29T04:00:00Z'),sessionId:'session-1'},
    secondIn={...event('in-2','IN','2026-10-29T05:00:00Z'),sessionId:'session-2'},
    secondOut={...event('out-2','OUT','2026-10-29T09:00:00Z'),sessionId:'session-2'},
    punches=[firstIn,firstOut,secondIn,secondOut];
  assert.equal(Core.workedDurationForDay(punches,'TEST-1',day),8*60*60*1000);
  assert.throws(()=>Core.transition(punches,'TEST-1','in',Date.parse('2026-10-29T09:02:00Z')),/8-hour duty limit/);
  assert.equal(Core.transition([firstIn,firstOut],'TEST-1','in',Date.parse('2026-10-29T04:02:00Z')).type,'IN');
});
test('Open sessions from other devices prevent duplicate Time In and choose one Time Out session',()=>{
  const first={...event('in-device-a','IN','2026-10-29T00:00:00Z'),sessionId:'session-a',deviceId:'device-a'},
    second={...event('in-device-b','IN','2026-10-29T00:01:00Z'),sessionId:'session-b',deviceId:'device-b'};
  assert.throws(()=>Core.transition([first,second],'TEST-1','in',Date.parse('2026-10-29T00:05:00Z')),/open Time In/i);
  assert.equal(Core.transition([first,second],'TEST-1','out',Date.parse('2026-10-29T02:00:00Z')).last.sessionId,'session-b');
});
test('Open overnight Time In from the previous Philippine date can still be closed with Time Out',()=>{
  const overnightIn=event('in-overnight','IN','2026-10-28T23:00:00Z');
  const tx=Core.transition([overnightIn],'TEST-1','out',Date.parse('2026-10-29T08:00:00Z'));
  assert.equal(tx.type,'OUT');
  assert.equal(tx.mode,'out');
  assert.equal(tx.dateSwitched,false);
});
test('Open-session attendance correction synchronizes a synthetic Time Out event',async()=>{
  const input={...event('open-in','IN','2026-10-28T01:00:00Z'),sessionId:'session-1'};
  const punches=[input];
  const outbox=[{id:'open-correction',type:'attendanceCorrections',orgId:'org-1',ownerId:actor.id,baseRev:0,value:{
    sessionId:'session-1',eventIds:['open-in'],reason:'Correct open shift',
    changes:{timeIn:'2026-10-28T01:00:00Z',timeOut:'2026-10-28T08:00:00Z'},
    original:{timeIn:input.timestamp,timeOut:''}
  }}];
  const tables={punches,outbox};
  const ctx={console,setTimeout,clearTimeout,Date,Map,Set,navigator:{onLine:true},
    state:{user:actor,orgId:'org-1',deviceId:'device',punches},$:()=>null,setText:()=>{},TIPONOrgCore:Org,
    TIPONAuth:{ensureOnline:async()=> 'token'},
    TIPONGitHubBridge:{request:async payload=>{assert.equal(payload.memberId,'TEST-1');return {ok:true,protocol:Org.PROTOCOL,correction:{
      sessionId:'session-1',timeIn:'2026-10-28T01:00:00Z',timeOut:'2026-10-28T08:00:00Z',createdOut:true,rev:1
    }};}},
    getAll:async name=>{assert.ok(tables[name],name);return tables[name];},
    getOne:async(name,id)=>{assert.ok(tables[name],'Invalid store '+name);return tables[name].find(x=>x.id===id);},
    OrgDB:{rawSave:async(name,item)=>{const i=tables[name].findIndex(x=>x.id===item.id);if(i>=0)tables[name][i]=item;else tables[name].push(item);},
      rawDelete:async(name,id)=>{const i=tables[name].findIndex(x=>x.id===id);if(i>=0)tables[name].splice(i,1);}}
  };
  ctx.window=ctx;vm.createContext(ctx);
  vm.runInContext(source('sync.js').replace('return {init,start,stop,kick','return {__flush:flush,init,start,stop,kick'),ctx);
  await ctx.TIPONSync.__flush();
  assert.equal(outbox.length,0);
  const output=punches.find(p=>p.type==='OUT');
  assert.ok(output);
  assert.equal(output.id,'attendance-correction-out:session-1');
  assert.equal(output.timestamp,'2026-10-28T08:00:00Z');
  assert.equal(output.cloudAck,true);
});
test('Synced attendance correction reads the punches store and reaches the server',async()=>{
  const punches=[event('in','IN','2026-10-28T23:00:00Z'),event('out','OUT','2026-10-29T08:00:00Z')];
  const outbox=[{id:'operation',type:'attendanceCorrections',orgId:'org-1',ownerId:actor.id,baseRev:0,value:{sessionId:'session-1',eventIds:['in','out'],reason:'Correct test clock',changes:{timeIn:'2026-10-28T23:05:00Z'}}}];
  const tables={punches,outbox};const calls=[];
  const ctx={console,setTimeout,clearTimeout,Date,Map,Set,navigator:{onLine:true},state:{user:actor,orgId:'org-1',deviceId:'device',punches},$:()=>null,setText:()=>{},TIPONOrgCore:Org,TIPONAuth:{ensureOnline:async()=> 'token'},TIPONGitHubBridge:{request:async payload=>{
    calls.push(payload);return {ok:true,protocol:Org.PROTOCOL,correction:{sessionId:'session-1',timeIn:'2026-10-28T23:05:00Z',timeOut:'2026-10-29T08:00:00Z',rev:1}};
  }},getAll:async name=>{assert.ok(tables[name],name);return tables[name];},getOne:async(name,id)=>{assert.ok(tables[name],'Invalid store '+name);return tables[name].find(x=>x.id===id);},OrgDB:{rawSave:async(name,item)=>{const i=tables[name].findIndex(x=>x.id===item.id);if(i>=0)tables[name][i]=item;else tables[name].push(item);},rawDelete:async(name,id)=>{const i=tables[name].findIndex(x=>x.id===id);if(i>=0)tables[name].splice(i,1);}}};
  ctx.window=ctx;vm.createContext(ctx);
  vm.runInContext(source('sync.js').replace('return {init,start,stop,kick','return {__flush:flush,init,start,stop,kick'),ctx);
  await ctx.TIPONSync.__flush();
  assert.equal(calls.length,1);assert.equal(calls[0].action,'attendanceCorrect');assert.equal(outbox.length,0);
  assert.equal(punches[0].timestamp,'2026-10-28T23:05:00Z');assert.equal(punches[0].correctionRev,1);
});
function backend(){
  const members=[{id:'TEST-1',name:'Synthetic Member',coop:'Asiapro',platform:'IMG',rev:2,template:{alg:'AES-GCM',iv:'existing',data:'encrypted'},active:true,siteIds:['site-1']}];
  const sites=[{id:'site-1',coop:'Asiapro',platform:'IMG'},{id:'site-2',coop:'Worklife',platform:'OCG'}];
  const writes=[],audits=[];
  const ctx={Date,Map,Set,Number,TIPONOrgCore:Org,tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});},tp5Find_:(type,id)=>(type==='members'?members:sites).find(x=>x.id===id),tp5Read_:type=>type==='sites'?sites:members,tp5ResolvePlatform_:x=>x,tp5SameLocations_:(a,b)=>JSON.stringify(a)===JSON.stringify(b),tp5OldLocations_:x=>x.siteIds,tp5MemberOpenSession_:()=>false,tp5Now_:()=>new Date().toISOString(),tp5Safe_:x=>x,tp5Reply_:x=>x,tp5Put_:(...args)=>writes.push(args),tp5Bump_:()=>3,tp5RefreshMemberDirectory_:()=>{},tp5Audit_:(...args)=>audits.push(args),tp5MemberLocationResult_:(actor,old,next,action)=>{writes.push(next);audits.push(action);return {member:next};},tp5LocationIds_:(actor,coop,platform,ids)=>{assert.ok(ids.length);return ids;},tp5PaygroupIds_:(ids)=>Array.isArray(ids)?ids:[],tp5SamePaygroupIds_:(a,b)=>JSON.stringify(a||[])===JSON.stringify(b||[]),tp5Admin_:actor=>{if(actor.role!=='admin')throw Object.assign(Error('Administrator required.'),{code:'FORBIDDEN'});},tp5AllEvents_:()=>[]};
  vm.createContext(ctx);vm.runInContext(source('backend-patch/MemberFaceTransfer.gs'),ctx);vm.runInContext(source('backend-patch/MemberLocationEdit.gs'),ctx);return {ctx,members,writes,audits};
}
function attendanceCorrectionBackend(rawEvents){
  const operations=[],audits=[],projections=[],properties=new Map();
  const ctx={Date,Map,Set,Number,TIPONOrgCore:Org,SpreadsheetApp:{flush:()=>{}},
    tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});},
    tp5Read_:type=>type==='operations'?operations:[],
    tp5Find_:(type,id)=>type==='operations'?operations.find(x=>x.id===id)||null:null,
    tp5AllEvents_:()=>rawEvents,
    tp5Now_:()=>new Date().toISOString(),
    tp5Put_:(type,value)=>{if(type==='operations'){const i=operations.findIndex(x=>x.id===value.id);if(i>=0)operations[i]=value;else operations.push(value);}},
    tp5Props_:()=>({getProperty:key=>properties.get(key)||null,setProperty:(key,value)=>properties.set(key,value)}),
    tp5Bump_:()=>{},tp5Audit_:(...args)=>audits.push(args),
    tp5WriteProjection_:row=>projections.push(row),
    tp5ReportSheet_:()=>({getRange:()=>({clearContent:()=>{}})}),
    tp5Reply_:value=>value
  };
  vm.createContext(ctx);vm.runInContext(source('backend-patch/AttendanceCorrection.gs'),ctx);
  return {ctx,operations,audits,projections,rawEvents};
}
test('Attendance correction can add a missing Time Out and synchronizes the corrected session view',()=>{
  const input={...event('open-in','IN','2026-10-28T01:00:00Z'),sessionId:'session-1'};
  const fixture=attendanceCorrectionBackend([input]);
  const reply=fixture.ctx.tp5AttendanceCorrect_(actor,{sessionId:'session-1',memberId:'TEST-1',baseRev:0,
    changes:{timeIn:'2026-10-28T01:00:00Z',timeOut:'2026-10-28T08:00:00Z'},delete:false,reason:'Fix open shift'});
  assert.equal(reply.correction.createdOut,true);
  const corrected=fixture.ctx.tp5ApplyAttendanceCorrections_(fixture.rawEvents);
  assert.equal(corrected.length,2);
  assert.equal(corrected[1].id,'attendance-correction-out:session-1');
  assert.equal(corrected[1].type,'OUT');
  assert.equal(Org.project(corrected.filter(e=>!e.deleted))[0].timeOut,'2026-10-28T08:00:00Z');
  assert.ok(fixture.projections.length);
});
test('Attendance correction can delete an open session without erasing the raw event',()=>{
  const input={...event('open-in','IN','2026-10-28T01:00:00Z'),sessionId:'session-1'};
  const fixture=attendanceCorrectionBackend([input]);
  const reply=fixture.ctx.tp5AttendanceCorrect_(actor,{sessionId:'session-1',memberId:'TEST-1',baseRev:0,changes:{},delete:true,reason:'Remove bad punch'});
  assert.equal(reply.correction.deleted,true);
  assert.equal(fixture.rawEvents.length,1);
  assert.equal(fixture.ctx.tp5ApplyAttendanceCorrections_(fixture.rawEvents).filter(e=>!e.deleted).length,0);
});
test('Absenteeism with blank filters includes all history and flags open sessions and scheduled AWOL',()=>{
  const members=[
    {id:'M1',name:'Open Member',coop:'Asiapro',active:true,template:{},createdAt:'2026-10-26T00:00:00Z',siteId:'site-1'},
    {id:'M2',name:'Scheduled Member',coop:'Asiapro',active:true,template:{},createdAt:'2026-10-27T00:00:00Z',siteId:'site-1',requiresSchedule:true}
  ];
  const sites=[{id:'site-1',name:'Test Location',coop:'Asiapro',platform:'IMG'}];
  const events=[
    {...event('in-1','IN','2026-10-26T01:00:00Z'),memberId:'M1',sessionId:'s1'},
    {...event('out-1','OUT','2026-10-26T08:00:00Z'),memberId:'M1',sessionId:'s1'},
    {...event('in-open','IN','2026-10-28T01:00:00Z'),memberId:'M1',sessionId:'s2'}
  ];
  const ctx={Date,Map,Set,Number,Math,Intl,state:{user:{role:'admin'}},console,
    TIPONOrgCore:{scheduled:(member,site,day)=>member.requiresSchedule?{kind:'REQUIRED',end:Date.parse(day+'T00:00:00Z')}:{kind:'UNSCHEDULED'}},
    document:{readyState:'complete',getElementById:()=>null}};
  ctx.window=ctx;vm.createContext(ctx);vm.runInContext(source('absenteeism.js'),ctx);
  const data=ctx.TIPONAbsenteeism.compute(members,sites,events,[],'','',Date.parse('2026-10-29T12:00:00Z'),'');
  assert.equal(JSON.stringify(data.rows.map(row=>row.day)),JSON.stringify(['2026-10-26','2026-10-27','2026-10-28','2026-10-29']));
  assert.equal(data.summary.open,1);
  assert.equal(data.summary.awolCount,1);
  assert.ok(data.rows[2].openSessions.some(session=>session.member.id==='M1'));
  assert.equal(data.rows[3].openSessions.length,0);
  assert.ok(data.rows[3].awolMembers.some(member=>member.id==='M2'));
});
test('New User member enrollment inherits approved Cooperative and BP while existing-member transfer remains editable',async()=>{
 const org=source('organization.js'),start=org.indexOf('openMemberForm=async function(member){'),end=org.indexOf('openSiteForm=function(site){',start);
 assert.ok(start>=0&&end>start);
 const nodes={
  memberCoop:{value:'',disabled:false},
  memberPlatform:{value:'',disabled:false,options:[],append(option){this.options.push(option);}},
  memberForm:{querySelector:()=>({disabled:false})}
 };
 const state={user:{role:'registrar',coop:'Asiapro',platform:'AP Cons'},sites:[],orgId:'org-1'};
 let siteCalls=0;
 const ctx={state,canEdit:()=>true,originalOpenMember:()=>{},fillCoopSelect:()=>{},
  TIPONPlatforms:{fillScoped:(coopId,platformId,preferred)=>{nodes[platformId].value=preferred||'';}},
  TIPONOrgCore:{platformKey:value=>String(value||'').normalize('NFKC').replace(/\\s+/g,' ').trim().toLowerCase()},
  document:{createElement:()=>({value:'',textContent:''})},
  $:id=>nodes[id]||null,fillMemberSites:()=>{siteCalls++;},
  getOne:async()=>null,navigator:{onLine:false},console};
 vm.createContext(ctx);vm.runInContext(org.slice(start,end),ctx);
 await ctx.openMemberForm(null);
 assert.equal(nodes.memberCoop.value,'Asiapro');
 assert.equal(nodes.memberPlatform.value,'AP Cons');
 assert.equal(nodes.memberCoop.disabled,true);
 assert.equal(nodes.memberPlatform.disabled,true);
 assert.equal(siteCalls,1);
 await ctx.openMemberForm({id:'M1',coop:'Worklife',platform:'OCG',siteIds:['S1']});
 assert.equal(nodes.memberCoop.value,'Worklife');
 assert.equal(nodes.memberPlatform.value,'OCG');
 assert.equal(nodes.memberCoop.disabled,false);
 assert.equal(nodes.memberPlatform.disabled,false);
});
test('Registrar member enrollment accepts only the exact account MPC/BP when local BP options are stale',()=>{
 const app=source('app.js'),start=app.indexOf('function memberPlatformAllowedForEnrollment('),end=app.indexOf('async function persistMemberForm(',start);
 assert.ok(start>=0&&end>start);
 const ctx={TIPONPlatforms:{optionsForCoop:()=>[]},
  TIPONOrgCore:{platformKey:value=>String(value||'').normalize('NFKC').replace(/\\s+/g,' ').trim().toLowerCase()},
  state:{user:{role:'registrar',coop:'Asiapro',platform:'AP Cons'}}};
 vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
 assert.equal(ctx.memberPlatformAllowedForEnrollment('Asiapro','AP Cons'),true);
 assert.equal(ctx.memberPlatformAllowedForEnrollment('Asiapro','IMG'),false);
 assert.equal(ctx.memberPlatformAllowedForEnrollment('Worklife','AP Cons'),false);
});
test('User transfers an in-scope member to valid selected Cooperative/BP without changing face data',()=>{
  const {ctx,members}=backend();const old=members[0];
  const r=ctx.tp5TransferUpdate_(actor,{memberId:old.id,baseRev:2,changes:{name:old.name,coop:'Worklife',platform:'OCG',siteIds:['site-2']}});
  assert.equal(r.member.coop,'Worklife');assert.equal(r.member.rev,3);assert.equal(r.member.template,old.template);
  assert.throws(()=>ctx.tp5TransferUpdate_({...actor,coop:'Worklife'},{memberId:old.id,baseRev:2,changes:{}}),/outside your approved scope/);
  assert.throws(()=>ctx.tp5TransferUpdate_(actor,{memberId:old.id,baseRev:1,changes:{}}),/Member changed/);
  assert.throws(()=>ctx.tp5TransferUpdate_(actor,{memberId:old.id,baseRev:2,changes:{name:old.name,coop:'Worklife',platform:'OCG',siteIds:[]}}),/Assigned Work Locations/);
});
test('Legacy member transfer route saves an existing member work schedule without changing face data',()=>{
  const {ctx,members}=backend(),old=members[0];
  const workSchedule={enabled:true,days:[1,2,3,4,5],start:'07:00',end:'16:00',grace:5};
  const r=ctx.tp5TransferUpdate_(actor,{memberId:old.id,baseRev:2,changes:{name:old.name,memberNumber:old.id,coop:'Asiapro',platform:'IMG',siteIds:['site-1'],workSchedule}});
  assert.deepEqual(JSON.parse(JSON.stringify(r.member.workSchedule)),workSchedule);
  assert.equal(r.member.template,old.template);
});
test('Existing-member face update validates role, revision, consent, encrypted template and audit',()=>{
  const {ctx,members,writes,audits}=backend();const old=members[0];
  const q={memberId:old.id,baseRev:2,changes:{name:old.name,coop:old.coop,platform:old.platform,siteIds:['site-1'],template:{alg:'AES-GCM',iv:'iv',data:'new-encrypted'},consentAt:new Date().toISOString()}};
  assert.throws(()=>ctx.tp5MemberFaceUpdate_({...actor,role:'kiosk'},q),/enrollment User/);
  assert.throws(()=>ctx.tp5MemberFaceUpdate_(actor,{...q,baseRev:1}),/Member changed/);
  assert.throws(()=>ctx.tp5MemberFaceUpdate_(actor,{...q,changes:{...q.changes,consentAt:'invalid'}}),/consent/);
  const result=ctx.tp5MemberFaceUpdate_(actor,q);assert.equal(result.member.faceEnrollmentStatus,'enrolled');assert.equal(result.member.enrolledBy,actor.id);assert.equal(writes.length,1);assert.equal(audits.length,1);
});
test('No duplicate Edit or Full Screen handlers; three-capture control and required picker exist',()=>{
  const app=source('app.js'),html=source('index.html');
  assert.equal((app.match(/(?:async )?function editAttendanceFromLog\(/g)||[]).length,1);
  assert.equal((app.match(/attach\('kioskFullscreen','click'/g)||[]).length,0);
  assert.match(html,/id="memberSiteSummary"[^>]+aria-required="true"/);
  assert.match(html,/id="captureEnrollmentSample"/);
  assert.match(app,/if\(!siteIds.length\)/);
});
test('Fully closed eyes advance the blink challenge; a stationary face cannot pass',()=>{
  const ctx={console,Date,Math,Number,Array,crypto:{getRandomValues:a=>{a[0]=0;return a;}},state:{},navigator:{onLine:true},$:()=>null,speakTerminal:()=>{},loadFaceModels:async()=>{},startScanner:async()=>{},stopScanner:async()=>{},beginEnrollment:async()=>{},scanTick:()=>{},enrollTick:()=>{},blinkRatio:f=>f.ratio};
  ctx.window=ctx;vm.createContext(ctx);vm.runInContext(source('liveness-guard.js'),ctx);
  const face=(ratio,yaw=0)=>{const positions=Array.from({length:68},()=>({x:0,y:0}));positions[36]={x:0,y:0};positions[45]={x:100,y:0};positions[30]={x:50+yaw*100,y:20};return {ratio,landmarks:{positions}};};
  const c=ctx.TIPONLiveness.challenge(),t=c.started;
  ctx.TIPONLiveness.advance(c,face(.25),t+100);ctx.TIPONLiveness.advance(c,face(.25),t+250);
  ctx.TIPONLiveness.advance(c,face(.02),t+450);assert.equal(c.closed,true);
  ctx.TIPONLiveness.advance(c,face(.25),t+750);assert.equal(c.step,1);
  ctx.TIPONLiveness.advance(c,face(.25),t+900);ctx.TIPONLiveness.advance(c,face(.25),t+1050);
  assert.equal(ctx.TIPONLiveness.advance(c,face(.25,.16),t+1300).ok,true);
  const staticFace=ctx.TIPONLiveness.challenge();for(let i=1;i<=20;i++)ctx.TIPONLiveness.advance(staticFace,face(.25),staticFace.started+i*150);
  assert.equal(staticFace.passed,false);
});
test('Attendance uses three-frame identity verification while enrollment requires no blink',()=>{
  const app=source('app.js'),liveness=source('liveness-guard.js'),html=source('index.html');
  assert.match(app,/const SCAN_DELAY_MS=320;/);
  const start=app.indexOf('async function scanTick(){'),end=app.indexOf('function canQueueUnresolvedTimeOut(');
  assert.ok(start>=0&&end>start);
  const scanner=app.slice(start,end);
  assert.match(scanner,/if\(state\.scanCandidateCount>=FACE_CONFIRM_FRAMES\)/);
  assert.match(scanner,/await recordRecognizedFace\(member,verdict\.distance,evidence\)/);
  assert.match(scanner,/verifiedFaceEvidence\(evidence,member\.id\)/);
  assert.doesNotMatch(scanner,/blinkChallenge|livenessProof/);
  assert.doesNotMatch(liveness,/scanTick=async function\(\)/);
  const captureFlow=liveness.slice(liveness.indexOf('const ENROLL_SAMPLE_INTERVAL_MS='),liveness.indexOf('window.TIPONLiveness='));
  assert.match(captureFlow,/await autoCaptureEnrollmentSample\(descriptor,run\)/);
  assert.doesNotMatch(captureFlow,/enrollLiveness|blinkRatio\(|advance\(/);
  const record=app.slice(app.indexOf('async function recordRecognizedFace('),app.indexOf('async function recordRecognizedFace(')+500);
  assert.doesNotMatch(record,/Live Verification Required|const proof/);
  assert.match(html,/liveness-guard\.js\?v=\d+/);
});
test('Biometric matcher rejects ambiguous labels, overlapping templates, weak and inconsistent faces',()=>{
 const app=source('app.js');
 const constants=app.slice(app.indexOf('const MATCH_LIMIT='),app.indexOf('const SCAN_DELAY_MS='));
 const functions=app.slice(app.indexOf('function euclidean('),app.indexOf('async function startScanner('));
 const context={Array,ArrayBuffer,Number,String,Math,state:{members:[]}};
 vm.createContext(context);
 vm.runInContext(constants+'\n'+functions+'\nthis.match={nearestMember,faceMatchVerdict,faceTemplateCollision,verifiedFaceEvidence};',context);
 const vec=n=>Array(128).fill(n);
 const person=(id,center)=>({id,name:'Synthetic member '+id,active:true,
  descriptors:[vec(center),vec(center+.002),vec(center+.004)]});
 const jerick=person('J',0),unrelated=person('U',.1);
 context.state.members=[jerick,unrelated];
 const recognized=context.match.faceMatchVerdict(context.match.nearestMember(vec(.003)));
 assert.equal(recognized.ok,true);
 assert.equal(recognized.member.id,'J');
 assert.equal(context.match.verifiedFaceEvidence([vec(.001),vec(.002),vec(.003)],'J'),true);
 assert.equal(context.match.faceMatchVerdict(context.match.nearestMember(vec(.045))).ok,false,
  'a single weak match must not count as confirmed identity');
 // A different face copied into even ONE of a member's templates is not enough.
 const corrupted={id:'C',active:true,descriptors:[vec(.002),vec(.1),vec(.11)]};
 context.state.members=[jerick,corrupted];
 assert.equal(context.match.faceMatchVerdict(context.match.nearestMember(vec(.001))).ok,false,
  'one copied reference creates a cross-member ambiguity');
 assert.equal(context.match.faceTemplateCollision(jerick),true);
 const almaz=person('A',.03);
 context.state.members=[jerick,almaz];
 assert.equal(context.match.faceMatchVerdict(context.match.nearestMember(vec(.029))).ok,false,
  'a similar candidate must not be announced as a verified member');
 assert.equal(context.match.faceTemplateCollision(jerick),true);
 assert.equal(context.match.verifiedFaceEvidence([vec(0),vec(.001),vec(.002)],'J'),false);
 context.state.members=[jerick,unrelated];
 assert.equal(context.match.verifiedFaceEvidence([vec(.001),vec(.002),vec(.101)],'J'),false,
  'one camera frame matching a second person must block a punch');
 assert.equal(context.match.verifiedFaceEvidence([vec(.001),vec(.002)],'J'),false,
  'two frames are insufficient for attendance');
 const scanner=app.slice(app.indexOf('async function scanTick(){'),app.indexOf('function canQueueUnresolvedTimeOut('));
 assert.match(scanner,/if\(!verifiedFaceEvidence\(evidence,member\.id\)\)/);
 assert.doesNotMatch(scanner,/Closest registered face:/);
 assert.doesNotMatch(scanner,/Face detected: \$\{member\.name\}/);
 const saver=app.slice(app.indexOf('async function recordRecognizedFace('),app.indexOf('function commitPunch('));
 assert.doesNotMatch(saver,/await loadCollections\(\)/);
 assert.match(saver,/verifiedFaceEvidence\(faceEvidence,member\.id\)/);
 assert.match(saver,/await commitPunch\(punch,mode\)/);
});

test('Fast Face Terminal combines GPS with one bounded central sync without weakening checks',async()=>{
 const app=source('app.js'),sync=source('sync.js');
 const helper=app.slice(app.indexOf('async function fastAttendanceLedgerRead('),app.indexOf('async function recordRecognizedFace('));
 assert.ok(helper.startsWith('async function fastAttendanceLedgerRead('));
 let n=0;const ctx={Promise,setTimeout,clearTimeout,navigator:{onLine:true},TIPONSync:{run(){n++;return new Promise(()=>{});}}};
 vm.createContext(ctx);vm.runInContext(helper,ctx);
 const t=Date.now(),slow=await ctx.fastAttendanceLedgerRead(30);
 assert.equal(slow.readOk,false);assert.equal(slow.timedOut,true);
 assert.equal(n,1);assert.ok(Date.now()-t<500);
 ctx.TIPONSync.run=()=>{n++;return Promise.resolve({ok:true,readOk:true});};
 assert.equal((await ctx.fastAttendanceLedgerRead(300)).readOk,true);
 ctx.navigator.onLine=false;
 assert.equal((await ctx.fastAttendanceLedgerRead(300)).readOk,false);
 assert.equal(n,2);
 const body=app.slice(app.indexOf('async function recordRecognizedFace('),app.indexOf('function commitPunch('));
 assert.match(body,/const gpsOutcome=readGPS\(\)\.then\(gps=>\(\{gps\}\),error=>\(\{error\}\)\)/);
 assert.match(body,/const refreshed=await fastAttendanceLedgerRead\(20000,member\.id\)/);
 assert.match(body,/const gpsResult=await gpsOutcome/);
 assert.doesNotMatch(body,/await TIPONSync\.submitPendingNow\(/);
 assert.match(body,/transitionWithAttendanceRecovery\(relevantPunches,member\.id,mode,centralReadOk\)/);
 assert.match(app,/TIPONCore\.transition\(punches,memberId,mode,clock\(\),COOLDOWN_MS\)/);
 assert.match(body,/gps\.accuracy<=gpsAccuracyLimit\(radius\)/);
 assert.match(body,/x\.distance<=radius/);
 assert.match(body,/await commitPunch\(punch,mode\)/);
 assert.match(body,/const syncPending=!centralReadOk/);
 assert.match(body,/window\.TIPONSync\?\.kick\(\)/);
 assert.match(sync,/if\(ready&&!state\.scanBusy\)updateScanResult\('Member directory ready'/);
});

test('Attendance preflight merges incremental events without full sync for another member pending punch',async()=>{
 const src=source('sync.js'),start=src.indexOf('  async function pull('),end=src.indexOf('  async function recoverUnsupportedMetadataEdits(',start);
 assert.ok(start>=0&&end>start);
 const local={...event('local-in','IN','2026-12-14T08:00:00.000Z'),memberId:'OTHER-MEMBER',deviceId:'device-1',cloudAck:false};
 const remote={...event('remote-out','OUT','2026-12-14T09:00:00.000Z'),memberId:'TARGET-MEMBER',deviceId:'device-2',cloudAck:true};
 const meta=new Map([['ledger',{id:'ledger',cursor:10,eventVersion:1}],['catalog',{id:'catalog',complete:true,version:5,refreshedAt:Date.now()}]]);
 const punches=new Map([[local.id,local]]),state={orgId:'org-1',deviceId:'device-1',user:{id:'user-1',role:'registrar',coop:'Asiapro',platform:'AP Cons',version:1,siteIds:[]},punches:[local],devices:[]};
 let apiCalls=0,runCalls=0,catalogCalls=0;
 const ctx={state,Date,Number,String,Array,Object,Map,Set,Promise,Math,
  document:{hidden:false},stopped:false,activeRun:null,forceCatalogRefresh:false,cachedOutbox:[],eventVersionSupported:null,
  navigator:{onLine:true},TIPONOrgCore:{platformKey:value=>String(value||'').toLowerCase()},
  TIPONAuth:{ensureOnline:async()=>{}},cursorId:()=>'ledger',catalogId:()=>'catalog',
  TIPONAPI:{call:async request=>{apiCalls++;assert.equal(request.action,'poll');assert.equal(request.cursor,10);return {events:[remote],cursor:11,eventVersion:1,catalogVersion:5,more:false,devices:[]};}},
  getOne:async(store,id)=>store==='meta'?meta.get(id):punches.get(id),
  OrgDB:{rawSave:async(store,item)=>{if(store==='meta')meta.set(item.id,item);else if(store==='punches')punches.set(item.id,item);}},
  pullCatalog:async()=>{catalogCalls++;},loadCollections:async()=>{},
  run:async()=>{runCalls++;return {ok:true,readOk:true};}};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);
 const result=await ctx.checkAttendance('TARGET-MEMBER');
 assert.equal(result.readOk,true);assert.equal(runCalls,0);assert.equal(apiCalls,1);assert.equal(catalogCalls,0);
 assert.ok(state.punches.some(p=>p.id==='remote-out'));
 assert.equal(meta.get('ledger').cursor,11);
});
test('Attendance preflight flushes a pending punch for the same member before another attempt',async()=>{
 const src=source('sync.js'),start=src.indexOf('  async function pull('),end=src.indexOf('  async function recoverUnsupportedMetadataEdits(',start);
 const local={...event('local-in','IN','2026-12-14T08:00:00.000Z'),memberId:'TARGET-MEMBER',deviceId:'device-1',cloudAck:false};
 const state={orgId:'org-1',deviceId:'device-1',user:{id:'user-1'},punches:[local]};
 let runCalls=0,apiCalls=0;
 const ctx={state,Date,Number,String,Array,Object,Map,Set,Promise,Math,document:{hidden:false},stopped:false,activeRun:null,forceCatalogRefresh:false,cachedOutbox:[],eventVersionSupported:null,navigator:{onLine:true},
  cursorId:()=>'ledger',catalogId:()=>'catalog',getOne:async()=>({complete:true,version:5,refreshedAt:Date.now(),cursor:10,eventVersion:1}),
  TIPONAuth:{ensureOnline:async()=>{}},TIPONAPI:{call:async()=>{apiCalls++;return {};}},
  OrgDB:{rawSave:async()=>{}},pullCatalog:async()=>{},loadCollections:async()=>{},
  run:async()=>{runCalls++;return {ok:true,readOk:true};}};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);
 const result=await ctx.checkAttendance('TARGET-MEMBER');
 assert.equal(result.readOk,true);assert.equal(runCalls,1);assert.equal(apiCalls,0);
});
test('Attendance punch commit reads only the indexed member history',async()=>{
 const app=source('app.js'),start=app.indexOf('function commitPunch('),end=app.indexOf('function eyeAspectRatio(',start);
 assert.ok(start>=0&&end>start);
 let indexedKey='',storeGetAllCalls=0,added=null,normalized=[];
 const request={result:[],onsuccess:null,onerror:null};
 const store={indexNames:{contains:name=>name==='memberId'},index:name=>({getAll:key=>{assert.equal(name,'memberId');indexedKey=key;return request;}}),
  getAll(){storeGetAllCalls++;return request;},add:value=>{added=value;}};
 const tx={objectStore:()=>store,abort(){this.onabort?.();},oncomplete:null,onabort:null,onerror:null};
 const ctx={db:{transaction:()=>tx},state:{orgId:'org-1',deviceId:'device-1'},COOLDOWN_MS:90000,Date,String,Number,Map,Error,Promise,
  TIPONCore:{normalize:rows=>{normalized=rows;return rows;},transition:()=>({type:'IN',last:null})}};
 vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
 const punch={id:'new-in',orgId:'org-1',memberId:'TARGET-MEMBER',type:'IN',timestamp:'2026-12-14T09:00:00.000Z'};
 const saved=ctx.commitPunch(punch,'in');
 request.result=[{id:'prior-in',orgId:'org-1',memberId:'TARGET-MEMBER',type:'OUT',timestamp:'2026-12-14T08:00:00.000Z'},
  {id:'other-member',orgId:'org-1',memberId:'OTHER-MEMBER',type:'IN',timestamp:'2026-12-14T08:30:00.000Z'}];
 request.onsuccess();tx.oncomplete();
 await saved;
 assert.equal(indexedKey,'TARGET-MEMBER');assert.equal(storeGetAllCalls,0);
 assert.equal(normalized.length,1);assert.equal(normalized[0].memberId,'TARGET-MEMBER');assert.equal(added,punch);
});
test('Attendance recording does not reload all collections or render hidden reports after every punch',()=>{
 const app=source('app.js'),start=app.indexOf('async function recordRecognizedFace('),end=app.indexOf('function commitPunch(',start);
 const flow=app.slice(start,end);
 assert.doesNotMatch(flow,/await loadCollections\(\)/);
 assert.match(flow,/state\.punches\.unshift\(punch\)/);
 assert.match(flow,/if\(state\.page==='terminalLogs'\)renderTerminalLogs\(\)/);
 assert.match(flow,/if\(state\.page==='dashboard'\)renderDashboard\(\)/);
 assert.match(app,/indexedDB\.open\(name,4\)/);
 assert.match(app,/punches\.createIndex\('memberId','memberId'\)/);
});
test('500-meter worksite radius accepts a 151-meter fix while default radius remains strict',()=>{
 const site={lat:0,lng:0,radius:500};
 assert.ok(Org.gps(site,{lat:0,lng:.001,accuracy:151})>0);
 assert.throws(()=>Org.gps({...site,radius:150},{lat:0,lng:.001,accuracy:151}),/too inaccurate/);
 assert.throws(()=>Org.gps(site,{lat:0,lng:.001,accuracy:201}),/too inaccurate/);
});
test('Attendance reuses a recent accurate GPS watch fix without waiting for another position',async()=>{
  const app=source('app.js'),start=app.indexOf('function usableAttendanceGPS('),end=app.indexOf('function startGPSWatch(){',start);
  assert.ok(start>=0&&end>start);
  const cached={latitude:14.575347,longitude:121.063125,accuracy:68,timestamp:Date.now()-5000};
  let calls=0;
  const ctx={Date,Promise,Error,Number,Math,GPS_MAX_ACCURACY:80,GPS_ABSOLUTE_MAX_ACCURACY:200,state:{lastGPS:cached,page:'scanner'},
    navigator:{geolocation:{getCurrentPosition(){calls++;}}},renderTerminal:()=>{}};
  vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
  const gps=await ctx.readGPS();
  assert.equal(gps.latitude,cached.latitude);assert.equal(gps.longitude,cached.longitude);
  assert.equal(gps.accuracy,68);assert.equal(calls,0);
});
test('Attendance GPS refresh waits at most eight seconds and falls back to a recent accurate watch fix',async()=>{
  const app=source('app.js'),start=app.indexOf('function usableAttendanceGPS('),end=app.indexOf('function startGPSWatch(){',start);
  const cached={latitude:14.575347,longitude:121.063125,accuracy:68,timestamp:Date.now()-27000};
  let options;
  const ctx={Date,Promise,Error,Number,Math,GPS_MAX_ACCURACY:80,GPS_ABSOLUTE_MAX_ACCURACY:200,state:{lastGPS:cached,page:'scanner'},
    navigator:{geolocation:{getCurrentPosition:(success,failure,opts)=>{options=opts;failure({code:3});}}},renderTerminal:()=>{}};
  vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
  const gps=await ctx.readGPS();
  assert.equal(options.timeout,8000);assert.equal(options.maximumAge,5000);
  assert.equal(gps.latitude,cached.latitude);assert.equal(gps.accuracy,68);
});
test('Attendance GPS refuses an expired fallback when fresh location acquisition times out',async()=>{
  const app=source('app.js'),start=app.indexOf('function usableAttendanceGPS('),end=app.indexOf('function startGPSWatch(){',start);
  const cached={latitude:14.575347,longitude:121.063125,accuracy:68,timestamp:Date.now()-60000};
  const ctx={Date,Promise,Error,Number,Math,GPS_MAX_ACCURACY:80,GPS_ABSOLUTE_MAX_ACCURACY:200,state:{lastGPS:cached,page:'scanner'},
    navigator:{geolocation:{getCurrentPosition:(success,failure)=>failure({code:3})}},renderTerminal:()=>{}};
  vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
  await assert.rejects(ctx.readGPS(),/GPS timed out/);
});
test('Attendance editor validates real dates and preserves Philippine time and overnight dates',()=>{
  const app=source('app.js'),code=app.slice(app.indexOf('function attendanceInputStamp('),app.indexOf('async function submitAttendanceEdit('));
  const ctx={TIPONCore:Core,Date,Number,Error};vm.createContext(ctx);vm.runInContext(code,ctx);
  assert.equal(ctx.attendanceInputStamp('2026-10-29','06:15:23'),'2026-10-28T22:15:23.000Z');
  assert.throws(()=>ctx.attendanceInputStamp('2026-02-31','06:15'),/calendar date/);
  assert.throws(()=>ctx.attendanceInputStamp('2026-10-29','25:15'),/calendar date/);
  assert.equal(Date.parse(ctx.attendanceInputStamp('2026-10-30','06:00'))-Date.parse(ctx.attendanceInputStamp('2026-10-29','22:00')),8*3600000);
  assert.doesNotMatch(app.slice(app.indexOf('async function saveAttendanceCorrection('),app.indexOf('async function exportTerminalLogs(')),/prompt\(/);
  assert.doesNotMatch(app,/This session already has a pending correction/);
  assert.match(app,/String\(item\.value\?\.sessionId\)===sessionId/);
  assert.doesNotMatch(app,/function openAttendanceReview|function retryAttendanceReview/);
  assert.doesNotMatch(source('index.html'),/attendanceReviewDialog|data-attendance-review/);
});
test('Published assets share one release version and pagination controls cannot overflow',()=>{
  const html=source('index.html'),sw=source('sw.js'),release=JSON.parse(source('release.json'));
  assert.match(release.version,/^\d+\.\d+\.\d+$/);
  const [major,minor,patch]=release.version.split('.'),assetVersion=major+minor+patch;
  assert.match(sw,new RegExp(`const VERSION='${release.version.replaceAll('.','\\.')}'`));
  assert.match(sw,new RegExp(`tipon-face-shell-v${release.version.replaceAll('.','\\.')}\\-github-only`));
  assert.match(html,new RegExp(`core\\.js\\?v=${assetVersion}`));
  assert.match(html,new RegExp(`app\\.js\\?v=${assetVersion}`));
  assert.match(html,new RegExp(`liveness-guard\\.js\\?v=${assetVersion}`));
  assert.match(source('app.js'),/const MATCH_LIMIT=\.40;/);
  assert.match(html,/id="captureEnrollmentSample"/);
  assert.match(html,/id="memberSiteSummary"[^>]+aria-required="true"/);
  assert.doesNotMatch(html,/Assigned Work Location <span class="field-optional">\(Optional\)/);
  assert.doesNotMatch(source('app.js'),/prompt\(['"]Reason for deleting this attendance session/);
  assert.ok(html.includes(`style.css?v=${assetVersion}`));
  assert.ok(html.includes(`polish.css?v=${assetVersion}`));
  assert.match(source('polish.css'),/\.admin-list-pager-actions/);
  assert.ok(source('polish.css').includes('#adminMemberDialog input'));
  const reviewStart=html.indexOf('<div class="ab-review-heading">'),reviewEnd=html.indexOf('</section>',reviewStart),review=html.slice(reviewStart,reviewEnd);
  assert.equal(review.includes('<th>Action</th>'),false);
  assert.equal(review.includes('<th>Work Date</th>'),true);
  assert.match(review,/id="absReviewPrev"/);
  assert.match(review,/id="absReviewNext"/);
  assert.match(source('app.js'),/const SCAN_DELAY_MS=320;/);
  assert.match(sw,/clients\.matchAll\(\{type:'window',includeUncontrolled:true\}\)/);
  assert.match(sw,/client\.postMessage\(\{type:'TIPON_SYNC_REQUEST'\}\)/);
  assert.match(sw,/event\.data\?\.type==='TIPON_APPLY_UPDATE'/);
  assert.doesNotMatch(source('app.js'),/disabled title="Complete Time Out before deleting this session\."/);
  assert.match(source('app.js'),/changes\.timeOut=attendanceInputStamp\(outDate,outTime\)/);
});
test('Member dropdown includes all known Business Platforms and remains editable for Users',()=>{
  const controls={memberCoop:{value:'Asiapro'},siteCoop:{value:'Asiapro'},memberPlatform:{value:'AP Cons',innerHTML:'',disabled:false},sitePlatform:{value:'AP Cons',innerHTML:'',disabled:false}};
  const ctx={TIPONOrgCore:Org,state:{user:{...actor,platform:'AP Cons'},platforms:['CUSTOM'],sites:[],members:[]},$:id=>controls[id],esc:x=>x,console};ctx.window=ctx;vm.createContext(ctx);vm.runInContext(source('platforms.js'),ctx);
  ctx.TIPONPlatforms.fill('memberPlatform','AP Cons');assert.equal(controls.memberPlatform.disabled,false);
  for(const code of ['ATS','IMG','AP Cons','MSG-NW'])assert.ok(controls.memberPlatform.innerHTML.includes('value="'+code+'"'));
  for(const code of ['GAK','MSG-SM','MSG-NM','OCG','CUSTOM'])assert.ok(!controls.memberPlatform.innerHTML.includes('value="'+code+'"'));
  ctx.TIPONPlatforms.fill('sitePlatform','AP Cons');assert.equal(controls.sitePlatform.disabled,true);
});
test('New enrollment inherits the User account Cooperative/BP and schedule fields appear for Add and Edit',()=>{
  const app=source('app.js'),org=source('organization.js'),html=source('index.html');
  assert.ok(app.includes("$('memberCoop').value=member?.coop||'';"));
  assert.ok(app.includes("TIPONPlatforms.fillScoped('memberCoop','memberPlatform',member?.platform||'');"));
  assert.ok(org.includes("const enrollmentCoop=member?.coop||(user?state.user.coop:'');"));
  assert.ok(org.includes("const enrollmentPlatform=member?.platform||(user?state.user.platform:'');"));
  assert.ok(org.includes("$('memberCoop').disabled=true;$('memberPlatform').disabled=true;"));
  for(const id of ['memberWorkDays','memberWorkStart','memberWorkEnd','adminMemberWorkDays','adminMemberWorkStart','adminMemberWorkEnd'])assert.ok(html.includes('id="'+id+'"'));
  assert.match(app,/workSchedule=readMemberWorkSchedule\(\)/);
  assert.match(source('admin-member-editor.js'),/workSchedule=readAdminWorkSchedule\(\)/);
});
test('Editable Member ID preserves the internal record/template key and rejects duplicates',()=>{
  const {ctx,members}=backend();members.push({id:'other',memberNumber:'BUSINESS-2'});
  const result=ctx.tp5TransferUpdate_(actor,{memberId:'TEST-1',baseRev:2,changes:{name:'Synthetic Member',memberNumber:'BUSINESS-1',coop:'Asiapro',platform:'IMG',siteIds:['site-1']}});
  assert.equal(result.member.id,'TEST-1');assert.equal(result.member.memberNumber,'BUSINESS-1');assert.equal(result.member.template,members[0].template);
  assert.throws(()=>ctx.tp5TransferUpdate_(actor,{memberId:'TEST-1',baseRev:2,changes:{name:'Synthetic Member',memberNumber:'business-2',coop:'Asiapro',platform:'IMG',siteIds:['site-1']}}),/already registered/);
});

test('Member Work Schedule validator normalizes days and persists Google Sheets columns',()=>{
 const {ctx,members}=backend();
 const schedule=ctx.tp5MemberWorkScheduleV2_({enabled:true,days:[5,1,3],start:'07:00',end:'16:00',grace:5},null);
 assert.deepEqual(JSON.parse(JSON.stringify(schedule)),{enabled:true,days:[1,3,5],start:'07:00',end:'16:00',grace:5});
 const row={...members[0],workSchedule:schedule};
 ctx.tp5ApplyMemberScheduleColumnsV2_(row,schedule);
 assert.equal(row.workDays,'1,3,5');assert.equal(row.workStart,'07:00');assert.equal(row.workEnd,'16:00');
 assert.equal(row.workGrace,5);assert.equal(row.workScheduleText,'1,3,5 07:00-16:00');
 assert.throws(()=>ctx.tp5MemberWorkScheduleV2_({days:[8],start:'07:00',end:'16:00'},null),/valid work days/);
 assert.throws(()=>ctx.tp5MemberWorkScheduleV2_({days:[1],start:'29:99',end:'16:00'},null),/valid Work Schedule/);
});
test('Member ID can be changed by Admin and User without changing the internal member key',()=>{
  const {ctx,members}=backend(),old=members[0];
  const userResult=ctx.tp5UserMemberTransferUpdateV2_(actor,{memberId:old.id,baseRev:2,changes:{memberNumber:'BUSINESS-1',name:old.name,coop:'Worklife',platform:'OCG',siteIds:['site-2']}});
  assert.equal(userResult.member.id,'TEST-1');assert.equal(userResult.member.memberNumber,'BUSINESS-1');assert.equal(userResult.member.template,old.template);
  const {ctx:adminCtx,members:adminMembers}=backend();
  const adminResult=adminCtx.tp5AdminMemberUpdateV2_({id:'admin-1',role:'admin',username:'admin'},{memberId:'TEST-1',baseRev:2,changes:{memberNumber:'ADMIN-1',name:adminMembers[0].name,coop:'Asiapro',platform:'IMG',siteIds:['site-1']}});
  assert.equal(adminResult.member.id,'TEST-1');assert.equal(adminResult.member.memberNumber,'ADMIN-1');
});
test('Face re-enrollment validates and persists a unique Member ID with the new encrypted template',()=>{
  const {ctx,members}=backend();members.push({id:'other',memberNumber:'BUSINESS-2'});
  assert.throws(()=>ctx.tp5UserMemberTransferUpdateV2_(actor,{memberId:'TEST-1',baseRev:2,changes:{memberNumber:'business-2',name:members[0].name,coop:'Asiapro',platform:'IMG',siteIds:['site-1']}}),/already registered/);
  const {ctx:faceCtx,members:faceMembers}=backend(),old=faceMembers[0],template={alg:'AES-GCM',iv:'new-iv-123456789',data:'new-encrypted-template'};
  const result=faceCtx.tp5UserMemberFaceUpdateV2_(actor,{memberId:old.id,baseRev:2,changes:{memberNumber:'FACE-1',name:old.name,coop:old.coop,platform:old.platform,siteIds:['site-1'],template,consentAt:new Date().toISOString()}});
  assert.equal(result.member.memberNumber,'FACE-1');assert.equal(result.member.id,'TEST-1');assert.equal(result.member.template.data,template.data);assert.equal(result.member.enrolledBy,actor.id);
});
test('Admin/User edit routing and transient Time Out fallback are guarded',()=>{
  const app=source('app.js'),sync=source('sync.js');
  assert.ok(app.includes("const action=scheduleOnly?'memberWorkScheduleUpdateV2':isAdmin()?'adminMemberUpdateV2':'memberTransferUpdateV2'"));
  assert.ok(sync.includes("actor.role==='admin'?'adminMemberUpdateV2':'memberTransferUpdateV2'"));
  assert.ok(sync.includes('delete routeChanges.enrolledBy'));
  assert.ok(!app.includes('const refreshed=await TIPONSync.recoverAttendance()'));
  const start=app.indexOf('function canQueueUnresolvedTimeOut('),end=app.indexOf('async function recordRecognizedFace(');
  assert.ok(start>=0&&end>start);
  const ctx={String};vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
  assert.equal(ctx.canQueueUnresolvedTimeOut('out',true,false,Error('No Time In on this device')),true);
  assert.equal(ctx.canQueueUnresolvedTimeOut('out',false,false,Error('Already timed out')),false);
  assert.equal(ctx.canQueueUnresolvedTimeOut('out',true,true,Error('No Time In on this device')),false);
  assert.equal(ctx.canQueueUnresolvedTimeOut('out',true,false,Error('Unauthorized')),false);
});

test('Three automatic re-enrollment captures trigger exactly one save and a fresh proof',async()=>{
 let now=1000,saves=0;
 class Clock extends Date{static now(){now+=500;return now;}}
 const nodes={captureEnrollmentSample:{dataset:{},hidden:true,disabled:true},enrollVideo:{readyState:4},
  enrollProgress:{style:{}},retryEnrollment:{hidden:true}};
 const state={enrollActive:true,enrollRun:1,enrollCollected:[],
  editMember:{id:'STABLE-KEY',template:{}},enrollConflictMemberId:''};
 const ctx={console,Date:Clock,Math,Number,Array,setTimeout:()=>0,navigator:{onLine:true},state,
  $:id=>nodes[id]||null,speakTerminal(){},loadFaceModels(){},startScanner(){},
  stopScanner(){},beginEnrollment:async()=>{},scanTick(){},enrollTick(){},
  enrollmentMemberKey:()=>'STABLE-KEY',
  detectFaces:async()=>[{descriptor:Array(128).fill(0.1)}],
  findEnrolledFaceConflict:()=>null,
  euclidean:(a,b)=>Math.sqrt(a.reduce((n,x,i)=>n+(x-b[i])**2,0)),
  setText(){},playTerminalSound(){},showToast(){},
  finishEnrollment:async()=>{state.enrollActive=false;},
  saveMemberForm:async()=>{saves++;}};
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext(source('liveness-guard.js'),ctx);
 for(let i=0;i<3;i++)await ctx.enrollTick();
 assert.equal(state.pendingDescriptors.length,3);
 assert.equal(state.enrollmentProof.memberId,'STABLE-KEY');
 assert.equal(saves,1);
 assert.equal(nodes.captureEnrollmentSample.disabled,true);
});
test('Unified Attendance Logs nav and read-only timesheet estimates retain safe behavior',()=>{
 const html=source('index.html'),sync=source('sync.js'),org=source('organization.js');
 assert.equal((html.match(/data-page="records"/g)||[]).length,0);
 assert.equal((html.match(/data-page="terminalLogs"/g)||[]).length,2);
 assert.doesNotMatch(html,/id="terminalLogRecover"/);
 assert.equal(Org.allowed({role:'admin'},'terminalLogs'),true);
 assert.equal(Org.canUseTerminal({role:'admin'}),false);
 assert.doesNotMatch(html,/data-page="terminalLogs" data-terminal-only/);
 assert.doesNotMatch(html,/<th>Sync Status<\/th>/);
 assert.match(html,/id="timesheetFrom"/);
 assert.match(html,/id="timesheetTo"/);
 assert.match(html,/id="timesheetSearch"/);
 assert.doesNotMatch(html,/id="timesheetRound"/);
 assert.doesNotMatch(html,/id="timesheetOT"/);
 assert.doesNotMatch(source('auth.js'),/await showPage\('dashboard'\)/);
 assert.match(html,/<th>Work Location<\/th><th>Paygroup<\/th><th>Cost Center<\/th><th>Operation Code<\/th><th>Department<\/th><th>Actions<\/th>/);
 assert.match(html,/<th>#<\/th><th>Paygroup<\/th><th>Member Name<\/th><th>Member ID<\/th><th>Department<\/th><th>OP CODE<\/th><th>Work Order<\/th><th>Cost Center<\/th>/);
 assert.match(org,/if\(page==='records'\)page='terminalLogs'/);
 assert.match(sync,/async function recoverAttendance\(\)/);
 const segment=sync.slice(sync.indexOf('async function recoverAttendance()'),sync.indexOf('return {init,start,stop,kick',sync.indexOf('async function recoverAttendance()')));
 assert.match(segment,/cursor:0/);
 assert.doesNotMatch(segment,/rawDelete|objectStore\([^)]*\)\.clear|replaceDB/);
 const ctx={window:{addEventListener(){}},document:{addEventListener(){}},
  TIPONCore:{phStamp(value){return new Date(Date.parse(value)+28800000).toISOString().slice(0,19).replace('T',' ');}},
  Date,Map,Math,Number,String,Object,Array};
 vm.createContext(ctx);
 vm.runInContext(source('timesheet-preview.js'),ctx);
 const rows=[
  {memberId:'TEST-1',memberName:'Synthetic Member',timeIn:'2026-10-29T00:00:00Z',timeOut:'2026-10-29T05:00:00Z'},
  {memberId:'TEST-1',memberName:'Synthetic Member',timeIn:'2026-10-29T06:00:00Z',timeOut:'2026-10-29T10:15:00Z'},
  {memberId:'TEST-2',memberName:'Other Member',timeIn:'2026-10-29T10:00:00Z',timeOut:''}
 ];
 const result=ctx.window.TIPONTimesheet.summarize(rows,15,8);
 assert.equal(result.rows.length,2);
 assert.equal(result.rows[0].minutes,300);
 assert.equal(result.rows[1].minutes,255);
 assert.equal(result.rows[1].potentialOTMinutes,75);
 assert.equal(result.rows[0].tagging,"Per Hour");
 assert.equal(result.rows[1].regularMinutes,180);
 assert.equal(result.excluded,1);
 assert.doesNotMatch(source('timesheet-preview.js'),/rawSave|saveOne|replaceDB|deleteOne/);
});

test('Admin and User Attendance Logs sort newest-to-oldest before pagination, respecting Manila dates and scope',()=>{
 const app=source('app.js'),start=app.indexOf('function resolveAttendancePaygroup('),
  end=app.indexOf('function canCorrectAttendance(',start);
 assert.ok(start>=0&&end>start,'shared Attendance Logs projection and sorting are available');
 const stamps=[
  '2026-10-28T00:00:00Z','2026-10-28T12:00:00Z','2026-10-28T15:59:00Z',
  '2026-10-28T16:00:00Z','2026-10-29T00:00:00Z','2026-10-29T04:00:00Z',
  '2026-10-29T12:00:00Z','2026-10-29T15:59:00Z','2026-10-29T16:00:00Z',
  '2026-10-29T16:05:00Z','2026-10-29T19:00:00Z','2026-10-30T01:00:00Z',
  '2026-10-30T03:00:00Z'
 ];
 const mk=(key,timestamp,coop='Asiapro',platform='IMG',type='IN')=>({
  id:key+'-'+type.toLowerCase(),sessionId:key,memberId:key,memberName:'Member '+key,
  coop,platform,siteId:'site-1',siteName:'Site 1',type,timestamp,orgId:'org-1'
 });
 const punches=[
  ...stamps.map((timestamp,i)=>mk('p'+i,timestamp)),
  mk('orphan','2026-10-31T12:00:00Z','Asiapro','IMG','OUT'),
  mk('other','2026-11-01T00:00:00Z','Worklife','OCG')
 ];
 const ctx={Date,Map,Set,Math,Number,String,TIPONCore:Core,TIPONOrgCore:Org,
  state:{punches,user:{role:'admin'}},admin:true,
  filters:{from:'',to:'',coop:'',platform:'',site:''},
  readSharedAttendanceFilters:()=>ctx.filters,isAdmin:()=>ctx.admin,
  validateAttendanceDateRange:()=>true,$:()=>({value:''}),
  memberNumberFor:id=>String(id)};
 vm.createContext(ctx);
 vm.runInContext(app.slice(start,end)+'\nthis.getLogRows=filteredTerminalLogRows;',ctx);
 const rows=()=>Array.from(ctx.getLogRows());
 const stamp=r=>Date.parse(r.timeIn||r.timeOut);
 const datesDescending=data=>data.every((row,i)=>!i||stamp(data[i-1])>=stamp(row));
 const adminRows=rows();
 assert.equal(adminRows.length,stamps.length+2);
 assert.equal(adminRows[0].key,'other','admin gets newest cross-cooperative record');
 assert.equal(adminRows[1].key,'orphan','OUT-only record uses its Time Out timestamp');
 assert.equal(adminRows.at(-1).key,'p0','oldest record belongs on the last page');
 assert.ok(datesDescending(adminRows),'all Admin rows are chronological newest-first');
 assert.ok(stamp(adminRows[9])>=stamp(adminRows[10]),'sorting occurs before ten-row pagination');
 ctx.state.user=actor;ctx.admin=false;
 const userRows=rows();
 assert.equal(userRows.length,stamps.length+1,'User sees only assigned MPC/BP');
 assert.equal(userRows[0].key,'orphan');
 assert.equal(userRows.at(-1).key,'p0');
 assert.ok(!userRows.some(r=>r.key==='other'));
 assert.ok(datesDescending(userRows),'User rows use the same newest-first order');
 assert.ok(userRows.findIndex(r=>r.key==='p8')<userRows.findIndex(r=>r.key==='p7'),
  'Manila 00:00 record comes before previous-day 23:59');
 assert.ok(userRows.findIndex(r=>r.key==='p9')<userRows.findIndex(r=>r.key==='p8'),
  'newer time comes first within the same local date');
 assert.ok(stamp(userRows[9])>=stamp(userRows[10]),'first User page holds newer records');
 ctx.filters={from:'2026-10-30',to:'2026-10-30',coop:'',platform:'',site:''};
 const limited=rows();
 assert.ok(limited.length>1);
 assert.ok(limited.every(r=>Core.phStamp(r.timeIn||r.timeOut).slice(0,10)==='2026-10-30'));
 assert.ok(datesDescending(limited),'date filtering retains newest-first ordering');
 ctx.state.user={role:'admin'};ctx.admin=true;
 ctx.filters={from:'',to:'',coop:'Worklife',platform:'OCG',site:''};
 assert.deepEqual(Array.from(rows(),r=>r.key),['other'],'Admin filters preserve scoped sorting');
 const render=app.slice(app.indexOf('function renderTerminalLogs('),app.indexOf('function attendanceRowByKey('));
 assert.match(render,/const filteredRows=filteredTerminalLogRows\(\),pageSize=10;/);
 assert.match(render,/rows=filteredRows\.slice\(offset,offset\+pageSize\)/);
 const exportCode=app.slice(app.indexOf('async function exportTerminalLogs('),app.indexOf('async function loadScript(',app.indexOf('async function exportTerminalLogs(')));
 assert.match(exportCode,/filteredTerminalLogRows\(\)/,'Excel export retains the same order');
});

test('Timesheet page counter and moved overtime dashboard KPI honor role and date filters',()=>{
 const html=source('index.html'),ts=source('timesheet-preview.js'),abs=source('absenteeism.js');
 assert.match(html,/id="timesheetPageCount"/);
 assert.match(ts,/Showing .*timesheet records/);
 assert.doesNotMatch(html,/<th>Potential Overtime \(8h\)<\/th>/);
 assert.doesNotMatch(ts,/Potential Overtime Hours/);
 assert.match(abs,/kpi\('Potential Overtime'/);
 assert.match(source('organization.js'),/platform:''/);
 const ctx={Date,Map,Set,Number,Math,Intl,console,document:{readyState:'complete',getElementById:()=>null,addEventListener(){}},
  TIPONCore:Core,TIPONOrgCore:Org};
 ctx.window=ctx;vm.createContext(ctx);
 vm.runInContext(ts,ctx);vm.runInContext(abs,ctx);
 const records=[
  {memberId:'M1',memberName:'First',coop:'Asiapro',platform:'IMG',siteId:'site-1',timeIn:'2026-10-29T00:00:00Z',timeOut:'2026-10-29T05:00:00Z'},
  {memberId:'M1',memberName:'First',coop:'Asiapro',platform:'IMG',siteId:'site-1',timeIn:'2026-10-29T06:00:00Z',timeOut:'2026-10-29T10:30:00Z'},
  {memberId:'M2',memberName:'Other',coop:'Worklife',platform:'OCG',siteId:'site-2',timeIn:'2026-10-29T00:00:00Z',timeOut:'2026-10-29T09:00:00Z'},
  {memberId:'M3',memberName:'Open',coop:'Asiapro',platform:'IMG',siteId:'site-1',timeIn:'2026-10-29T01:00:00Z',timeOut:''}
 ];
 const admin={role:'admin'};
 const all=ctx.TIPONAbsenteeism.potentialOvertime(records,{from:'2026-10-29',to:'2026-10-29'},admin);
 assert.equal(all.minutes,150);assert.equal(all.memberDays,2);assert.equal(all.excluded,1);
 const user={role:'registrar',coop:'Asiapro',platform:'IMG'};
 const scoped=ctx.TIPONAbsenteeism.potentialOvertime(records,{from:'2026-10-29',to:'2026-10-29'},user);
 assert.equal(scoped.minutes,90);assert.equal(scoped.memberDays,1);
 assert.equal(ctx.TIPONAbsenteeism.potentialOvertime(records,{from:'2026-10-28',to:'2026-10-28'},admin).minutes,0);
 assert.equal(ctx.TIPONAbsenteeism.potentialOvertime(records,{site:'site-2'},admin).minutes,60);
});

test('Absenteeism dashboard removes BP while retaining all eight MPC options',()=>{
 const html=source('index.html'),app=source('app.js'),org=source('organization.js');
 assert.match(html,/id="dashboardCoop"/);
 assert.doesNotMatch(html,/id="dashboardPlatform"/);
 assert.doesNotMatch(html,/id="dashboardSite"/);
 assert.match(app,/if\(source==='dashboard'\)\{sharedAttendanceFilters.platform='';sharedAttendanceFilters.site='';\}/);
 assert.match(app,/fillCoopSelect\('dashboardCoop',true\)/);
 assert.doesNotMatch(app,/fillLogFilter\('dashboardCoop',\[\.\.\.state.members/);
 assert.match(app,/fillLogFilter\('terminalLogPlatform'/);
 assert.doesNotMatch(org,/renderDashboardPlatformFilter/);
 assert.equal(Org.COOPS.length,8);
 const from=org.indexOf('function fillCoopSelect('),to=org.indexOf('function parseMemberCSV(',from);
 assert.ok(from>0&&to>from);
 const el={value:'',innerHTML:''};
 const ctx={TIPONOrgCore:Org,$:()=>el,esc:v=>v};
 vm.runInNewContext(org.slice(from,to)+';fillCoopSelect("dashboardCoop",true);',ctx);
 for(const coop of Org.COOPS)assert.ok(el.innerHTML.includes('<option value="'+coop+'">'+coop+'</option>'),coop);
 assert.ok(el.innerHTML.includes('<option value="">Select cooperative</option>'));
});

test('Mobile workspace restores the pre-regression bottom navigation and content layout',()=>{
 const css=source('style.css'),html=source('index.html');
 assert.match(css,/@media\(max-width:740px\)\{[^\n]*\.app-shell\{display:block\}\.sidebar\{display:none\}/);
 assert.match(css,/@media\(max-width:740px\)\{[^\n]*\.mobile-nav\{position:fixed/);
 assert.doesNotMatch(css,/@media\(max-width:740px\)\{\.sidebar\{display:flex/);
 assert.match(html,/<main id="pageHost">/);
 for(const id of ['page-terminalLogs','page-members','page-scanner'])assert.ok(html.includes('id="'+id+'"'));
});
test('Dashboard hides only its Work Location filter while Logs location remains',()=>{
 const html=source('index.html'),app=source('app.js'),org=source('organization.js');
 assert.doesNotMatch(html,/id="dashboardSite"/);
 assert.match(html,/id="terminalLogSite"/);
 assert.match(html,/id="dashboardCoop"/);
 assert.doesNotMatch(app,/dashboardSite/);
 assert.doesNotMatch(org,/dashboardSite/);
 assert.match(app,/sharedAttendanceFilters.site=''/);
 assert.match(org,/platform:'',site:'',valid:true/);
 assert.match(app,/\['terminalLogFrom','terminalLogTo','terminalLogCoop','terminalLogPlatform','terminalLogSite'\]/);
});


test('Sync warning counts only this account/device and distinguishes review from retry',()=>{
 const ctx={state:{orgId:'org-1',deviceId:'local',user:actor,punches:[]},navigator:{onLine:true},
  console,Date,Map,Set,Number,String,Math};
 ctx.window=ctx;vm.createContext(ctx);
 vm.runInContext(source('sync.js').replace('return {init,start,stop,kick',
  'return {__queueSummary:queueSummary,init,start,stop,kick'),ctx);
 const outbox=[
  {id:'local-retry',orgId:'org-1',ownerId:actor.id,errorCode:'TIMEOUT',error:'Lost response'},
  {id:'local-review',orgId:'org-1',ownerId:actor.id,errorCode:'NEEDS_REVIEW',error:'Review an invalid change'},
  {id:'foreign',orgId:'org-1',ownerId:'somebody-else',errorCode:'NEEDS_REVIEW'},
  {id:'other-org',orgId:'other-org',ownerId:actor.id,errorCode:'NEEDS_REVIEW'}
 ];
 const punches=[
  {...event('p1','IN','2026-10-29T01:00:00Z'),deviceId:'local',cloudAck:false,syncError:'Timeout'},
  {...event('p2','OUT','2026-10-29T02:00:00Z'),deviceId:'local',cloudAck:false,reviewStatus:'INVALID',syncError:'Review event'},
  {...event('remote','IN','2026-10-29T01:00:00Z'),deviceId:'another-device',cloudAck:false,reviewStatus:'INVALID'},
  {...event('acked','IN','2026-10-29T01:00:00Z'),deviceId:'local',cloudAck:true}
 ];
 const details=ctx.TIPONSync.__queueSummary(outbox,punches,'org-1',actor.id,'local');
 assert.equal(details.queued,2);
 assert.equal(details.needsReview,2);
 assert.equal(details.total,4);
 assert.equal(details.retrying,2);
 assert.match(details.firstProblem,/invalid change/);
 const otherAccount=ctx.TIPONSync.__queueSummary(outbox,punches,'org-1','somebody-else','unknown-device');
 assert.equal(otherAccount.total,1);
});
test('Transport timeout on an attendance edit retains the durable operation and optimistic local data',async()=>{
 const changeTime='2026-10-29T00:05:00Z';
 const punched={...event('in','IN','2026-10-29T00:00:00Z'),
  timestamp:changeTime,pendingCorrection:'pending',cloudAck:true,deviceId:'local'};
 const punches=[punched],outbox=[{id:'queued-correction',type:'attendanceCorrections',orgId:'org-1',
  ownerId:actor.id,baseRev:0,value:{sessionId:'session-1',eventIds:['in'],reason:'Correct shift clock',
  changes:{timeIn:changeTime},original:{timeIn:'2026-10-29T00:00:00Z',timeOut:''}}}];
 const tables={punches,outbox};
 const ctx={console,Date,Map,Set,Number,Math,setTimeout,clearTimeout,
  navigator:{onLine:true},state:{user:actor,orgId:'org-1',deviceId:'local',punches},$:()=>null,setText:()=>{},
  TIPONOrgCore:Org,TIPONAuth:{ensureOnline:async()=> 'test-token'},
  TIPONGitHubBridge:{request:async()=>{throw Object.assign(Error('Connection timed out'),{code:'TIMEOUT'});}},
  getAll:async name=>tables[name],getOne:async(name,id)=>tables[name]?.find(x=>x.id===id),
  OrgDB:{rawSave:async(name,item)=>{const items=tables[name],i=items.findIndex(x=>x.id===item.id);if(i>=0)items[i]=item;else items.push(item);},
    rawDelete:async(name,id)=>{const items=tables[name],i=items.findIndex(x=>x.id===id);if(i>=0)items.splice(i,1);}}
 };
 ctx.window=ctx;vm.createContext(ctx);
 vm.runInContext(source('sync.js').replace('return {init,start,stop,kick','return {__flush:flush,init,start,stop,kick'),ctx);
 await ctx.TIPONSync.__flush();
 assert.equal(outbox.length,1);
 assert.equal(outbox[0].errorCode,'TIMEOUT');
 assert.equal(outbox[0].everSent,true);
 assert.equal(outbox[0].retryCount,1);
 assert.equal(punches[0].timestamp,changeTime);
 assert.equal(punches[0].pendingCorrection,'pending');
 assert.equal(punches[0].deleted,undefined);
});
test('Lost attendance-correction acknowledgment is cleared only when the server-verified revision and timestamps match',async()=>{
 const changeTime='2026-10-29T00:05:00Z',originalTime='2026-10-29T00:00:00Z';
 const op={id:'ack-lost',type:'attendanceCorrections',everSent:true,orgId:'org-1',ownerId:actor.id,
  baseRev:0,value:{sessionId:'session-1',eventIds:['in'],reason:'Correct time-in',
   changes:{timeIn:changeTime},original:{timeIn:originalTime,timeOut:''}}};
 const punched={...event('in','IN',changeTime),deviceId:'other',correctionRev:1,pendingCorrection:'pending'};
 const punches=[punched],outbox=[op],tables={punches,outbox},calls=[];
 const ctx={console,Date,Map,Set,Number,Math,navigator:{onLine:true},state:{user:actor,orgId:'org-1',deviceId:'local',punches},
  $:()=>null,setText:()=>{},TIPONOrgCore:Org,TIPONAuth:{ensureOnline:async()=> 'test-token'},
  TIPONGitHubBridge:{request:async payload=>{calls.push(payload);throw Error('No resend expected');}},
  getAll:async name=>tables[name],getOne:async(name,id)=>tables[name]?.find(x=>x.id===id),
  OrgDB:{rawSave:async(name,item)=>{const items=tables[name],i=items.findIndex(x=>x.id===item.id);if(i>=0)items[i]=item;else items.push(item);},
    rawDelete:async(name,id)=>{const items=tables[name],i=items.findIndex(x=>x.id===id);if(i>=0)items.splice(i,1);}}
 };
 ctx.window=ctx;vm.createContext(ctx);
 vm.runInContext(source('sync.js').replace('return {init,start,stop,kick',
  'return {__flush:flush,__correctionAcknowledged:correctionAcknowledged,init,start,stop,kick'),ctx);
 assert.equal(ctx.TIPONSync.__correctionAcknowledged(op,[{...punched,cloudAck:false}],null),false);
 assert.equal(ctx.TIPONSync.__correctionAcknowledged(op,[{...punched,correctionRev:0}],null),false);
 assert.equal(ctx.TIPONSync.__correctionAcknowledged(op,[{...punched,timestamp:'2026-10-29T00:01:00Z'}],null),false);
 assert.equal(ctx.TIPONSync.__correctionAcknowledged(op,[punched],null),true);
 await ctx.TIPONSync.__flush();
 assert.equal(outbox.length,0);
 assert.equal(punches[0].timestamp,changeTime);
 assert.equal(punches[0].pendingCorrection,undefined);
 assert.equal(calls.length,0);
});
test('Manual Attendance Logs sync has deduplicated status, automatic queue retry and awaits in-flight work',()=>{
 const app=source('app.js'),sync=source('sync.js');
 assert.match(app,/function showDirectorySyncNotice\(/);
 assert.match(app,/const sync=\(kind==='sites'\|\|kind==='members'\)\?await TIPONSync\.refreshDirectory\(\):await TIPONSync\.submitPendingNow\(\)/);
 assert.match(app,/local change\(s\) are saved and queued for automatic retry/);
 assert.doesNotMatch(app,/record\(s\) still need synchronization or have sync errors/);
 assert.match(sync,/async function submitPendingNow\(operationId='?'\)/);
 assert.match(sync,/const preceding=activeRun/);
 assert.match(sync,/function correctionAcknowledged\(/);
});


test('MPC Breakdown reconciles Member List with normalized Attendance Logs and counts incomplete shifts',()=>{
 const orgSource=source('organization.js'),begin=orgSource.indexOf('  function buildMpcBreakdown('),
   end=orgSource.indexOf('  function renderMpc(){',begin);
 assert.ok(begin>=0&&end>begin,'MPC Breakdown pure counting helper exists');
 const context={Date,Map,Set,String,Number,TIPONCore:Core};
 vm.createContext(context);
 vm.runInContext(orgSource.slice(begin,end)+'\nthis.countBreakdown=buildMpcBreakdown;',context);
 const run=context.countBreakdown;
 const members=Array.from({length:7},(_,i)=>({id:'m'+(i+1),memberNumber:'00'+(i+1),
   name:'Synthetic Member '+(i+1),coop:'Asiapro',active:true,deleted:false}));
 const events=[];
 for(const [i,m] of members.slice(0,6).entries()){
   events.push({...event('in'+i,'IN','2026-10-29T00:00:00Z'),memberId:m.id,sessionId:'s'+i});
   events.push({...event('out'+i,'OUT','2026-10-29T08:00:00Z'),memberId:m.id,sessionId:'s'+i});
 }
 events.push({...event('open','IN','2026-10-29T01:00:00Z'),memberId:'m7',sessionId:'open'});
 const normalized=Org.project(events),all=run(members,normalized,Org.COOPS,'2026-10-29','2026-10-29');
 const asi=all.find(row=>row.coop==='Asiapro');
 assert.equal(all.length,8);
 assert.equal(asi.members,7);
 assert.equal(asi.complete,6);
 assert.equal(asi.missing,1);
 assert.equal(asi.members,asi.complete+asi.missing);
 assert.equal(all.find(row=>row.coop==='Worklife').members,0);
 const selected=run(members,normalized,Org.COOPS,'2026-10-29','2026-10-29','Asiapro');
 assert.equal(selected.length,1);
 const before=run(members,normalized,Org.COOPS,'2026-10-28','2026-10-28','Asiapro')[0];
 assert.equal(before.complete,0);assert.equal(before.missing,7);
 const duplicates=run(members,[...normalized,normalized[0]],Org.COOPS,'2026-10-29','2026-10-29');
 assert.equal(duplicates.find(row=>row.coop==='Asiapro').complete,6);
 const invalid=run(members,[...normalized,{memberId:'m7',timeIn:'2026-10-29T01:00:00Z',
  timeOut:'2026-10-29T08:00:00Z',projectionIssue:'Conflicting session'}],Org.COOPS,'2026-10-29','2026-10-29');
 assert.equal(invalid.find(row=>row.coop==='Asiapro').missing,1);
 const transferred=members.map(m=>m.id==='m1'?{...m,coop:'Worklife'}:m);
 const moved=run(transferred,normalized,Org.COOPS,'2026-10-29','2026-10-29');
 assert.equal(moved.find(row=>row.coop==='Worklife').members,1);
 assert.equal(moved.find(row=>row.coop==='Worklife').complete,1);
 assert.equal(moved.find(row=>row.coop==='Asiapro').members,6);
 const softDeleted=members.map(m=>m.id==='m7'?{...m,deleted:true}:m);
 assert.equal(run(softDeleted,normalized,Org.COOPS,'2026-10-29','2026-10-29').find(row=>row.coop==='Asiapro').members,6);
 const inactive=members.map(m=>m.id==='m7'?{...m,active:false}:m);
 assert.equal(run(inactive,normalized,Org.COOPS,'2026-10-29','2026-10-29').find(row=>row.coop==='Asiapro').members,7);
 const alias=run([{...members[0],id:'uuid-1',memberNumber:'001'}],
  [{memberId:'001',timeIn:'2026-10-29T00:00:00Z',timeOut:'2026-10-29T08:00:00Z'}],Org.COOPS,'2026-10-29','2026-10-29');
 assert.equal(alias.find(row=>row.coop==='Asiapro').complete,1);
 const overnight=run(members,[{memberId:'m1',timeIn:'2026-10-29T15:00:00Z',
  timeOut:'2026-10-29T22:00:00Z'}],Org.COOPS,'2026-10-29','2026-10-29');
 assert.equal(overnight.find(row=>row.coop==='Asiapro').complete,1);
 const nextDay=run(members,[{memberId:'m1',timeIn:'2026-10-29T15:00:00Z',
  timeOut:'2026-10-29T22:00:00Z'}],Org.COOPS,'2026-10-30','2026-10-30');
 assert.equal(nextDay.find(row=>row.coop==='Asiapro').complete,0);
});
test('MPC Breakdown refresh uses same member and attendance data without changing other dashboards',()=>{
 const org=source('organization.js'),app=source('app.js'),sync=source('sync.js'),html=source('index.html');
 assert.match(org,/buildMpcBreakdown\(reportMembers,logRows,coops,summaryFrom,summaryTo,f\.coop\)/);
 assert.match(org,/projectTerminalLogEvents\(state\.punches\.filter\(p=>p&&!p\.deleted&&!p\.reviewStatus&&p\.timestamp\)\)/);
 assert.match(org,/\$\('dashboardSummary'\)\.innerHTML=/);
 assert.match(org,/renderMpc\(\);/);
 assert.match(sync,/if\(state\.page==='dashboard'\)renderDashboard\(\)/);
 assert.match(app,/await loadCollections\(\);renderMembers\(\);renderDashboard\(\)/);
 assert.doesNotMatch(html,/id="dashboardSite"/);
 assert.doesNotMatch(html,/id="dashboardPlatform"/);
});


test('Attendance three summary cards aggregate the exact MPC Breakdown rows, including an open shift',()=>{
 const org=source('organization.js');
 const start=org.indexOf('  function buildMpcBreakdown('),end=org.indexOf('  function renderMpc(){',start);
 assert.ok(start>=0&&end>start);
 const ctx={Map,Set,Date,String,Number,TIPONCore:Core};
 vm.createContext(ctx);
 vm.runInContext(org.slice(start,end)+'\nthis.build=buildMpcBreakdown;this.summary=summarizeMpcBreakdown;',ctx);
 const registered=Array.from({length:7},(_,i)=>({id:'m'+i,memberNumber:'M'+i,coop:'Asiapro',active:true}));
 const sessions=registered.slice(0,6).map(m=>({memberId:m.id,timeIn:'2026-10-29T00:00:00Z',timeOut:'2026-10-29T08:00:00Z'}));
 sessions.push({memberId:'m6',timeIn:'2026-10-29T01:00:00Z',timeOut:''});
 const ranked=ctx.build(registered,sessions,Org.COOPS,'2026-10-29','2026-10-29');
 const summary=ctx.summary(ranked);
 assert.equal(summary.members,7);
 assert.equal(summary.complete,6);
 assert.equal(summary.missing,1);
 assert.equal(summary.members,summary.complete+summary.missing);
 assert.equal(ctx.summary(ctx.build(registered,sessions,Org.COOPS,'2026-10-29','2026-10-29','Asiapro')).missing,1);
 assert.equal(ctx.summary(ctx.build(registered,sessions,Org.COOPS,'2026-10-28','2026-10-28')).missing,7);
 const mixed=[...registered,{id:'worklife-member',coop:'Worklife',active:true}];
 const mixedRows=[...sessions,{memberId:'worklife-member',timeIn:'2026-10-29T00:00:00Z',timeOut:'2026-10-29T08:00:00Z'}];
 const all=ctx.build(mixed,mixedRows,Org.COOPS,'2026-10-29','2026-10-29');
 const full=ctx.summary(all);
 assert.equal(full.members,8);
 assert.equal(full.complete,7);
 assert.equal(full.missing,1);
 assert.equal(full.members,all.reduce((total,row)=>total+row.members,0));
 assert.equal(full.complete,all.reduce((total,row)=>total+row.complete,0));
 assert.equal(full.missing,all.reduce((total,row)=>total+row.missing,0));
 const renderer=org.slice(end,org.indexOf('  function renderReports(){',end));
 assert.match(renderer,/const ranked=hasAttendance\?/);
 assert.match(renderer,/buildMpcBreakdown\(reportMembers,logRows,coops,summaryFrom,summaryTo,f\.coop\)/);
 assert.match(renderer,/const total=summarizeMpcBreakdown\(ranked\)/);
 assert.match(renderer,/'Registered \/ enrolled',total.members/);
 assert.match(renderer,/'With In and Out',total.complete/);
 assert.match(renderer,/'No Time In \/ Out',total.missing/);
 assert.doesNotMatch(renderer,/const total=tally\(/);
});


test('October 30 snapshot fixes historic 7/6/1 versus current-day 7/5/2 mismatch',()=>{
 const orgSource=source('organization.js'),begin=orgSource.indexOf('  function buildMpcBreakdown('),
  end=orgSource.indexOf('  function renderMpc(){',begin);
 const ctx={Date,Map,Set,String,Number,TIPONCore:Core};
 vm.createContext(ctx);
 vm.runInContext(orgSource.slice(begin,end)+'\nthis.group=buildMpcBreakdown;this.total=summarizeMpcBreakdown;',ctx);
 const members=Array.from({length:7},(_,i)=>({id:'member-'+i,coop:'Asiapro',active:true,memberNumber:'test-'+i}));
 const events=[];
 // Six members completed an older day; only five completed the snapshot day.
 for(let i=0;i<6;i++){
  events.push({...event('older-in-'+i,'IN','2026-10-28T00:00:00Z'),memberId:members[i].id,sessionId:'old-'+i});
  events.push({...event('older-out-'+i,'OUT','2026-10-28T00:05:00Z'),memberId:members[i].id,sessionId:'old-'+i});
 }
 for(let i=0;i<5;i++){
  events.push({...event('today-in-'+i,'IN','2026-10-30T00:00:00Z'),memberId:members[i].id,sessionId:'today-'+i});
  events.push({...event('today-out-'+i,'OUT','2026-10-30T00:05:00Z'),memberId:members[i].id,sessionId:'today-'+i});
 }
 const rows=Org.project(events);
 const historical=ctx.total(ctx.group(members,rows,Org.COOPS,'2026-10-28','2026-10-30'));
 assert.equal(historical.members,7);assert.equal(historical.complete,6);assert.equal(historical.missing,1);
 const snapshot=ctx.total(ctx.group(members,rows,Org.COOPS,'2026-10-30','2026-10-30'));
 assert.equal(snapshot.members,7);
 assert.equal(snapshot.complete,5);
 assert.equal(snapshot.missing,2);
 const reference=Org.COOPS.map(coop=>ctx.group(members,rows,[coop],'2026-10-30','2026-10-30',coop)[0]);
 assert.equal(reference.reduce((sum,row)=>sum+row.complete,0),5);
 const render=orgSource.slice(end,orgSource.indexOf('  function renderReports(){',end));
 assert.match(render,/const snapshotDay=to,f=dashboardFilter\(\)/);
 assert.match(render,/const summaryFrom=windowRange.selected\?from:snapshotDay/);
 assert.match(render,/buildMpcBreakdown\(reportMembers,logRows,coops,summaryFrom,summaryTo,f\.coop\)/);
 assert.match(render,/Snapshot: /);
 assert.match(source('index.html'),/selected date filter/);
});
test('Absenteeism snapshot figures and Attendance Review distinguish daily members from historic member-days',()=>{
 const abs=source('absenteeism.js');
 assert.match(abs,/const noInValue=rangeSelected\?data.noInRate:pct\(focus.noIn,focus.eligible\)/);
 assert.match(abs,/const coverageValue=rangeSelected\?data.coverage:pct\(focus.present,focus.eligible\)/);
 assert.match(abs,/\$\('absReviewCount'\)\.textContent=''/);
 assert.doesNotMatch(abs,/review.length\+' to review in period/);
 // With five Time Ins and two missing, snapshot KPIs are 71.4%/28.6%.
 const percent=(numerator,denominator)=>denominator?Math.round(1000*numerator/denominator)/10:0;
 assert.equal(percent(5,7),71.4);
 assert.equal(percent(2,7),28.6);
 const sourceOrg=source('organization.js');
 assert.match(sourceOrg,/const snapshotDay=to/);
 assert.doesNotMatch(sourceOrg,/const total=tally\(members\)/);
});


test('Dashboard header uses exact day for one date, inclusive range for both, and shared data gate',()=>{
 const org=source('organization.js'),start=org.indexOf('  function buildMpcBreakdown('),
   end=org.indexOf('  function renderMpc(){',start);
 assert.ok(start>=0&&end>start);
 const c={Date,Map,Set,String,Number,TIPONCore:Core};vm.createContext(c);
 vm.runInContext(org.slice(start,end)+'\nthis.dateWindow=dashboardDateWindow;this.hasData=dashboardHasAttendance;',c);
 const history=['2026-10-28','2026-10-29','2026-10-30'],today='2026-10-30';
 const fromOnly=c.dateWindow('2026-10-14','',today,history);
 assert.deepEqual(JSON.parse(JSON.stringify(fromOnly)),{from:'2026-10-14',to:'2026-10-14',selected:true});
 const toOnly=c.dateWindow('','2026-10-14',today,history);
 assert.deepEqual(JSON.parse(JSON.stringify(toOnly)),{from:'2026-10-14',to:'2026-10-14',selected:true});
 const range=c.dateWindow('2026-10-28','2026-10-30',today,history);
 assert.deepEqual(JSON.parse(JSON.stringify(range)),{from:'2026-10-28',to:'2026-10-30',selected:true});
 const blank=c.dateWindow('','',today,history);
 assert.deepEqual(JSON.parse(JSON.stringify(blank)),{from:'2026-10-28',to:'2026-10-30',selected:false});
 const members=[{id:'member1',memberNumber:'001',coop:'Asiapro'}];
 const session=[{memberId:'member1',timeIn:'2026-10-29T00:00:00Z',timeOut:'2026-10-29T08:00:00Z'}];
 assert.equal(c.hasData(session,members,'2026-10-14','2026-10-14'),false);
 assert.equal(c.hasData(session,members,'2026-10-28','2026-10-30'),true);
 assert.equal(c.hasData(session,members,'2026-10-30','2026-10-30'),false);
 assert.equal(c.hasData(session,members,'2026-10-29','2026-10-29'),true);
 assert.equal(c.hasData(session,[{id:'different'}],'2026-10-29','2026-10-29'),false);
 assert.equal(c.hasData([{...session[0],projectionIssue:'Corrupt session'}],members,'2026-10-29','2026-10-29'),false);
});
test('Empty date/MPC filters zero all Absenteeism KPIs, charts, donut and review without fabricating absence',()=>{
 const elements=new Map();
 const element=id=>{if(!elements.has(id))elements.set(id,{style:{},textContent:'',innerHTML:'',
  disabled:false,setAttribute(){},hidden:false});return elements.get(id);};
 const c={Date,Map,Set,Number,Math,Intl,console,navigator:{onLine:true},
   state:{user:{role:'admin'}},
   document:{readyState:'loading',addEventListener(){},getElementById:element}};
 c.window=c;c.TIPONSync={lastSuccessfulSync:()=>''};vm.createContext(c);
 vm.runInContext(source('absenteeism.js'),c);
 c.TIPONAbsenteeism.render({from:'2026-10-14',to:'2026-10-14',coop:'Asiapro',allHistory:false,noData:true});
 assert.match(element('absKPIs').innerHTML,/Missing Time In/);
 assert.match(element('absKPIs').innerHTML,/0\.00 h/);
 assert.match(element('absKPIs').innerHTML,/Scheduled Coverage/);
 assert.equal(element('absDonutNumber').textContent,'0');
 assert.equal(element('absHeadcount').innerHTML,'');
 assert.equal(element('absHours').innerHTML,'');
 assert.match(element('absPeriod').textContent,/2026-10-14/);
 assert.match(element('absReviewRows').innerHTML,/No attendance records for the selected filters/);
 assert.equal(element('absReviewMore').textContent,'Showing 0 review records');
 assert.equal(element('absReviewCount').textContent,'');
 assert.equal(element('absReviewPrev').disabled,true);
 assert.equal(element('absReviewNext').disabled,true);
 const org=source('organization.js');
 assert.match(org,/const ranked=hasAttendance\?/);
 assert.match(org,/\{coop,members:0,complete:0,missing:0\}/);
 assert.match(source('index.html'),/id="absReviewCount" hidden/);
});
test('Review flags follow completed scheduled workdays and overdue Time Out',()=>{
 const people=[
  {id:'absent',name:'Missing',coop:'Asiapro',template:{},active:true,createdAt:'2026-10-27T00:00:00Z'},
  {id:'open',name:'Open',coop:'Asiapro',template:{},active:true,createdAt:'2026-10-27T00:00:00Z'},
  {id:'paired',name:'Present',coop:'Asiapro',template:{},active:true,createdAt:'2026-10-27T00:00:00Z'}
 ];
 const events=[
  {...event('early-open','IN','2026-10-27T01:00:00Z'),memberId:'open',sessionId:'early'},
  {...event('early-out','OUT','2026-10-27T08:00:00Z'),memberId:'open',sessionId:'early'},
  {...event('current-open','IN','2026-10-29T01:00:00Z'),memberId:'open',sessionId:'current-open'},
  {...event('paired-in','IN','2026-10-29T01:00:00Z'),memberId:'paired',sessionId:'paired'},
  {...event('paired-out','OUT','2026-10-29T08:00:00Z'),memberId:'paired',sessionId:'paired'}
 ];
 const c={Date,Map,Set,Number,Math,Intl,state:{user:{role:'admin'}},
  TIPONOrgCore:{scheduled:(member,site,day)=>({kind:'REQUIRED',start:Date.parse(day+'T01:00:00Z'),deadline:Date.parse(day+'T01:00:00Z'),end:Date.parse(day+'T09:00:00Z')}),platformKey:Org.platformKey},
  document:{readyState:'loading',addEventListener(){},getElementById:()=>null}};
 c.window=c;vm.createContext(c);vm.runInContext(source('absenteeism.js'),c);
 const data=c.TIPONAbsenteeism.compute(people,[],events,[],'2026-10-29','Asiapro',
  Date.parse('2026-10-29T12:00:00Z'),'2026-10-27');
 const rows=c.TIPONAbsenteeism.reviewRecords(data,false);
 assert.equal(rows.find(x=>x.member.id==='absent'&&x.day==='2026-10-29').flag,'AWOL');
 assert.equal(rows.find(x=>x.member.id==='absent'&&x.day==='2026-10-27').flag,'Absent');
 assert.equal(rows.find(x=>x.member.id==='open'&&x.day==='2026-10-29').flag,'No Time Out');
 assert.ok(!rows.some(x=>x.member.id==='paired'&&x.day==='2026-10-29'));
 assert.equal(data.summary.awolCount,1);
 assert.equal(data.summary.open,1);
 assert.equal(data.rows[2].openSessions.length,1);
 assert.equal(data.rows[2].noIn,1);
 const noTimeOutOnly=[...events,{...event('out-alone','OUT','2026-10-29T10:00:00Z'),memberId:'absent',sessionId:'orphan'}];
 const extraData=c.TIPONAbsenteeism.compute(people,[],noTimeOutOnly,[],'2026-10-29','Asiapro',
  Date.parse('2026-10-29T12:00:00Z'),'2026-10-27');
 const extra=c.TIPONAbsenteeism.reviewRecords(extraData,false);
 assert.equal(extra.find(x=>x.member.id==='absent'&&x.day==='2026-10-29').flag,'Missing Time In');
 assert.equal(extraData.summary.awolCount,0);
 c.TIPONOrgCore.scheduled=(member,site,day)=>member.id==='absent'&&day==='2026-10-28'?{kind:'LEAVE'}:{kind:'REQUIRED',start:Date.parse(day+'T01:00:00Z'),deadline:Date.parse(day+'T01:00:00Z'),end:Date.parse(day+'T09:00:00Z')};
 const excused=c.TIPONAbsenteeism.compute(people,[],events,[],'2026-10-29','Asiapro',
  Date.parse('2026-10-29T12:00:00Z'),'2026-10-27');
 assert.equal(c.TIPONAbsenteeism.reviewRecords(excused,false).find(x=>x.member.id==='absent'&&x.day==='2026-10-29').flag,'Absent');
});
test('One dashboard filter controls all reports; no independent render overwrites the shared filter',()=>{
 const app=source('app.js'),org=source('organization.js'),abs=source('absenteeism.js'),html=source('index.html');
 assert.match(org,/const windowRange=dashboardDateWindow\(selectedFrom,selectedTo,today,historyDays\)/);
 assert.match(org,/window\.TIPONAbsenteeism\?\.render\(\{from,to,coop:f\.coop,platform:'',site:'',valid:true,allHistory:!windowRange.selected,noData:!hasAttendance\}\)/);
 assert.match(org,/buildMpcBreakdown\(reportMembers,logRows,coops,summaryFrom,summaryTo,f\.coop\)/);
 assert.doesNotMatch(app,/if\(window.TIPONAbsenteeism\)TIPONAbsenteeism.render/);
 assert.match(abs,/const rangeSelected=!allHistory&&from&&to&&from!==to/);
 assert.doesNotMatch(abs,/const snapshotReview/);
 assert.match(html,/id="dashboardFrom"/);
 assert.match(html,/id="dashboardTo"/);
 assert.match(html,/id="dashboardCoop"/);
 assert.doesNotMatch(html,/id="dashboardPlatform"/);
 assert.doesNotMatch(html,/id="dashboardSite"/);
});


test('Admin attendance correction is not blocked by forbidden raw-punch upload',async()=>{
 const admin={...actor,id:'admin-1',role:'admin'},now='2026-10-28T01:00:00Z';
 const input={...event('in','IN',now),deviceId:'approved-kiosk',cloudAck:true};
 const legacy={...event('old-local','OUT','2026-10-28T06:00:00Z'),sessionId:'unrelated-session',
   deviceId:'shared-browser',cloudAck:false};
 const punches=[input,legacy],outbox=[{id:'admin-fix',type:'attendanceCorrections',orgId:'org-1',ownerId:admin.id,baseRev:0,
  value:{sessionId:'session-1',eventIds:['in'],reason:'Restore missing Time Out',
   changes:{timeIn:now,timeOut:'2026-10-28T08:00:00Z'},original:{timeIn:now,timeOut:''}}}];
 const tables={outbox,punches},calls=[];
 const context={console,Date,Map,Set,Math,Number,setTimeout,clearTimeout,
  navigator:{onLine:true},state:{user:admin,orgId:'org-1',deviceId:'shared-browser',punches},
  $:()=>null,setText:()=>{},TIPONOrgCore:Org,TIPONAuth:{ensureOnline:async()=> 'admin-token'},
  TIPONGitHubBridge:{request:async payload=>{
   calls.push(payload);
   if(payload.action==='submit')throw Object.assign(Error('Only approved User or Physical Kiosk accounts can upload attendance.'),{code:'FORBIDDEN'});
   assert.equal(payload.action,'attendanceCorrect');
   return {ok:true,protocol:Org.PROTOCOL,correction:{sessionId:'session-1',timeIn:now,
    timeOut:'2026-10-28T08:00:00Z',createdOut:true,rev:1}};
  }},
  getAll:async type=>tables[type],getOne:async(type,id)=>tables[type]?.find(x=>x.id===id),
  OrgDB:{rawSave:async(type,entity)=>{const a=tables[type],i=a.findIndex(x=>x.id===entity.id);
    if(i<0)a.push(entity);else a[i]=entity;},
   rawDelete:async(type,id)=>{const a=tables[type],i=a.findIndex(x=>x.id===id);if(i>=0)a.splice(i,1);}}
 };
 context.window=context;vm.createContext(context);
 vm.runInContext(source('sync.js').replace('return {init,start,stop,kick','return {__flush:flush,init,start,stop,kick'),context);
 await context.TIPONSync.__flush();
 assert.deepEqual(calls.map(x=>x.action),['attendanceCorrect']);
 assert.equal(outbox.length,0);
 assert.equal(punches.find(p=>p.id==='old-local').cloudAck,false,'never delete or secretly upload unrelated pending events');
 const synthetic=punches.find(p=>p.id==='attendance-correction-out:session-1');
 assert.equal(synthetic?.timestamp,'2026-10-28T08:00:00Z');
 assert.equal(synthetic.cloudAck,true);
});
test('User correction is submitted before a rejected unrelated raw attendance event',async()=>{
 const now='2026-10-28T01:00:00Z',input={...event('in','IN',now),deviceId:'registered',cloudAck:true};
 const other={...event('pending-out','OUT','2026-10-28T05:00:00Z'),sessionId:'other-session',deviceId:'registered',cloudAck:false};
 const punches=[input,other],outbox=[{id:'user-fix',type:'attendanceCorrections',orgId:'org-1',ownerId:actor.id,baseRev:0,
  value:{sessionId:'session-1',eventIds:['in'],reason:'Add missing Time Out',
   changes:{timeIn:now,timeOut:'2026-10-28T08:00:00Z'},original:{timeIn:now,timeOut:''}}}];
 const tables={punches,outbox},calls=[];
 const context={console,Date,Map,Set,Math,Number,setTimeout,clearTimeout,
  navigator:{onLine:true},state:{user:actor,orgId:'org-1',deviceId:'registered',punches},
  $:()=>null,setText:()=>{},TIPONOrgCore:Org,TIPONAuth:{ensureOnline:async()=> 'user-token'},
  TIPONGitHubBridge:{request:async payload=>{
   calls.push(payload);
   if(payload.action==='submit')throw Object.assign(Error('A queued punch was rejected'),{code:'FORBIDDEN'});
   assert.equal(payload.action,'attendanceCorrect');
   return {ok:true,protocol:Org.PROTOCOL,correction:{sessionId:'session-1',timeIn:now,
    timeOut:'2026-10-28T08:00:00Z',createdOut:true,rev:1}};
  }},
  getAll:async type=>tables[type],getOne:async(type,id)=>tables[type]?.find(x=>x.id===id),
  OrgDB:{rawSave:async(type,entity)=>{const a=tables[type],i=a.findIndex(x=>x.id===entity.id);
    if(i<0)a.push(entity);else a[i]=entity;},
   rawDelete:async(type,id)=>{const a=tables[type],i=a.findIndex(x=>x.id===id);if(i>=0)a.splice(i,1);}}
 };
 context.window=context;vm.createContext(context);
 vm.runInContext(source('sync.js').replace('return {init,start,stop,kick','return {__flush:flush,init,start,stop,kick'),context);
 await assert.rejects(context.TIPONSync.__flush(),/queued punch was rejected/i);
 assert.deepEqual(calls.map(x=>x.action),['attendanceCorrect','submit']);
 assert.equal(outbox.length,0,'successful correction must not be rolled back by an unrelated failed punch');
 assert.equal(punches.find(p=>p.id==='pending-out').cloudAck,false);
 assert.equal(punches.find(p=>p.id==='attendance-correction-out:session-1').cloudAck,true);
});
test('Edit Attendance remains responsive while server sync runs and never claims an unacknowledged save',()=>{
 const app=source('app.js'),sync=source('sync.js'),html=source('index.html');
 const save=app.slice(app.indexOf('async function saveAttendanceCorrection('),app.indexOf('function editAttendanceFromLog('));
 assert.match(save,/await loadCollections\(\);renderTerminalLogs\(\);renderDashboard\(\)/);
 assert.match(save,/void TIPONSync\.submitPendingNow\(\)\.then\(async\(result\)=>/);
 assert.doesNotMatch(save,/const result=await TIPONSync\.submitPendingNow\(\)/);
 assert.match(save,/if\(!pending\)/);
 assert.match(save,/else if\(pending\.errorCode==='NEEDS_REVIEW'\)/);
 assert.match(save,/Correction saved on this device|Attendance edit saved locally/);
 assert.match(sync,/const mayUploadPunches=actor.role==='registrar'\|\|actor.role==='kiosk'/);
 const correction=sync.indexOf("await sendSpecial(special.filter(op=>op.type==='attendanceCorrections'));");
 const punch=sync.indexOf('if(events.length)await send([],events);');
 const unrelated=sync.indexOf("await sendSpecial(special.filter(op=>op.type!=='attendanceCorrections'));");
 assert.ok(correction>=0&&punch>correction&&unrelated>punch);
 assert.match(app,/function canCorrectAttendance\(\)/);
 assert.match(app,/isAdmin\(\)\|\|u.role==='registrar'/);
 assert.match(app,/if\(outDate&&outTime\)changes\.timeOut=attendanceInputStamp\(outDate,outTime\)/);
 assert.match(html,/id="attendanceEditDateOut"/);
 assert.match(html,/id="attendanceEditTimeOut"/);
});
test('Attendance Review labels explain schedule-based provisional review',()=>{
 const report=source('absenteeism.js'),html=source('index.html');
 assert.match(report,/row.lateMembers/);assert.match(report,/No Time Out/);
 assert.match(html,/3 consecutive scheduled workdays/);assert.match(html,/provisional flags for human review/);
 assert.match(html,/Export Review CSV/);
});


test('No-blink enrollment automatically captures three distinct frames and retains duplicate protection',async()=>{
 const src=source('liveness-guard.js'),app=source('app.js'),html=source('index.html');
 const runtime=src.slice(src.indexOf('const ENROLL_SAMPLE_INTERVAL_MS='),src.indexOf('window.TIPONLiveness='));
 assert.match(runtime,/const ENROLL_SAMPLE_INTERVAL_MS=320/);
 assert.match(runtime,/await autoCaptureEnrollmentSample\(descriptor,run\)/);
 assert.doesNotMatch(runtime,/blinkRatio|advance\(|enrollLiveness|Click Capture Sample|openFrames/);
 assert.match(runtime,/findEnrolledFaceConflict\(\[descriptor\],memberId\)/);
 assert.match(runtime,/findEnrolledFaceConflict\(state\.enrollCollected,memberId\)/);
 assert.match(html,/Three face samples capture automatically without blinking/);
 assert.match(html,/id="captureEnrollmentSample" type="button" disabled hidden/);
 assert.match(app,/No blink or button press is required/);
 let time=1000,frame=0,saveCount=0,duplicateChecks=0;
 class Clock extends Date{static now(){time+=400;return time;}}
 const nodes={captureEnrollmentSample:{dataset:{},disabled:true,hidden:true},
  enrollVideo:{readyState:4},retryEnrollment:{hidden:true},enrollProgress:{style:{width:'0%'}}};
 const state={enrollActive:true,enrollRun:1,enrollCollected:[],editMember:{id:'TEST-001',template:{}},
  enrollConflictMemberId:'',enrollFaceMissing:0};
 const ctx={Date:Clock,Math,Number,Array,console,setTimeout:()=>0,navigator:{onLine:true},state,
  $:id=>nodes[id]||null,speakTerminal(){},loadFaceModels(){},startScanner(){},stopScanner(){},
  beginEnrollment:async()=>{},scanTick(){},enrollTick(){},enrollmentMemberKey:()=>'TEST-001',
  detectFaces:async()=>[{descriptor:Array(128).fill(.1+frame*.002)}],
  findEnrolledFaceConflict:()=>{duplicateChecks++;return null;},
  euclidean:(a,b)=>Math.sqrt(a.reduce((total,x,i)=>total+(x-b[i])**2,0)),
  setText(){},playTerminalSound(){},showToast(){},
  finishEnrollment:async()=>{state.enrollActive=false;},saveMemberForm:async()=>{saveCount++;}};
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext(src,ctx);
 for(frame=0;frame<3;frame++)await ctx.enrollTick();
 assert.equal(state.enrollCollected.length,3);
 assert.equal(state.pendingDescriptors.length,3);
 assert.equal(saveCount,1);
 assert.ok(duplicateChecks<=4,'duplicate checking occurs at capture, not every frame');
 assert.equal(state.enrollActive,false);
 assert.equal(state.enrollCaptureBusy,false);
});
test('Enrollment cannot capture multiple faces or mix identities',async()=>{
 const src=source('liveness-guard.js');
 let time=1000,frames=[[],[{descriptor:Array(128).fill(.1)},{descriptor:Array(128).fill(.1)}],
  [{descriptor:Array(128).fill(.1)}],[{descriptor:Array(128).fill(.9)}],
  [{descriptor:Array(128).fill(.1)}]];
 class Clock extends Date{static now(){time+=500;return time;}}
 const nodes={captureEnrollmentSample:{disabled:true,dataset:{},hidden:true},enrollVideo:{readyState:4},
  enrollProgress:{style:{}},retryEnrollment:{hidden:true}};
 const state={enrollActive:true,enrollRun:1,enrollCollected:[],editMember:null,enrollConflictMemberId:''};
 const ctx={Date:Clock,Math,Number,Array,console,setTimeout:()=>0,navigator:{onLine:true},state,
  $:id=>nodes[id]||null,speakTerminal(){},loadFaceModels(){},startScanner(){},stopScanner(){},
  beginEnrollment:async()=>{},scanTick(){},enrollTick(){},enrollmentMemberKey:()=>'TEST-2',
  detectFaces:async()=>frames.shift()||[],
  findEnrolledFaceConflict:()=>null,
  euclidean:(a,b)=>Math.sqrt(a.reduce((sum,x,i)=>sum+(x-b[i])**2,0)),
  setText(){},playTerminalSound(){},showToast(){},finishEnrollment:async()=>{},
  saveMemberForm:async()=>{}};
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext(src,ctx);
 await ctx.enrollTick();assert.equal(state.enrollCollected.length,0);
 await ctx.enrollTick();assert.equal(state.enrollCollected.length,0);
 await ctx.enrollTick();assert.equal(state.enrollCollected.length,1);
 await ctx.enrollTick();assert.equal(state.enrollCollected.length,0,'a different face must reset all samples');
 await ctx.enrollTick();assert.equal(state.enrollCollected.length,1);
});
test('Scoped Work Locations reconcile across devices despite unchanged catalog version and member count',async()=>{
 const src=source('sync.js'),app=source('app.js'),html=source('index.html');
 assert.match(src,/siteCount:seen\.sites\.size,paygroupCount:seen\.paygroups\.size,refreshedAt:Date\.now\(\)/);
 assert.match(src,/forceCatalogRefresh/);
 assert.match(src,/async function refreshDirectory\(\)/);
 assert.match(src,/const ttl=\(state\.page==='sites'\|\|state\.page==='adminSites'\)\?10000:30000/);
 assert.match(app,/attach\('siteRefresh','click',\(\)=>refreshDirectoryView\('sites','siteRefresh'\)\)/);
 assert.match(html,/id="siteRefresh"/);
 assert.doesNotMatch(source('organization.js'),/site\.platform=allowed\[0\]/);
 const section=src.slice(src.indexOf('function catalogId(){'),src.indexOf('function cursorId(){'));
 assert.ok(section.startsWith('function catalogId()'));
 const site=(id,coop='Asiapro',platform='AP Cons')=>({id,name:'Work '+id,coop,platform,rev:1,lat:14,lng:121,radius:150});
 const remote=[site('SITE-A')],local=new Map(),metas=new Map(),counts={catalog:0};
 const user={id:'user-a',role:'registrar',coop:'Asiapro',platform:'AP Cons',version:1,siteIds:[]};
 const state={orgId:'org-x',user,page:'sites'};
 const ctx={state,Date,Math,Promise,Set,Number,String,Object,encodeURIComponent,stopped:false,
  document:{hidden:false},forceCatalogRefresh:false,
  TIPONOrgCore:Org,TIPONAuth:{current:()=>({faceKey:'fake'})},
  TIPONPlatforms:{accept:async()=>{}},
  getAll:async type=>type==='sites'?[...local.values()]:[],
  getOne:async(type,id)=>type==='sites'?local.get(id):metas.get(id),
  OrgDB:{rawSave:async(type,x)=>{if(type==='sites')local.set(x.id,x);else if(type==='meta')metas.set(x.id,x);},
   rawDelete:async(type,id)=>{if(type==='sites')local.delete(id);else metas.delete(id);}},
  setText(){},
  TIPONAPI:{call:async req=>{assert.equal(req.action,'catalog');counts.catalog++;return {
   catalogVersion:12,businessPlatforms:[],members:[],sites:remote.slice(),schedules:[],nextCursor:null,total:0};}}};
 vm.createContext(ctx);vm.runInContext(section,ctx);
 await ctx.pullCatalog(12);
 assert.equal(local.size,1,'first device downloads the approved site');
 assert.equal(counts.catalog,1);
 await ctx.pullCatalog(12);
 assert.equal(counts.catalog,1,'short interval uses a confirmed scoped cache');
 remote.push(site('SITE-B'));
 ctx.forceCatalogRefresh=true;
 await ctx.pullCatalog(12);
 assert.equal(local.size,2,'manual refresh discovers site despite unchanged catalogVersion/member count');
 assert.equal(ctx.forceCatalogRefresh,false);
 const current=[...metas.values()].find(m=>m.siteCount===2);
 assert.ok(current?.refreshedAt);
 current.refreshedAt=Date.now()-45000;
 remote.push(site('SITE-C'));
 await ctx.pullCatalog(12);
 assert.equal(local.size,3,'automatic periodic reconciliation catches a stale backend version');
 ctx.forceCatalogRefresh=true;remote.push(site('OTHER','Tnalak','MSG-SM'));
 await ctx.pullCatalog(12);
 assert.equal(local.size,3,'other MPC/BP sites are never downloaded into this User cache');
});

test('Each sample challenge completes with exactly one blink and no head turn',()=>{
 const ctx={Date,Math,Number,Array,state:{},navigator:{onLine:true},$:()=>null,speakTerminal(){},loadFaceModels(){},startScanner(){},stopScanner(){},beginEnrollment(){},enrollTick(){},blinkRatio:f=>f.ratio};
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext(source('liveness-guard.js'),ctx);
 for(let sample=0;sample<3;sample++){
  const c=ctx.TIPONLiveness.challenge(),t=c.started;
  assert.deepEqual(Array.from(c.order),['blink']);
  for(let i=0;i<8;i++)assert.equal(ctx.TIPONLiveness.advance(c,{ratio:.25},t+i*100).ok,false);
  assert.equal(ctx.TIPONLiveness.advance(c,{ratio:.02},t+900).ok,false);
  assert.equal(ctx.TIPONLiveness.advance(c,{ratio:.25},t+1050).ok,true);
 }
});
test('Member List shows Weekly Work Schedule after Assigned Location with saved work-day checks and shift times',()=>{
 const html=source('index.html'),app=source('app.js'),css=source('style.css');
 const page=html.slice(html.indexOf('id="page-members"'),html.indexOf('id="page-sites"'));
 const headers=[...page.matchAll(/<th(?: [^>]*)?>([^<]+)<\/th>/g)].map(x=>x[1]);
 assert.deepEqual(headers.slice(0,8),['Member','Cooperative','Business Platform','Assigned Location','Paygroup','Weekly Work Schedule','Face Enrollment Status','Actions']);
 const render=app.slice(app.indexOf('function renderMembers('),app.indexOf('let lastUserAddressSearch=',app.indexOf('function renderMembers(')));
 assert.match(render,/renderMemberWorkScheduleCell\(m\)/);
 assert.match(render,/colspan="8"/);
 assert.match(css,/#page-members \.table-wrap>table\{min-width:1400px\}/);
 assert.match(css,/#page-members \.member-schedule-days\{display:grid;grid-template-columns:repeat\(7,minmax\(0,1fr\)\)/);
 const start=app.indexOf('const MEMBER_WORK_DAYS='),end=app.indexOf('function fillMemberWorkSchedule(',start);
 assert.ok(start>0&&end>start);
 const module=app.slice(start,end);
 const escape=value=>String(value).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
 const context={esc:escape,Number,String,Set};
 vm.createContext(context);
 vm.runInContext(module+'\nthis.display=renderMemberWorkScheduleCell;',context);
 const workWeek=context.display({workSchedule:{enabled:true,days:[1,2,3,4,5],start:'08:00',end:'17:00'}});
 assert.match(workWeek,/role="group"/);
 assert.match(workWeek,/Weekly Work Schedule: Mon, Tue, Wed, Thu, Fri/);
 assert.equal((workWeek.match(/member-schedule-day is-selected/g)||[]).length,5);
 assert.equal((workWeek.match(/member-schedule-day/g)||[]).length,8); // includes wrapper class in count; count exact day elements below
 assert.equal((workWeek.match(/class="member-schedule-day(?: is-selected)?"/g)||[]).length,7);
 assert.match(workWeek,/<small>Start Time<\/small><b>08:00<\/b>/);
 assert.match(workWeek,/<small>End Time<\/small><b>17:00<\/b>/);
 const legacy=context.display({workDays:'1,3,5',workStart:'07:00',workEnd:'16:00'});
 assert.equal((legacy.match(/class="member-schedule-day is-selected"/g)||[]).length,3);
 assert.match(legacy,/07:00/);
 assert.match(legacy,/16:00/);
 const unset=context.display({workSchedule:{days:[],start:'',end:''}});
 assert.match(unset,/—/);
 assert.doesNotMatch(unset,/is-selected/);
 const disabled=context.display({workSchedule:{enabled:false,days:[1,2],start:'09:00',end:'18:00'}});
 assert.match(disabled,/—/);
 const safe=context.display({workSchedule:{days:[1],start:'"><script>',end:'17:00'}});
 assert.doesNotMatch(safe,/<script>/);
});

test('Admin Add Work Location begins at Select cooperative instead of Asiapro',()=>{
 const sourceCode=source('site-scope.js'),mapping={Asiapro:['IMG','AP Cons'],'Gawa at Kalinga':['GAK']};
 const coop={value:'Asiapro',innerHTML:'',required:false,disabled:false},
  platform={value:'AP Cons',innerHTML:'',required:false,disabled:false},
  hint={hidden:true,textContent:''},single={hidden:false},multi={hidden:false};
 const nodes={siteCoop:coop,sitePlatform:platform,siteScopeHint:hint};
 const ctx={window:{TIPONCoopPlatforms:mapping},state:{user:{role:'admin',coop:'Asiapro',platform:'IMG'}},
  TIPONOrgCore:{COOPS:Object.keys(mapping)},esc:s=>String(s),
  document:{readyState:'loading',addEventListener(){},
   getElementById:id=>nodes[id]||null,
   querySelectorAll:selector=>selector==='[data-site-scope-single]'?[single]:
     selector==='[data-site-scope-multi]'?[multi]:[]}};
 vm.createContext(ctx);vm.runInContext(sourceCode,ctx);
 ctx.window.TIPONSiteScopes.reset(null,true);
 assert.equal(coop.value,'','Add should not inherit the Admin profile cooperative');
 assert.match(coop.innerHTML,/<option value="">Select cooperative<\/option>/);
 assert.equal(coop.required,true);assert.equal(coop.disabled,false);
 assert.equal(platform.value,'','BP must not auto-select without a cooperative');
 assert.equal(platform.disabled,true);
 assert.throws(()=>ctx.window.TIPONSiteScopes.pairs(null),/Select a Cooperative/);
 ctx.window.TIPONSiteScopes.reset({coop:'Asiapro',platform:'IMG'},true);
 assert.equal(coop.value,'Asiapro','Edit retains the saved Cooperative');
 assert.equal(platform.value,'IMG','Edit retains the saved Business Platform');
 assert.equal(platform.disabled,false);
 ctx.state.user={role:'registrar',coop:'Gawa at Kalinga',platform:'GAK'};
 ctx.window.TIPONSiteScopes.reset(null,false);
 assert.equal(coop.value,'Gawa at Kalinga','User remains scoped to assigned Cooperative');
 assert.equal(coop.disabled,true);
 assert.equal(platform.value,'GAK','User sees their assigned Business Platform');
 assert.equal(platform.disabled,true,'User cannot choose a different BP');
 assert.equal(single.hidden,false,'User Cooperative and BP fields are visible');
 assert.equal(multi.hidden,true,'Multi-select mode remains hidden');
 assert.match(hint.textContent,/approved User account scope/);
 assert.deepEqual(JSON.parse(JSON.stringify(ctx.window.TIPONSiteScopes.pairs(null))),[{coop:'Gawa at Kalinga',platform:'GAK'}]);
 ctx.state.user={role:'registrar',coop:'Gawa at Kalinga',platform:''};
 ctx.window.TIPONSiteScopes.reset(null,false);
 assert.equal(single.hidden,false);
 assert.equal(platform.value,'','reset must not reuse a stale BP from a previous account');
 assert.throws(()=>ctx.window.TIPONSiteScopes.pairs(null),/Ask an Administrator to complete your account scope/);
});

test('Work Location Business Platforms are filtered by selected cooperative',()=>{
 const nodes={siteCoop:{value:'Asiapro'},sitePlatform:{value:'IMG'},siteCoopChoices:{querySelectorAll:()=>[]},sitePlatformChoices:{querySelectorAll:()=>[]}};
 const mapping={Asiapro:['IMG','AP Cons','Contracting','MSG-NW','ATS'],'Gawa at Kalinga':['GAK']};
 const ctx={window:{TIPONCoopPlatforms:mapping},TIPONOrgCore:{COOPS:Object.keys(mapping)},document:{readyState:'loading',addEventListener(){},querySelectorAll(){return[]},getElementById:id=>nodes[id]},isAdmin:()=>true,esc:s=>String(s)};
 vm.createContext(ctx);vm.runInContext(source('site-scope.js'),ctx);
 const pairs=ctx.window.TIPONSiteScopes.pairs(null);
 assert.deepEqual(JSON.parse(JSON.stringify(pairs)),[{coop:'Asiapro',platform:'IMG'}]);
 nodes.sitePlatform.value='GAK';assert.throws(()=>ctx.window.TIPONSiteScopes.pairs(null),/not assigned/);
});
test('Server acknowledgment clears all member pending flags',async()=>{
 const sync=source('sync.js'),start=sync.indexOf('  async function markOps('),end=sync.indexOf('  const wire=',start);
 let record={id:'member',rev:0,_pendingOp:'op',pendingEdit:true,pendingFaceUpdate:true,syncIssue:'old'},removed;
 const op={id:'op',type:'members',value:{id:'member'},baseRev:0};
 const ctx={getAll:async()=>[op],db:{transaction(){const tx={objectStore:type=>type==='outbox'?{delete:id=>removed=id}:{get(){const request={};queueMicrotask(()=>{request.result=record;request.onsuccess();tx.oncomplete();});return request;},put:value=>record=value}};return tx;}}};
 vm.createContext(ctx);vm.runInContext(sync.slice(start,end),ctx);
 await ctx.markOps({ackOps:['op'],receipts:[{type:'members',id:'member',rev:1}]});
 assert.equal(removed,'op');assert.equal(record.rev,1);
 for(const key of ['_pendingOp','pendingEdit','pendingFaceUpdate','syncIssue'])assert.equal(key in record,false);
});

test('Login hero is text-only and prominently placed below Federation branding',()=>{
 const html=source('index.html'),sw=source('sw.js');
 const hero=html.slice(html.indexOf('<aside class="login-story"'),html.indexOf('</aside>'));
 assert.doesNotMatch(hero,/<img[^>]*login-team-art/);
 assert.doesNotMatch(html,/<link[^>]*rel="preload"[^>]*login-workers/);
 assert.ok(hero.includes('TIPON KABILANG / COOPERATIVE ATTENDANCE'));
 assert.ok(hero.includes('Kabilang Ka.<br/><em>Mahalaga Ka.</em>'));
 assert.ok(hero.includes('Bawat isa, mahalaga.'));
 assert.ok(html.includes('text-only landing visual, immediately under Federation logo'));
 assert.match(html,/grid-template-rows:auto minmax\(min-content,1fr\) auto/);
 assert.match(html,/align-self:center;justify-self:stretch/);
 assert.match(html,/width:100%;max-width:100%;margin:0;/);
 assert.match(html,/text-align:left;transform:none/);
 assert.match(html,/\.login-story \.story-bottom\{margin-top:0\}/);
 assert.match(html,/\.login-accent-rule\{width:120px;height:7px\}/);
 assert.ok(!sw.includes("'./login-workers.webp'"));
});
test('Work Location creation writes an atomic site and outbox record for offline synchronization',()=>{
 const app=source('app.js'),start=app.indexOf('async function saveSiteForm('),end=app.indexOf('async function queueWorkLocationDelete',start);
 assert.ok(start>=0&&end>start);
 const body=app.slice(start,end);
 assert.doesNotMatch(body,/Connect to the internet to centrally register Work Locations/);
 assert.match(body,/db\.transaction\(\['sites','outbox'\],'readwrite'\)/);
 assert.match(body,/type:'sites'/);
 assert.match(body,/ownerId:state\.user\.id/);
 assert.match(body,/if\(!navigator\.onLine\)/);
 assert.match(body,/TIPONSync\.submitPendingNow/);
});
test('Offline readiness verifies the cached app shell, IndexedDB stores and active Service Worker',()=>{
 const app=source('app.js'),html=source('index.html'),sw=source('sw.js');
 assert.match(app,/async function checkOfflineFoundation\(\)/);
 assert.match(app,/DB_STORE\.every\(name=>db\.objectStoreNames\.contains\(name\)\)/);
 assert.match(html,/id="offlineFoundationStatus"/);
 assert.ok(!app.includes("'./login-workers.webp'"));
 assert.ok(!sw.includes("'./login-workers.webp'"));
});
test('Server acknowledgment clears Work Location pending flags',async()=>{
 const sync=source('sync.js'),start=sync.indexOf('  async function markOps('),end=sync.indexOf('  const wire=',start);
 let record={id:'site',rev:0,orgId:'org-1',_pendingOp:'site-op',pendingEdit:true,syncIssue:'old'},removed;
 const op={id:'site-op',type:'sites',value:{id:'site'},baseRev:0};
 const ctx={getAll:async()=>[op],db:{transaction(){const tx={objectStore:type=>type==='outbox'?{delete:id=>removed=id}:{get(){const request={};queueMicrotask(()=>{request.result=record;request.onsuccess();tx.oncomplete();});return request;},put:value=>record=value}};return tx;}}};
 vm.createContext(ctx);vm.runInContext(sync.slice(start,end),ctx);
 await ctx.markOps({ackOps:['site-op'],receipts:[{type:'sites',id:'site',rev:1}]});
 assert.equal(removed,'site-op');assert.equal(record.rev,1);
 for(const key of ['_pendingOp','pendingEdit','syncIssue'])assert.equal(key in record,false);
});
test('Offline Business Platform additions sync idempotently against the central directory',async()=>{
 const admin={...actor,role:'admin'};
 const outbox=[{id:'bp-op',type:'platformChanges',orgId:'org-1',ownerId:admin.id,createdAt:'2026-11-03T00:00:00.000Z',
  value:{action:'add',name:'Test Platform',code:'TP',abbreviation:'TP'},everSent:false}];
 let codes=['AP Cons'],details=[{name:'Asiapro Construction',code:'AP Cons'}];
 const calls=[],synced=[];
 const ctx={console,setTimeout,clearTimeout,Date,Map,Set,navigator:{onLine:true},
  state:{user:admin,orgId:'org-1',deviceId:'device-1',punches:[]},
  $:()=>null,setText:()=>{},TIPONOrgCore:Org,
  TIPONAuth:{current:()=>admin,ensureOnline:async()=>'token'},
  TIPONGitHubBridge:{request:async payload=>{
    if(payload.action==='platforms')return {ok:true,protocol:Org.PROTOCOL,businessPlatforms:[...codes],businessPlatformRecords:[...details]};
    calls.push(payload);
    if(payload.action==='platformAdd'){codes.push(payload.abbreviation);details.push({name:payload.name,code:payload.abbreviation});}
    return {ok:true,protocol:Org.PROTOCOL};
  }},
  TIPONPlatforms:{
   accept:async(nextCodes,nextDetails)=>{codes=nextCodes;details=nextDetails;},
   records:()=>details.map(item=>({code:item.code,name:item.name})),
   markSynced:code=>synced.push(code),setPendingStatus:()=>{}
  },
  getAll:async name=>name==='outbox'?outbox:[],
  getOne:async(name,id)=>outbox.find(item=>item.id===id),
  OrgDB:{rawDelete:async(name,id)=>{const i=outbox.findIndex(item=>item.id===id);if(i>=0)outbox.splice(i,1);},
   rawSave:async(name,value)=>{const i=outbox.findIndex(item=>item.id===value.id);if(i>=0)outbox[i]=value;}}
 };
 ctx.window=ctx;vm.createContext(ctx);
 const script=source('sync.js').replace('return {init,start,stop,kick','return {__flush:flush,init,start,stop,kick');
 vm.runInContext(script,ctx);
 await ctx.TIPONSync.__flush();
 assert.equal(calls.length,1);assert.equal(calls[0].action,'platformAdd');
 assert.equal(outbox.length,0);assert.deepEqual(synced,['TP']);
});

test('Admin Add Work Location includes a required address while User Add retains its existing behavior',()=>{
 const html=source('index.html'),app=source('app.js');
 const site=html.slice(html.indexOf('<dialog class="form-dialog" id="siteDialog"'),
   html.indexOf('<dialog class="form-dialog" id="memberDialog"'));
 assert.match(site,/<input id="siteName"[^>]*required/);
 assert.match(site,/<select id="siteCoop" required/);
 assert.match(site,/<select id="sitePlatform" required/);
 assert.match(site,/<section id="siteAddressSection"[^>]*hidden>/);
 assert.match(site,/<input id="siteAddress" aria-required="false"/);
 assert.doesNotMatch(site,/<input id="siteAddress" required/);
 assert.match(site,/<input id="siteLat"[^>]*required/);
 assert.match(site,/<input id="siteLng"[^>]*required/);
 assert.match(site,/id="adminMapCanvas"/);
 assert.match(site,/id="siteUseGps"/);
 assert.match(site,/<div class="site-identity-fields">\s*<label class="site-name-field">/);
 assert.match(site,/<div class="site-scope-row">\s*<div class="site-scope-column">/);
 assert.match(html,/#siteDialog \.site-identity-fields\{display:grid;grid-template-columns:minmax\(0,1fr\);gap:18px;width:100%/);
 assert.match(html,/#siteDialog \.site-identity-fields>\.site-name-field #siteName\{width:100%;max-width:none;box-sizing:border-box\}/);
 assert.match(html,/#siteDialog \.site-scope-row\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:16px;width:100%/);
 assert.match(html,/#siteDialog \.site-identity-fields input,#siteDialog \.site-identity-fields select\{display:block;width:100%;height:50px;min-height:50px;margin:0\}/);
 const open=app.slice(app.indexOf('function openSiteForm('),app.indexOf('function updateSiteMap(',app.indexOf('function openSiteForm(')));
 assert.match(open,/const addressRequired=isAdmin\(\)\|\|!!site/);
 assert.match(open,/addressSection\.hidden=!addressRequired/);
 assert.match(open,/addressField\.required=addressRequired/);
 assert.match(open,/addressRequired\?'true':'false'/);
 const save=app.slice(app.indexOf('async function saveSiteForm('),app.indexOf('async function saveSiteForm(')+4300);
 assert.match(save,/const address=addressText\|\|/);
 assert.match(save,/GPS coordinates: /);
 assert.match(save,/if\(\(admin\|\|previous\)&&!addressText\)/);
 assert.doesNotMatch(save,/if\(!address\)\{showToast\('Address \/ Site Description is required/);
 assert.match(save,/const site=\{id:current\?\.id\|\|uuid\(\),name,coop:pair\.coop,platform:pair\.platform,address,/);
});
test('Business Platform modal requires cooperative and backend persists new custom BP MPC association',()=>{
 const html=source('index.html'),front=source('platforms.js'),sync=source('sync.js'),backend=source('backend-patch/BPDirectory.gs');
 const form=html.slice(html.indexOf('<dialog class="form-dialog platform-dialog"'),html.indexOf('</form></dialog>',html.indexOf('<dialog class="form-dialog platform-dialog"')));
 assert.match(form,/<select id="newPlatformCooperative" required>/);
 assert.match(form,/<option value="">Select cooperative<\/option>/);
 assert.match(front,/coopSelect\.innerHTML='<option value="">Select cooperative<\/option>'\+TIPONOrgCore\.COOPS/);
 assert.doesNotMatch(front,/This Business Platform is not assigned to the selected Cooperative in the approved mapping/);
 assert.match(front,/info\.businessPlatformCooperativeSupported!==true/);
 assert.match(sync,/abbreviation:code,coop:value\.coop/);
 const mpc=Org.COOPS,coop=mpc[0],other=mpc.find(x=>x!==coop);
 const props=new Map(),codes=Org.DEFAULT_PLATFORMS.slice();
 const ctx={Date,Math,Number,Map,Set,Array,Object,String,JSON,
  Utilities:{newBlob:value=>({getBytes:()=>new TextEncoder().encode(value)})},
  TIPONOrgCore:Org,
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});},
  tp5Props_:()=>({getProperty:key=>props.get(key)||'',setProperty:(key,value)=>props.set(key,value)}),
  tp5PlatformNames_:()=>codes.slice(),
  tp5AddPlatform_:(actor,details)=>codes.push(details.name),
  tp5Read_:()=>[],tp5Admin_:actor=>{if(actor.role!=='admin')throw Error('Admin required');},
  tp5Reply_:response=>response,tp5Bump_:()=>1,tp5Audit_:()=>{}
 };
 vm.createContext(ctx);vm.runInContext(backend,ctx);
 const registered=ctx.tp5BPAdd_({role:'admin'},{name:'Synthetic Test Business Platform',abbreviation:'SYNTH-BP',coop});
 assert.equal(registered.businessPlatformCooperativeSupported,true);
 const row=registered.businessPlatformRecords.find(x=>x.abbreviation==='SYNTH-BP');
 assert.equal(row.coop,coop);
 assert.equal(row.coops.length,1);
 assert.equal(row.coops[0],coop);
 assert.equal(ctx.tp5BPAllowedCoop_(coop,'SYNTH-BP'),true);
 assert.equal(ctx.tp5BPAllowedCoop_(other,'SYNTH-BP'),false);
 assert.ok(props.has('TP5_PLATFORM_RECORDS'));
 assert.throws(()=>ctx.tp5BPAdd_({role:'admin'},{name:'No Cooperative',abbreviation:'NO-COOP',coop:''}),/approved Cooperative/);
 assert.throws(()=>ctx.tp5BPAdd_({role:'registrar'},{name:'Wrong Role',abbreviation:'USER-BP',coop}),/Admin required/);
 assert.throws(()=>ctx.tp5BPAdd_({role:'admin'},{name:'Duplicate',abbreviation:'SYNTH-BP',coop}),/already exists/);
});

test('Business Platforms table has four matching column headers with compact, aligned Action buttons',()=>{
 const html=source('index.html'),platforms=source('platforms.js');
 const section=html.slice(html.indexOf('<section class="panel table-panel bp-directory-panel"'),html.indexOf('<tbody id="adminBPRows"'));
 assert.ok(section.length>0,'Business Platforms directory markup is present');
 assert.match(section,/<table class="bp-directory-table"/);
 const headers=[...section.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map(match=>match[1]);
 assert.deepEqual(headers,['Business Platforms Name','Business Platform','Cooperatives','Action']);
 const widths=[...section.matchAll(/<col style="width:(\d+)%"/g)].map(match=>Number(match[1]));
 assert.deepEqual(widths,[34,17,27,22]);
 assert.equal(widths.reduce((a,b)=>a+b,0),100);
 assert.match(html,/<tbody id="adminBPRows"><tr><td colspan="4">/);
 assert.match(html,/\.bp-directory-table\{width:100%;min-width:780px;table-layout:fixed;/);
 assert.doesNotMatch(html,/#page-adminSites \.bp-directory-panel table td:nth-child\(3\)\{width:180px\}/);
 const renderer=platforms.slice(platforms.indexOf('function renderDirectory()'),platforms.indexOf('function render(){'));
 assert.match(renderer,/<td><b>'\+esc\(x\.coops\?\.join\(', '\)\|\|x\.coop\|\|'—'\)/);
 assert.match(renderer,/<td><div class="bp-row-actions">/);
 assert.match(renderer,/data-bp-edit/);
 assert.match(renderer,/data-bp-delete/);
 assert.match(renderer,/'<tr><td colspan="4">/);
});

test('Admin and User schedule-only backend edits are scoped, validated and preserve biometric attendance data',()=>{
 const backend=source('backend-patch/MemberLocationEdit.gs'),app=source('app.js'),
   sync=source('sync.js'),docs=source('backend-patch/README_MEMBER_LOCATION.md');
 assert.match(backend,/function tp5MemberWorkScheduleUpdateV2_\(actor,q\)/);
 assert.match(backend,/actor\.role==='admin'\|\|actor\.role==='registrar'/);
 assert.match(backend,/TIPONOrgCore\.inScope\(actor,old\)/);
 assert.match(backend,/tp5MemberWorkScheduleV2_\(q\.workSchedule,old\.workSchedule\)/);
 assert.match(backend,/tp5ApplyMemberScheduleColumnsV2_\(next,schedule\)/);
 assert.match(backend,/MEMBER_UPDATE_WEEKLY_SCHEDULE/);
 assert.match(app,/scheduleOnly\?'memberWorkScheduleUpdateV2'/);
 assert.match(app,/mode:scheduleOnly\?'weeklySchedule':'memberEdit'/);
 assert.match(sync,/op\.value\?\.mode==='weeklySchedule'/);
 assert.match(sync,/if\(scheduleOnly\)throw Object\.assign/);
 assert.match(sync,/workSchedule:original\.workSchedule\|\|null/);
 assert.match(docs,/if\(action==='memberWorkScheduleUpdateV2'\)return tp5Lock_/);
 const template={alg:'AES-GCM',iv:'dummy-iv-only-for-synthetic-test',data:'encrypted-placeholder'},
   attendance=[{id:'historical-event',type:'IN',timestamp:'2026-10-28T00:00:00Z'}];
 let member={id:'m-1',memberNumber:'M1',name:'Synthetic Worker',coop:'Asiapro',
   platform:'IMG',siteId:'site-1',siteIds:['site-1'],template,rev:3,active:true};
 const audits=[],ctx={Date,Math,Number,Map,Set,Array,Object,String,
  TIPONOrgCore:Org,
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});},
  tp5Find_:(type,id)=>type==='members'&&member.id===id?member:null,
  tp5Safe_:value=>({...value}),
  tp5Now_:()=> '2026-11-04T08:00:00Z',
  tp5Put_:(table,value)=>{assert.equal(table,'members');member=value;},
  tp5RefreshMemberDirectory_:()=>{},
  tp5Bump_:()=>42,
  tp5Audit_:(actor,action,id,message)=>audits.push({actor,action,id,message}),
  tp5Reply_:value=>value
 };
 vm.createContext(ctx);vm.runInContext(backend,ctx);
 const admin={id:'admin-1',role:'admin'},user={...actor,id:'user-1'},
  week={enabled:true,days:[1,2,3,4,5],start:'08:00',end:'18:30',grace:0};
 const saved=ctx.tp5MemberWorkScheduleUpdateV2_(admin,{memberId:'m-1',baseRev:3,workSchedule:week});
 assert.equal(saved.member.rev,4);
 assert.equal(member.workDays,'1,2,3,4,5');assert.equal(member.workStart,'08:00');
 assert.equal(member.workEnd,'18:30');assert.equal(member.workGrace,0);
 assert.equal(member.template,template);assert.deepEqual(member.siteIds,['site-1']);
 assert.equal(attendance.length,1);
 assert.equal(audits[0].action,'MEMBER_UPDATE_WEEKLY_SCHEDULE');
 const weekUser={enabled:true,days:[1,3,5,6],start:'07:00',end:'15:30',grace:15};
 const updated=ctx.tp5MemberWorkScheduleUpdateV2_(user,{memberId:'m-1',baseRev:4,workSchedule:weekUser});
 assert.equal(updated.member.rev,5);
 assert.equal(member.workDays,'1,3,5,6');assert.equal(member.workGrace,15);
 assert.equal(member.template,template);
 assert.throws(()=>ctx.tp5MemberWorkScheduleUpdateV2_({id:'user-2',role:'registrar',coop:'Worklife',platform:'OCG'},{
  memberId:'m-1',baseRev:5,workSchedule:week
 }),/your MPC\/BP/);
 assert.throws(()=>ctx.tp5MemberWorkScheduleUpdateV2_({role:'kiosk'},{
  memberId:'m-1',baseRev:5,workSchedule:week
 }),/approved Administrator or User/);
 assert.throws(()=>ctx.tp5MemberWorkScheduleUpdateV2_(user,{memberId:'m-1',baseRev:4,workSchedule:week}),/changed on another device/);
 assert.throws(()=>ctx.tp5MemberWorkScheduleUpdateV2_(admin,{memberId:'m-1',baseRev:5,workSchedule:{
  enabled:true,days:[],start:'08:00',end:'18:00'
 }}),/one or more valid work days/);
 const unchanged=ctx.tp5MemberWorkScheduleUpdateV2_(user,{memberId:'m-1',baseRev:5,workSchedule:weekUser});
 assert.equal(unchanged.unchanged,true);
 assert.equal(member.rev,5);
 assert.equal(audits.length,2);
});

test('Member weekly schedule overrides work-location schedule and determines scheduled days',()=>{
  const site={id:'site-1',schedule:{enabled:true,days:[1,2,3,4,5],start:'08:00',end:'17:00'}};
  const member={id:'M1',workSchedule:{enabled:true,days:[2,4],start:'07:30',end:'16:30'}};
  const tuesday=Org.scheduled(member,site,'2026-11-03',[]);
  assert.equal(tuesday.kind,'REQUIRED');assert.equal(new Date(tuesday.start).toISOString(),'2026-11-02T23:30:00.000Z');
  assert.equal(Org.scheduled(member,site,'2026-11-04',[]).kind,'REST');
  assert.equal(Org.scheduled(member,site,'2026-11-05',[]).kind,'REQUIRED');
});
test('Admin-created new member records remain eligible for immediate sync',()=>{
  const sync=source('sync.js'),app=source('app.js');
  assert.match(sync,/Number\(x\.baseRev\)>0/);
  assert.match(sync,/Number\(op\.baseRev\)===0&&!op\.value\?\.deleted&&op\.value\?\.template\?\.alg==='AES-GCM'/);
  assert.match(app,/submitPendingNow\(opId\)/);
  assert.match(sync,/priorityOperationId&&eligible\.find/);
});
test('Every cooperative-scoped Business Platform picker uses the cooperative mapping',()=>{
  const platforms=source('platforms.js'),org=source('org-core.js'),html=source('index.html');
  assert.match(platforms,/function fillScoped\(coopId,platformId,preferred\)/);
  assert.match(platforms,/function optionsForCoop\(coop\)/);
  for(const code of ['memberCoop','registerCoop','adminAccountCoop','adminMemberCoop','terminalLogCoop'])assert.ok(html.includes('id=\"'+code+'\"'));
  assert.match(platforms,/<b>'\+esc\(x\.coops\?\.join\('/);
  assert.ok(org.includes('"Tnalak":["MSG-SM"]'));
});

test('Member transfer and Admin edit save the validated weekly schedule centrally',()=>{
  const workSchedule={enabled:true,days:[1,3,5],start:'07:00',end:'16:00',grace:5};
  const {ctx,members}=backend(),user=ctx.tp5UserMemberTransferUpdateV2_(actor,{memberId:'TEST-1',baseRev:2,changes:{name:members[0].name,memberNumber:'TEST-1',coop:'Worklife',platform:'OCG',siteIds:['site-2'],workSchedule}});
  assert.deepEqual(JSON.parse(JSON.stringify(user.member.workSchedule)),workSchedule);
  assert.equal(user.member.workDays,'1,3,5');assert.equal(user.member.workStart,'07:00');assert.equal(user.member.workEnd,'16:00');assert.equal(user.member.workGrace,5);
  const {ctx:adminCtx,members:adminMembers}=backend(),admin=adminCtx.tp5AdminMemberUpdateV2_({id:'admin-1',role:'admin',username:'admin'},{memberId:'TEST-1',baseRev:2,changes:{name:adminMembers[0].name,memberNumber:'TEST-1',coop:'Asiapro',platform:'IMG',siteIds:['site-1'],workSchedule}});
  assert.deepEqual(JSON.parse(JSON.stringify(admin.member.workSchedule)),workSchedule);
  assert.equal(admin.member.workDays,'1,3,5');assert.equal(admin.member.workStart,'07:00');assert.equal(admin.member.workEnd,'16:00');assert.equal(admin.member.workGrace,5);
  assert.throws(()=>adminCtx.tp5AdminMemberUpdateV2_({id:'admin-1',role:'admin'},{memberId:'TEST-1',baseRev:2,changes:{name:adminMembers[0].name,coop:'Asiapro',platform:'IMG',siteIds:['site-1'],workSchedule:{enabled:true,days:[8],start:'07:00',end:'16:00'}}}),/valid work days/);
});

// Record ownership checks are independent of capture or identity-verification methods.
test('Attendance edits reject a different or missing member ID without changing the ledger',()=>{
 const fixture=attendanceCorrectionBackend([event('in','IN','2026-10-28T01:00:00Z')]);
 for(const memberId of ['OTHER-MEMBER','',undefined]){
  assert.throws(()=>fixture.ctx.tp5AttendanceCorrect_(actor,{sessionId:'session-1',memberId,baseRev:0,changes:{},delete:true,reason:'Remove bad punch'}),error=>error.code==='MEMBER_MISMATCH');
 }
 assert.equal(fixture.operations.length,0);assert.equal(fixture.audits.length,0);assert.equal(fixture.projections.length,0);
 assert.equal(fixture.rawEvents[0].deleted,undefined);
});
test('Backend normalization cannot hide a second member behind duplicate punch directions',()=>{
 const fixture=attendanceCorrectionBackend([event('in-a','IN','2026-10-28T01:00:00Z'),{...event('in-b','IN','2026-10-28T01:01:00Z'),memberId:'OTHER-MEMBER'}]);
 assert.throws(()=>fixture.ctx.tp5ProjectAttendanceSafe_(fixture.rawEvents),/conflicting member IDs/);
 assert.throws(()=>fixture.ctx.tp5AttendanceCorrect_(actor,{sessionId:'session-1',memberId:'TEST-1',baseRev:0,changes:{},delete:true,reason:'Remove bad punch'}),/conflicting member IDs/);
 assert.equal(fixture.operations.length,0);
});

test('Local attendance correction rejects mixed-member events before any write',async()=>{
 const app=source('app.js');
 const start=app.indexOf('async function saveAttendanceCorrection('),end=app.indexOf('async function ',start+1);
 const ctx={canCorrectAttendance:()=>true,getAll:async()=>[],state:{orgId:'org-1',user:actor,punches:[{...event('other','IN','2026-10-28T01:00:00Z'),memberId:'OTHER-MEMBER'}]},attendanceRowByKey:()=>null};
 vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
 await assert.rejects(()=>ctx.saveAttendanceCorrection({key:'session-1',memberId:'TEST-1',eventIds:['other']},{},'Correct test record'),/conflicting member or session IDs/);
});

test('Attendance read cursor changes with Cooperative/BP scope and keeps location order stable',()=>{
 const src=source('sync.js'),start=src.indexOf('function cursorId(){'),end=src.indexOf('async function pull(',start);
 const user={id:'same-account',role:'registrar',coop:'Asiapro',platform:'AP Cons',version:1,siteIds:['B','A']};
 const ctx={state:{orgId:'org',user},TIPONOrgCore:Org};vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);
 const original=ctx.cursorId();
 user.siteIds.reverse();assert.equal(ctx.cursorId(),original);
 user.platform='IMG';assert.notEqual(ctx.cursorId(),original);
 user.platform='AP Cons';user.coop='Tnalak';assert.notEqual(ctx.cursorId(),original);
 user.coop='Asiapro';assert.equal(ctx.cursorId(),original);
});
test('Reconnect requests a follow-up cycle instead of losing a sync request during an active run',()=>{
 const src=source('sync.js'),start=src.indexOf('  function schedule(){'),end=src.indexOf('  async function markOps(',start);
 const delays=[],ctx={stopped:false,activeRun:Promise.resolve(),busy:true,rerunRequested:false,
  timer:null,attempt:4,siteFastRetry:0,forceCatalogRefresh:false,
  state:{punches:[],orgId:'org',deviceId:'device'},window:{},navigator:{},
  setTimeout:(fn,ms)=>{delays.push(ms);return delays.length;},clearTimeout(){},run(){},render(){}};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);
 ctx.resumeSync();
 assert.equal(ctx.attempt,0);assert.equal(ctx.forceCatalogRefresh,true);assert.equal(ctx.rerunRequested,true);
 assert.equal(delays.length,0,'a timer must not be consumed by the already-running cycle');
 ctx.activeRun=null;ctx.busy=false;ctx.schedule();assert.equal(delays.pop(),100);assert.equal(ctx.rerunRequested,false);
 ctx.schedule();assert.equal(delays.pop(),2500,'normal interval resumes after the requested follow-up');
});

test('Separate devices download the same member details and sites for their Cooperative/BP',async()=>{
 const src=source('sync.js'),section=src.slice(src.indexOf('function catalogId(){'),src.indexOf('function cursorId(){'));
 const remoteMembers=[
  {id:'000123',memberNumber:'000123',name:'Synthetic Member One',coop:'Asiapro',platform:'AP Cons',rev:1,createdBy:'other-user'},
  {id:'456789',memberNumber:'456789',name:'Synthetic Member Two',coop:'Asiapro',platform:'AP Cons',rev:1,createdBy:'other-user'},
  {id:'outside',name:'Different BP',coop:'Asiapro',platform:'IMG',rev:1}
 ];
 const remoteSites=[{id:'site-shared',name:'Shared Site',coop:'Asiapro',platform:'AP Cons',rev:1}];
 function device(){
  const stores={members:new Map(),sites:new Map(),schedules:new Map(),meta:new Map(),outbox:new Map()};
  const ctx={state:{orgId:'org-shared',user:{id:'same-account',role:'registrar',coop:'Asiapro',platform:'AP Cons',version:1,siteIds:[]},page:'members'},
   forceCatalogRefresh:false,stopped:false,document:{hidden:false},encodeURIComponent,TIPONOrgCore:Org,TIPONPlatforms:{accept:async()=>{}},
   getAll:async type=>[...stores[type].values()],getOne:async(type,id)=>stores[type].get(id),
   OrgDB:{rawSave:async(type,value)=>stores[type].set(value.id,value),rawDelete:async(type,id)=>stores[type].delete(id)},setText(){},
   TIPONAPI:{call:async()=>({catalogVersion:1,members:remoteMembers,sites:remoteSites,schedules:[],nextCursor:null,total:remoteMembers.length})}};
  vm.createContext(ctx);vm.runInContext(section,ctx);return {ctx,stores};
 }
 const a=device(),b=device();
 await a.ctx.pullCatalog(1);await b.ctx.pullCatalog(1);
 for(const d of [a,b]){
  assert.deepEqual([...d.stores.members.keys()],['000123','456789'],'show every in-scope member regardless of creator and preserve leading zeroes');
  assert.deepEqual([...d.stores.sites.keys()],['site-shared']);
 }
 const pending={id:'local-offline-site',orgId:'org-shared',coop:'Asiapro',platform:'AP Cons',_pendingOp:'offline-operation'};
 a.stores.sites.set(pending.id,pending);
 a.ctx.forceCatalogRefresh=true;await a.ctx.pullCatalog(1);
 assert.equal(a.stores.sites.get(pending.id)._pendingOp,'offline-operation','refresh must preserve unsynchronized offline changes');
 assert.equal(b.stores.sites.has(pending.id),false,'local-only changes cannot appear on another device before server acceptance');
});

test('Raw attendance reader never applies overlays or recursively reads the ledger',()=>{
 const rows=[['a','digest',JSON.stringify(event('a','IN','2026-10-28T01:00:00Z')),'received'],['','','','']];
 let overlays=0,allReads=0;
 const ctx={TP5:{events:'ledger'},tp5EventCount_:()=>2,
  tp5Sheet_:(name,headers)=>{assert.equal(name,'ledger');assert.equal(headers.length,4);return {getRange:(r,c,n,w)=>{assert.deepEqual([r,c,n,w],[2,1,2,4]);return {getValues:()=>rows};}};},
  tp5AllEvents_:()=>{allReads++;throw Error('Recursive reader');},
  tp5ApplyAttendanceCorrections_:()=>{overlays++;throw Error('Overlay called by raw reader');}};
 vm.createContext(ctx);vm.runInContext(source('backend-patch/AttendanceCorrection.gs'),ctx);
 const result=ctx.tp5RawAttendanceEvents_();assert.equal(result.length,1);assert.equal(result[0].id,'a');
 assert.equal(overlays,0);assert.equal(allReads,0);
 ctx.tp5EventCount_=()=>0;assert.equal(ctx.tp5RawAttendanceEvents_().length,0);
});

function metadataBackend(){
 const members=[{id:'metadata-1',memberNumber:'000123',name:'Synthetic Member',coop:'Asiapro',platform:'IMG',siteId:'site-1',siteIds:['site-1'],active:true,rev:2,template:{data:'unchanged-placeholder'}}];
 const sites=[{id:'site-1',name:'Synthetic site',coop:'Asiapro',platform:'IMG'}],audits=[],events=[];
 const ctx={TIPONOrgCore:Org,Date,Map,Set,Number,
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});},
  tp5Find_:(type,id)=>(type==='members'?members:sites).find(r=>r.id===id),tp5Read_:type=>type==='members'?members:sites,
  tp5Admin_:u=>{if(u.role!=='admin')throw Error('Administrator required');},tp5ResolvePlatform_:x=>x,
  tp5AllEvents_:()=>events,tp5ApplyAttendanceCorrections_:x=>x,
  tp5Put_:(type,next)=>{assert.equal(type,'members');members[members.findIndex(m=>m.id===next.id)]=next;},tp5PaygroupIds_:(ids)=>Array.isArray(ids)?ids:[],tp5SamePaygroupIds_:(a,b)=>JSON.stringify(a||[])===JSON.stringify(b||[]),
  tp5RefreshMemberDirectory_(){},tp5Bump_:()=>7,tp5Now_:()=>new Date().toISOString(),tp5Safe_:x=>x,tp5Reply_:x=>x,tp5Audit_:(...args)=>audits.push(args)};
 vm.createContext(ctx);vm.runInContext(source('backend-patch/MemberMetadata.gs'),ctx);return {ctx,members,audits,events};
}
test('Metadata-only backend saves member details and schedules with revision checks',()=>{
 const {ctx,members,audits}=metadataBackend(),before=members[0].template;
 const schedule={enabled:true,days:[1,2,3,4,5],start:'08:00',end:'17:00',grace:0};
 const response=ctx.tp5UserMemberTransferUpdateV2_(actor,{memberId:'metadata-1',baseRev:2,changes:{memberNumber:'000123',name:'Synthetic Updated Member',coop:'Asiapro',platform:'IMG',siteIds:['site-1'],workSchedule:schedule}});
 assert.equal(response.member.name,'Synthetic Updated Member');assert.equal(members[0].rev,3);assert.equal(members[0].memberNumber,'000123');assert.equal(members[0].template,before);
 assert.equal(typeof ctx.tp5UserMemberFaceUpdateV2_,'undefined');
 assert.throws(()=>ctx.tp5MemberWorkScheduleUpdateV2_(actor,{memberId:'metadata-1',baseRev:2,workSchedule:schedule}),e=>e.code==='CONFLICT');
 assert.equal(audits.length,1);
});
test('Metadata-only backend rejects wrong scopes but allows deletion with open and completed attendance',()=>{
 const {ctx,members,events,audits}=metadataBackend();
 assert.throws(()=>ctx.tp5UserMemberDelete_({...actor,platform:'OCG'},{memberId:'metadata-1',baseRev:2}),e=>e.code==='FORBIDDEN');
 events.push(
  {...event('metadata-open-in','IN','2026-11-05T00:00:00Z'),memberId:'metadata-1',sessionId:'metadata-open-session'},
  {...event('metadata-closed-in','IN','2026-11-05T01:00:00Z'),memberId:'metadata-1',sessionId:'metadata-closed-session'},
  {...event('metadata-closed-out','OUT','2026-11-05T09:00:00Z'),memberId:'metadata-1',sessionId:'metadata-closed-session'}
 );
 const response=ctx.tp5UserMemberDelete_(actor,{memberId:'metadata-1',baseRev:2});
 assert.equal(response.member.deleted,true);assert.equal(members[0].active,false);
 assert.equal(events.length,3,'Member deletion must preserve raw attendance history.');
 assert.equal(events[0].type,'IN','An open Time In remains in the attendance ledger for audit/history.');
 assert.equal(audits.length,1);
});
test('Slow configuration fetch falls back to the cached shell after a bounded timeout',async()=>{
 const handlers={},cached=new Response('window.TIPON_CONFIG={cached:true}'),delays=[];
 const ctx={URL,Response,Request,AbortController,Uint8Array,Promise,
  self:{location:{origin:'https://test.invalid',href:'https://test.invalid/'},addEventListener:(name,fn)=>handlers[name]=fn},
  caches:{open:async()=>({match:async()=>cached,put:async()=>{}})},
  fetch:(request,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('Network timeout')))),
  setTimeout:(fn,ms)=>{delays.push(ms);queueMicrotask(fn);return 1;},clearTimeout(){}};
 vm.createContext(ctx);vm.runInContext(source('sw.js'),ctx);
 let response;handlers.fetch({request:new Request('https://test.invalid/config.js'),respondWith:p=>response=p});
 assert.equal(await (await response).text(),'window.TIPON_CONFIG={cached:true}');assert.deepEqual(delays,[2500]);
});
test('Unavailable optional capabilities do not add a failing request to every successful sync cycle',async()=>{
 const src=source('sync.js'),start=src.indexOf('  async function runCycle(){'),end=src.indexOf('  // A concurrent timer/manual caller',start);
 let capabilityCalls=0;const ctx={stopped:false,busy:false,document:{hidden:false},navigator:{onLine:true},state:{user:actor,orgId:'org-1',page:'members'},
  Date,console:{warn(){}},attempt:0,recoveredCompatibleOperations:false,nextCapabilityCheckAt:0,siteFastRetry:0,
  TIPONAuth:{ensureOnline:async()=>{}},TIPONAPI:{raw:async()=>{capabilityCalls++;throw Object.assign(Error('Unknown action'),{code:'ACTION'});}},
  recoverUnsupportedMetadataEdits:async()=>{},recoverAccurateGpsReviews:async()=>{},loadCollections:async()=>{},reconcileLegacyAdminDeletes:async()=>{},flush:async()=>{},pull:async()=>{},reconcileConfirmedCorrections:async()=>{},
  TIPONCore:{phStamp:x=>x},OrgDB:{rawSave:async()=>{}},syncStampId:()=> 'stamp',getAll:async()=>[],
  localQueue:()=>({total:0,queued:0,needsReview:0,retrying:0}),render(){},schedule(){},renderMembers(){},TIPONPlatforms:{render(){}}};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);
 assert.equal((await ctx.runCycle()).readOk,true);assert.equal((await ctx.runCycle()).readOk,true);assert.equal(capabilityCalls,1);
 ctx.nextCapabilityCheckAt=0;await ctx.runCycle();assert.equal(capabilityCalls,2);
});

test('New metadata capabilities retry only same-account unsupported metadata edits',async()=>{
 const src=source('sync.js'),start=src.indexOf('  async function recoverUnsupportedMetadataEdits('),end=src.indexOf('  async function runCycle(){',start);
 const base={orgId:'org-1',ownerId:actor.id,type:'memberEdits',everSent:true,errorCode:'NEEDS_REVIEW',error:'tp5UserMemberTransferUpdateV2_ is not defined'};
 const ops=[{...base,id:'retry',value:{}},{...base,id:'other-account',ownerId:'someone-else'},
  {...base,id:'denied',error:'Outside your approved scope'},{...base,id:'schedule',value:{mode:'weeklySchedule'}}];
 const saved=[],ctx={state:{orgId:'org-1',user:actor},getAll:async()=>ops,OrgDB:{rawSave:async(type,op)=>saved.push(op.id)}};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);
 await ctx.recoverUnsupportedMetadataEdits({memberTransferUpdate:true,memberWorkScheduleUpdate:false});
 assert.deepEqual(saved,['retry']);assert.equal(ops[0].everSent,false);assert.equal(ops[0].errorCode,undefined);
 assert.equal(ops[1].errorCode,'NEEDS_REVIEW');assert.equal(ops[2].errorCode,'NEEDS_REVIEW');
});

test('Work Location deletion surfaces the server rejection and preserves the record',async()=>{
 const site={id:'site-1',orgId:'org-1',name:'Synthetic site',coop:'Asiapro',platform:'IMG',deleted:true,_pendingOp:'delete-op'},
  op={id:'delete-op',type:'siteDeletes',orgId:'org-1',ownerId:actor.id,baseRev:1,value:{siteId:'site-1',site:{...site},original:{...site,deleted:false}}};
 const tables={sites:[site],outbox:[op],punches:[]};let calls=0;
 const ctx={console,Date,Map,Set,setTimeout,clearTimeout,navigator:{onLine:true},state:{user:actor,orgId:'org-1',deviceId:'device',punches:[]},$:()=>null,setText(){},TIPONOrgCore:Org,TIPONAuth:{ensureOnline:async()=> 'token'},
  TIPONGitHubBridge:{request:async()=>{calls++;return {ok:true,protocol:Org.PROTOCOL,ackOps:[],operationErrors:[{id:op.id,code:'FORBIDDEN',error:'Location still has assigned members'}]};}},
  getAll:async type=>tables[type]||[],getOne:async(type,id)=>(tables[type]||[]).find(v=>v.id===id),
  OrgDB:{rawSave:async(type,value)=>{const rows=tables[type],i=rows.findIndex(v=>v.id===value.id);if(i<0)rows.push(value);else rows[i]=value;},rawDelete:async()=>{throw Error('Rejected deletion must remain queued');}}};
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext(source('sync.js').replace('return {init,start,stop,kick','return {__flush:flush,init,start,stop,kick'),ctx);
 await ctx.TIPONSync.__flush();assert.equal(calls,1);assert.equal(tables.sites[0].deleted,false);assert.equal(op.error,'Location still has assigned members');assert.equal(op.errorCode,'NEEDS_REVIEW');
 op.errorCode='SERVER';op.nextRetryAt=Date.now()+60000;await ctx.TIPONSync.__flush();assert.equal(calls,1,'failed writes honor the retry deadline');
});

function scheduleAnalytics(){
 const ctx={Date,Map,Set,Number,Math,Intl,TIPONOrgCore:Org,TIPONCore:Core,document:{readyState:'loading',addEventListener(){},getElementById:()=>null}};
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext(source('absenteeism.js'),ctx);return ctx.TIPONAbsenteeism;
}
const scheduledPerson=(id='scheduled')=>({id,name:'Synthetic scheduled member',coop:'Asiapro',platform:'IMG',active:true,createdAt:'2026-11-05T00:00:00Z',workSchedule:{enabled:true,days:[1,2,3,4,5],start:'08:00',end:'17:00',grace:5}});
test('AWOL counts three completed scheduled workdays across a weekend and skips unscheduled members',()=>{
 const api=scheduleAnalytics(),m=scheduledPerson(),unscheduled={...scheduledPerson('unscheduled'),workSchedule:null};
 const data=api.compute([m,unscheduled],[],[],[],'2026-11-10','Asiapro',Date.parse('2026-11-10T12:00:00Z'),'2026-11-05');
 const flags=api.reviewRecords(data,true);assert.equal(data.summary.awolCount,1);
 assert.ok(flags.some(r=>r.day==='2026-11-09'&&r.flag==='AWOL'));
 assert.ok(!flags.some(r=>r.day==='2026-11-07'||r.day==='2026-11-08'||r.member.id==='unscheduled'));
 const leave=[{memberId:m.id,date:'2026-11-09',status:'LEAVE'}];
 const excused=api.compute([m],[],[],leave,'2026-11-10','Asiapro',Date.parse('2026-11-10T12:00:00Z'),'2026-11-05');
 assert.equal(excused.summary.awolCount,0,'approved leave breaks the absent-workday streak');
});
test('Late uses first Time In and grace; an ongoing shift is not No Time Out',()=>{
 const api=scheduleAnalytics(),m=scheduledPerson(),input={...event('late-in','IN','2026-11-05T00:06:01Z'),memberId:m.id};
 const active=api.compute([m],[],[input],[],'2026-11-05','Asiapro',Date.parse('2026-11-05T04:00:00Z'),'2026-11-05');
 assert.equal(active.summary.lateCount,1);assert.equal(active.summary.lateMinutes,2);assert.equal(active.summary.noTimeOut,0);
 const finished=api.compute([m],[],[input],[],'2026-11-05','Asiapro',Date.parse('2026-11-05T10:00:00Z'),'2026-11-05');
 assert.equal(finished.summary.noTimeOut,1);assert.ok(api.reviewRecords(finished,true).some(r=>r.flag==='No Time Out'));
 const csv=api.reviewCsv(api.reviewRecords(finished,true));assert.match(csv,/Late Minutes/);assert.match(csv,/Provisional - human review required/);
});
test('Overnight Time In after midnight belongs to the scheduled workday',()=>{
 const api=scheduleAnalytics(),m={...scheduledPerson(),createdAt:'2026-11-02T00:00:00Z',workSchedule:{enabled:true,days:[1],start:'22:00',end:'06:00',grace:0}};
 const events=[{...event('night-in','IN','2026-11-02T16:00:00Z'),memberId:m.id},{...event('night-out','OUT','2026-11-02T21:59:00Z'),memberId:m.id}];
 const data=api.compute([m],[],events,[],'2026-11-03','Asiapro',Date.parse('2026-11-03T00:00:00Z'),'2026-11-02');
 assert.equal(data.rows[0].present,1);assert.equal(data.rows[0].complete,1);assert.equal(data.rows[0].lateCount,1);assert.equal(data.rows[1].lateCount,0);
 assert.equal(data.summary.noTimeOut,0);assert.equal(data.summary.awolCount,0);
});
test('Reset Filters clears stale form values before propagating shared filters',()=>{
 const app=source('app.js'),start=app.indexOf('function resetSharedAttendanceFilters('),end=app.indexOf('function validateAttendanceDateRange(',start);
 const fields=new Map(['dashboardFrom','dashboardTo','dashboardCoop','terminalLogFrom','terminalLogTo','terminalLogCoop','terminalLogPlatform','terminalLogSite','recordFrom','recordTo','recordSite'].map(id=>[id,{value:'stale'}]));
 const filters={from:'2026-11-01',to:'2026-11-05',coop:'Asiapro',platform:'IMG',site:'site-1'};
 const c={sharedAttendanceFilters:filters,$:id=>fields.get(id),applySharedAttendanceFilters:()=>{assert.ok([...fields.values()].every(f=>f.value===''));}};
 vm.createContext(c);vm.runInContext(app.slice(start,end),c);c.resetSharedAttendanceFilters();assert.ok(Object.values(filters).every(x=>x===''));
});
test('Member assignment edits work during an open shift without changing attendance history',()=>{
 const {ctx,members,events}=metadataBackend();events.push({...event('open-meta','IN','2026-11-05T00:00:00Z'),memberId:'metadata-1'});
 const changes={memberNumber:'000123',name:'Corrected synthetic name',coop:'Asiapro',platform:'IMG',siteIds:['site-1']};
 const response=ctx.tp5AdminMemberUpdateV2_({role:'admin'},{memberId:'metadata-1',baseRev:2,changes});
 assert.equal(response.member.name,changes.name);assert.equal(members[0].rev,3);
 const second=metadataBackend();second.events.push({...event('open-other','IN','2026-11-05T00:00:00Z'),memberId:'metadata-1'});
 second.ctx.tp5LocationIds_=()=>['different-site'];
 const before=JSON.stringify(second.events);
 const updated=second.ctx.tp5AdminMemberUpdateV2_({role:'admin'},{memberId:'metadata-1',baseRev:2,changes:{...changes,siteIds:['different-site']}});
 assert.equal(updated.member.siteId,'different-site');assert.equal(JSON.stringify(second.events),before);
 const user=metadataBackend();user.events.push({...event('open-user','IN','2026-11-05T00:00:00Z'),memberId:'metadata-1'});
 user.ctx.tp5TransferLocationIds_=()=>['different-site'];
 assert.equal(user.ctx.tp5UserMemberTransferUpdateV2_(actor,{memberId:'metadata-1',baseRev:2,changes:{...changes,siteIds:['different-site']}}).member.siteId,'different-site');
});
function duplicateSitesBackend(open=false){
 const sites=[{id:'primary',name:'Synthetic Coworking',coop:'Asiapro',platform:'IMG',lat:14.5754940,lng:121.0629207,radius:150,createdAt:'2026-01-01',rev:1},
  {id:'duplicate',name:' Synthetic Coworking ',coop:'Asiapro',platform:'IMG',lat:14.5753484,lng:121.0631265,radius:150,createdAt:'2026-02-01',rev:1}];
 const members=[{id:'person',name:'Synthetic member',siteId:'duplicate',siteIds:['duplicate'],rev:1}],events=open?[{...event('open','IN','2026-11-05T00:00:00Z'),memberId:'person',siteId:'duplicate'}]:[],tokens=[],audit=[];
 const tables={sites,members,users:[],tokens},ctx={TIPONOrgCore:Org,Set,Map,Date,Number,
  tp5Admin_:a=>{if(a.role!=='admin')throw Error('Admin required');},tp5Read_:type=>tables[type],tp5AllEvents_:()=>events,tp5ApplyAttendanceCorrections_:x=>x,
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});},tp5Now_:()=>new Date().toISOString(),tp5Put_:(type,next)=>Object.assign(tables[type].find(v=>v.id===next.id),next),tp5Audit_:(...args)=>audit.push(args),tp5Bump_(){},tp5RefreshMemberDirectory_(){},SpreadsheetApp:{flush(){}}};
 vm.createContext(ctx);vm.runInContext(source('backend-patch/SiteDuplicates.gs'),ctx);return {ctx,sites,members,events,tokens,audit};
}
test('Duplicate location merge preserves member assignments and historical events, and is idempotent',()=>{
 const f=duplicateSitesBackend();
 // Prefer the older primary by making both records equally referenced.
 f.members.push({id:'person2',siteId:'primary',siteIds:['primary'],rev:1});
 const before=JSON.stringify(f.events),result=f.ctx.tp5MergeDuplicateWorkLocations_({role:'admin'},false);
 assert.equal(result.merged,1);assert.equal(result.reassigned,1);assert.equal(f.members[0].siteId,'primary');
 assert.equal(f.sites[1].deleted,true);assert.equal(f.sites[1].mergedIntoSiteId,'primary');assert.equal(JSON.stringify(f.events),before);
 assert.equal(f.ctx.tp5MergeDuplicateWorkLocations_({role:'admin'},false).merged,0);
 const resolved=f.ctx.tp5AttendanceSite_(f.sites,'duplicate');assert.equal(resolved.id,'duplicate');assert.equal(resolved._canonicalSiteId,'primary');
 assert.throws(()=>f.ctx.tp5AssertUniqueWorkLocation_({...f.sites[0],id:'new'}),e=>e.code==='DUPLICATE');
});
test('Duplicate cleanup preserves open sessions and never groups other scopes or distant places',()=>{
 const f=duplicateSitesBackend(true);f.members.push({id:'other',siteId:'primary',siteIds:['primary'],rev:1});
 const before=JSON.stringify(f.events),result=f.ctx.tp5MergeDuplicateWorkLocations_({role:'admin'},false);assert.equal(result.merged,1);assert.equal(result.blocked.length,0);assert.equal(JSON.stringify(f.events),before);
 assert.equal(f.ctx.tp5SameWorkLocation_(f.sites[0],{...f.sites[1],deleted:false,platform:'OCG'}),false);
 assert.equal(f.ctx.tp5SameWorkLocation_(f.sites[0],{...f.sites[1],lat:15}),false);
 assert.equal(f.sites[1].deleted,true);assert.equal(f.ctx.tp5AttendanceSite_(f.sites,'duplicate').rev,1);
});

test('Review CSV escapes spreadsheet formulas and preserves full review rows',()=>{
 const api=scheduleAnalytics(),csv=api.reviewCsv([{member:{id:'000123',name:'=1+1',coop:'Asiapro'},day:'2026-11-05',plan:{},flag:'AWOL'}]);
 assert.match(csv,/"000123"/);assert.match(csv,/"'=1\+1"/);assert.equal(csv.split('\r\n').length,2);
});
test('Retired site aliases cannot cross scope or move the approved geofence far away',()=>{
 const f=duplicateSitesBackend();f.sites[1].deleted=true;f.sites[1].mergedIntoSiteId='primary';
 assert.ok(f.ctx.tp5AttendanceSite_(f.sites,'duplicate'));
 f.sites[1].platform='OCG';assert.equal(f.ctx.tp5AttendanceSite_(f.sites,'duplicate'),null);
 f.sites[1].platform='IMG';f.sites[1].lat=15;assert.equal(f.ctx.tp5AttendanceSite_(f.sites,'duplicate'),null);
});
test('Duplicate cleanup preview does not mutate assignments or location rows',()=>{
 const f=duplicateSitesBackend(),before=JSON.stringify([f.sites,f.members,f.events]);
 const preview=f.ctx.tp5MergeDuplicateWorkLocations_({role:'admin'},true);
 assert.equal(preview.groups,1);assert.equal(preview.merged,0);assert.equal(JSON.stringify([f.sites,f.members,f.events]),before);
});

function loginPerformanceContext({online=true,salt='cached-salt',expired=false}={}){
 const src=source('auth.js'),start=src.indexOf('  async function login(event){'),end=src.indexOf('  function kioskRegistrationErrorMessage(',start);
 const fields={loginUsername:{value:'synthetic-user'},loginPassword:{value:'synthetic-password'},loginSubmit:{disabled:false}},calls=[],proofs=[],signed=[],messages=[];
 let resolveChallenge;const challenge=new Promise(resolve=>resolveChallenge=resolve);
 const ctx={signing:false,navigator:{onLine:online},Date,$:id=>fields[id],status:(text,bad)=>messages.push({text,bad}),vaultId:u=>u,
  getOne:async()=>({id:'vault',salt:'cached-salt',vault:{}}),
  proof:async(password,s)=>{proofs.push(s);return 'proof:'+s;},vaultKey:async x=>x,
  unseal:async()=>({account:{id:'account-1'},orgId:'org-1',offlineUntil:Date.now()+(expired?-1000:60000),verifiedAt:Date.now()}),
  TIPONAPI:{raw:async payload=>{calls.push(payload);if(payload.action==='challenge')return challenge;if(payload.action==='login')return {account:{id:'account-1'},orgId:'org-1'};throw Error('Unexpected request');}},
  signedIn:async value=>signed.push(value)};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);
 return {ctx,fields,calls,proofs,signed,messages,resolveChallenge:()=>resolveChallenge({salt})};
}
test('Cached password derivation overlaps the challenge and still requires online login verification',async()=>{
 const f=loginPerformanceContext(),pending=f.ctx.login({preventDefault(){}});
 await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(f.proofs,['cached-salt']);assert.equal(f.signed.length,0);
 f.resolveChallenge();await pending;
 assert.deepEqual(f.proofs,['cached-salt'],'matching salt derives once');assert.deepEqual(f.calls.map(x=>x.action),['challenge','login']);
 assert.equal(f.calls[1].proof,'proof:cached-salt');assert.equal(f.signed[0].onlineVerified,true);assert.equal(f.fields.loginSubmit.disabled,false);
});
test('Changed server salt is freshly derived instead of using cached password proof',async()=>{
 const f=loginPerformanceContext({salt:'new-server-salt'}),pending=f.ctx.login({preventDefault(){}});f.resolveChallenge();await pending;
 assert.deepEqual(f.proofs,['cached-salt','new-server-salt']);assert.equal(f.calls[1].proof,'proof:new-server-salt');
});
test('Offline login makes no server call and rejects an expired account lease',async()=>{
 const good=loginPerformanceContext({online:false});await good.ctx.login({preventDefault(){}});
 assert.equal(good.calls.length,0);assert.equal(good.signed.length,1);assert.equal(good.signed[0].onlineVerified,false);
 const expired=loginPerformanceContext({online:false,expired:true});await expired.ctx.login({preventDefault(){}});
 assert.equal(expired.signed.length,0);assert.ok(expired.messages.some(x=>/Offline access expired/.test(x.text)));
});
test('Admin metadata Edit opens from saved data without waiting for server synchronization',async()=>{
 const src=source('admin-member-editor.js'),start=src.indexOf(' async function openAdmin('),end=src.indexOf(' async function save(',start);
 const fields=new Map();let opened=false,kicks=0;
 const field=id=>{if(!fields.has(id))fields.set(id,{value:'',innerHTML:'',hidden:false,reset(){},showModal(){opened=true;}});return fields.get(id);};
 const c={current:null,state:{orgId:'org-1',user:{id:'admin-1'}},navigator:{onLine:true},$:field,TIPONOrgCore:Org,window:{TIPONPaygroups:{fillMemberPicker(){}}},esc:x=>x,
  TIPONPlatforms:{fillScoped(){}},fillAdminWorkSchedule(){},choices(){},ids:m=>m.siteIds||[],setText(){},
  TIPONSync:{submitPendingNow:()=>new Promise(()=>{}),kick:()=>kicks++}};
 vm.createContext(c);vm.runInContext(src.slice(start,end),c);
 const pending=c.openAdmin({id:'member-1',name:'Synthetic',coop:'Asiapro',platform:'IMG',rev:2,siteIds:['site-1']});
 assert.equal(opened,true,'modal is displayed before any network wait');assert.equal(c.current.rev,2);assert.equal(kicks,1);await pending;
});
test('Admin metadata form cannot overwrite a revision received after the form opened',async()=>{
 const src=source('admin-member-editor.js'),start=src.indexOf(' async function save(event){'),end=src.indexOf(" document.addEventListener('DOMContentLoaded'",start),messages=[];
 const c={current:{id:'member-1',rev:2,orgId:'org-1',accountId:'admin-1'},state:{orgId:'org-1',user:{id:'admin-1'},members:[{id:'member-1',rev:3}]},isAdmin:()=>true,setText:(id,text)=>messages.push(text)};
 vm.createContext(c);vm.runInContext(src.slice(start,end),c);await c.save({preventDefault(){}});
 assert.ok(messages.some(x=>/changed while the form was open/.test(x)));
});

test('User Edit opens saved member metadata without a network or database round trip',async()=>{
 const app=source('app.js'),start=app.indexOf('async function handleMemberTableClick(event){'),end=app.indexOf(' if(!del)return;',start);
 let opened=false,kicks=0;const member={id:'member-1',name:'Synthetic user record'};
 const c={state:{members:[member]},navigator:{onLine:false},openMemberForm:m=>{assert.equal(m,member);opened=true;},TIPONSync:{kick:()=>kicks++},getOne:()=>{throw Error('Opening Edit must use the saved in-memory record');},showToast(){}};
 vm.createContext(c);vm.runInContext(app.slice(start,end)+'\n}',c);
 const pending=c.handleMemberTableClick({target:{closest:selector=>selector==='[data-member-edit]'?{dataset:{memberEdit:member.id}}:null}});
 assert.equal(opened,true);assert.equal(kicks,0);await pending;
});
test('Online authentication rejection cannot fall back to cached offline access',async()=>{
 const f=loginPerformanceContext();f.ctx.TIPONAPI.raw=async payload=>{if(payload.action==='challenge')return {salt:'cached-salt'};throw Object.assign(Error('Account disabled'),{code:'AUTH'});};
 await f.ctx.login({preventDefault(){}});assert.equal(f.signed.length,0);assert.ok(f.messages.some(x=>/Account disabled/.test(x.text)));
});

function csvScheduleImportContext(){
 const src=source('organization.js'),start=src.indexOf('const TIPON_MEMBER_CSV_HEADERS='),end=src.indexOf('async function importMemberCSV(',start),ctx={TIPONOrgCore:Org};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end)+'\nthis.headers=TIPON_MEMBER_CSV_HEADERS;',ctx);return ctx;
}
test('Member CSV includes Paygroup and Work Days/Start/End and maps Paygroup names to IDs',()=>{
 const c=csvScheduleImportContext();
 const paygroups=[
  {id:'pg-day',name:'Daily',coop:'Asiapro',platform:'IMG'},
  {id:'pg-night',name:'Night Shift',coop:'Asiapro',platform:'IMG'}
 ];
 const rows=[Array.from(c.headers),['000123','Synthetic Member','Asiapro','IMG','Daily;Night Shift','Mon;Tue;Wed;Thu;Fri','8:00','6:30 PM']];
 const member=c.prepareMemberImport(rows,[],paygroups)[0];
 assert.equal(member.id,'000123');assert.deepEqual(Array.from(member.paygroupIds),['pg-day','pg-night']);
 assert.deepEqual(Array.from(member.workSchedule.days),[1,2,3,4,5]);assert.equal(member.workSchedule.start,'08:00');assert.equal(member.workSchedule.end,'18:30');
 const night=c.memberImportWorkSchedule('1,3,5','22:00','06:00',2);assert.equal(night.end,'06:00');
 assert.deepEqual(Array.from(c.memberImportWorkSchedule('Sunday;Saturday','12:00 AM','12:00 PM',2).days),[0,6]);
});
test('Member CSV validates Paygroup scope, duplicate names and weekly schedules before sending any row',()=>{
 const c=csvScheduleImportContext(),paygroups=[{id:'pg-day',name:'Daily',coop:'Asiapro',platform:'IMG'}];
 for(const args of [['Mon;Mon','08:00','17:00'],['Holiday','08:00','17:00'],['','08:00','17:00'],['Mon','24:00','17:00'],['Mon','08:00','08:00']])assert.throws(()=>c.memberImportWorkSchedule(...args,2),/Row 2/);
 const row=(paygroup='Daily')=>[['Member ID','Full name','Cooperative','Business platform','Paygroup','Work Days','Work Start','Work End'],['123','Synthetic','Asiapro','IMG',paygroup,'Mon','08:00','17:00']];
 assert.throws(()=>c.prepareMemberImport(row('Missing'),[],paygroups),/not uniquely registered/);
 assert.throws(()=>c.prepareMemberImport(row('Daily'),[],[{id:'pg-other',name:'Daily',coop:'Worklife',platform:'IMG'}]),/not uniquely registered/);
 assert.throws(()=>c.prepareMemberImport([['Member ID','Full name','Cooperative','Business platform'],['123','Synthetic','Asiapro','IMG']],[]),/eight-column/);
});
test('Backend member import saves weekly schedule fields and rejects changed schedules on retry',()=>{
 const f=metadataBackend(),ctx=f.ctx;let writes=0;
 ctx.tp5Read_=type=>type==='members'?f.members:(type==='sites'?[{id:'site-1',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-day']}]:[]);
 ctx.tp5Put_=(type,value)=>{assert.equal(type,'members');f.members.push(value);writes++;};
 vm.runInContext(source('backend-patch/MemberCSVImport.gs'),ctx);
 ctx.tp5PaygroupIds_=(ids,scope)=>{assert.equal(scope.coop,'Asiapro');assert.equal(scope.platform,'IMG');return ids;};
 ctx.tp5SamePaygroupIds_=(a,b)=>JSON.stringify((a||[]).slice().sort())===JSON.stringify((b||[]).slice().sort());
 const input={id:'000999',name:'Synthetic import',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-day'],workSchedule:{enabled:true,days:[1,2,3,4,5],start:'08:00',end:'18:30',grace:0}};
 const result=ctx.tp5ImportMembersWithSchedule_({role:'admin',id:'admin'},[input]);assert.equal(result.added,1);assert.equal(result.memberImportPaygroup,true);assert.equal(writes,1);
 const saved=f.members.find(m=>m.id==='000999');assert.deepEqual(saved.paygroupIds,['pg-day']);assert.equal(saved.workDays,'1,2,3,4,5');assert.equal(saved.workStart,'08:00');assert.equal(saved.workEnd,'18:30');
 assert.equal(ctx.tp5ImportMembersWithSchedule_({role:'admin',id:'admin'},[input]).skipped,1);assert.equal(writes,1);
 assert.throws(()=>ctx.tp5ImportMembersWithSchedule_({role:'admin',id:'admin'},[{...input,workSchedule:{...input.workSchedule,end:'17:00'}}]),e=>e.code==='CONFLICT');
 assert.throws(()=>ctx.tp5ImportMembersWithSchedule_({role:'admin',id:'admin'},[{...input,id:'new',workSchedule:null}]),/Weekly Work Schedule is required/);assert.equal(writes,1);
});

test('Admin Add shows required Address below scope and enables the map-search button',()=>{
 const src=source('app.js'),start=src.indexOf('function openSiteForm(site){'),end=src.indexOf('function updateSiteMap(){',start),fields=new Map();
 const field=id=>{if(!fields.has(id))fields.set(id,{value:'',hidden:true,required:false,attributes:{},setAttribute(k,v){this.attributes[k]=v;},reset(){},showModal(){this.open=true;}});return fields.get(id);};
 const ctx={state:{},$:field,isAdmin:()=>true,window:{TIPONSiteScopes:{reset(){}},TIPONPaygroups:{fillSitePicker(){}}},setText:(id,value)=>field(id).textContent=value,updateSiteMap(){}};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);ctx.openSiteForm(null);
 assert.equal(field('siteAddressSection').hidden,false);assert.equal(field('siteAddress').required,true);
 assert.equal(field('siteAddress').attributes['aria-required'],'true');assert.equal(field('adminSitePlaceFind').textContent,'Find Location on Map');
 const html=source('index.html');assert.ok(html.indexOf('id="siteAddressSection"')>html.indexOf('id="siteCoop"'));assert.ok(html.indexOf('id="siteAddressSection"')<html.indexOf('id="siteLat"'));
 ctx.isAdmin=()=>false;ctx.openSiteForm(null);assert.equal(field('siteAddressSection').hidden,true);assert.equal(field('siteAddress').required,false);
});
test('Remote address search fills latitude/longitude without using the device GPS',async()=>{
 const src=source('admin-sites.js'),fields=new Map(),searches=[];
 const field=id=>{if(!fields.has(id))fields.set(id,{value:'',disabled:false});return fields.get(id);};field('siteAddress').value='Synthetic Davao address';
 const ctx={map:null,field,available:()=>true,canEdit:()=>false,canSearchPlaces:()=>true,navigator:{onLine:true},window:{},Number,
  suggestTimer:null,placeController:null,suggestSeq:0,clearTimeout(){},setText(){},setPin(){},updateSiteMap(){},closeSuggestions(){},openMap:async()=>{},showToast(){},
  queryPlaces:async q=>{searches.push(q);return [{lat:7.0731,lon:125.6128,display_name:'Synthetic address, Davao City'}];}};
 vm.createContext(ctx);
 const coordsStart=src.indexOf('  function setCoordinates('),coordsEnd=src.indexOf('  function syncFromInputs(',coordsStart);
 const pickStart=src.indexOf('  function pickPlace('),pickEnd=src.indexOf('  function showSuggestions(',pickStart);
 const findStart=src.indexOf('  async function findPlace(){'),findEnd=src.indexOf('  function restoreMapCanvas(',findStart);
 vm.runInContext(src.slice(coordsStart,coordsEnd)+src.slice(pickStart,pickEnd)+src.slice(findStart,findEnd),ctx);
 await ctx.findPlace();assert.deepEqual(searches,['Synthetic Davao address']);assert.equal(field('siteLat').value,'7.0731000');assert.equal(field('siteLng').value,'125.6128000');assert.equal(field('siteAddress').value,'Synthetic address, Davao City');assert.equal(field('adminSitePlaceFind').disabled,false);
});

test('Admin Attendance Logs MPC filter includes every cooperative even without member or attendance records',()=>{
 const src=source('app.js'),start=src.indexOf('function renderTerminalLogs(){'),end=src.indexOf(' const selector=',start),options=[];
 const fields={terminalLogRows:{},terminalLogCoop:{value:'Asiapro'},terminalLogPlatform:{value:'IMG'}};
 const ctx={state:{sites:[],members:[],punches:[]},sharedAttendanceFilters:{},$:id=>fields[id],isAdmin:()=>true,TIPONOrgCore:Org,fillLogFilter:(id,values)=>options.push({id,values})};
 vm.createContext(ctx);vm.runInContext(src.slice(start,end)+'\n}',ctx);ctx.renderTerminalLogs();
 const cooperatives=options.find(x=>x.id==='terminalLogCoop').values;assert.equal(cooperatives.length,Org.COOPS.length);
 for(const coop of Org.COOPS)assert.ok(cooperatives.includes(coop));
 options.length=0;ctx.isAdmin=()=>false;ctx.renderTerminalLogs();assert.equal(options.length,0,'User filter options are not expanded');assert.equal(fields.terminalLogCoop.value,'');
});

test('Paygroup List is a separate Admin/User sidebar page and Operation Code Add is inline',()=>{
 const html=source('index.html'),app=source('app.js'),org=source('org-core.js'),workspace=source('organization.js'),css=source('paygroups.css');
 const nav=html.slice(html.indexOf('<nav aria-label="Main navigation"'),html.indexOf('</nav>',html.indexOf('<nav aria-label="Main navigation"')));
 assert.ok(nav.indexOf('data-page="adminSites"')<nav.indexOf('data-page="paygroups"'),'Paygroup List follows Work Locations List in the sidebar');
 assert.match(html,/id="page-paygroups"/);
 assert.match(html,/id="adminPaygroupPanel"/);
 assert.match(html,/id="userPaygroupPanel"/);
 const sites=html.slice(html.indexOf('id="page-sites"'),html.indexOf('id="page-records"'));
 const adminSites=html.slice(html.indexOf('id="page-adminSites"'),html.indexOf('id="page-paygroups"'));
 assert.doesNotMatch(sites,/paygroup-directory-panel|id="userPaygroupRows"/);
 assert.doesNotMatch(adminSites,/paygroup-directory-panel|id="adminPaygroupRows"/);
  assert.ok(org.includes("admin:['dashboard','members','records','accounts','settings','terminalLogs','adminSites','paygroups']"));
  assert.ok(org.includes("registrar:['scanner','members','sites','settings','terminalLogs','paygroups']"));
 assert.match(app,/paygroups:'Paygroup List'/);
 assert.match(workspace,/if\(page==='paygroups'\)window\.TIPONPaygroups\?\.renderDirectory\(\)/);
 const row=html.slice(html.indexOf('class="paygroup-code-entry"'),html.indexOf('id="paygroupOperationCodes"'));
  assert.ok(row.indexOf('id="paygroupOperationCodeInput"')<row.indexOf('id="paygroupAddOperationCode"'));
  assert.ok(css.includes(".paygroup-code-entry{display:grid;grid-template-columns:minmax(0,1fr) auto"));
  assert.ok(!css.includes('.paygroup-code-entry{align-items:stretch;flex-direction:column}'));
});

test('Attendance Excel export includes Time In Paygroup and Operation Code columns',()=>{
 const punches=[
  {...event('in','IN','2026-11-06T06:11:54.000Z'),paygroupId:'pg-day',paygroup:'Daily',operationCode:'OP-001'},
  {...event('out','OUT','2026-11-06T08:34:57.000Z'),paygroupId:'pg-day',paygroup:'Daily',operationCode:'OP-001'}
 ];
 const rows=Core.rows(punches,'device-1');
 assert.equal(rows.length,1);assert.equal(rows[0].paygroup,'Daily');assert.equal(rows[0].operationCode,'OP-001');
 const table=Export.table(rows);
 assert.deepEqual(table[0],['MemberId','Date','Time In','Time Out','Date Time Out','Paygroup','Operation Code']);
 assert.deepEqual(table[1],['TEST-1','11/06/2026','14:11:54','16:34:57','11/06/2026','Daily','OP-001']);
 const xml=new TextDecoder().decode(Export.xlsx(rows));
 assert.match(xml,/<dimension ref="A1:G2"\/>/);
 assert.match(xml,/r="F2"/);assert.match(xml,/r="G2"/);
 assert.match(xml,/Daily/);assert.match(xml,/OP-001/);
});
test('Paygroup List shows Operation Code View buttons and keeps the Member List Paygroup column',()=>{
 const html=source('index.html'),paygroups=source('paygroups.js'),app=source('app.js');
 assert.match(html,/id="paygroupCodesViewDialog"/);
 assert.match(html,/id="paygroupCodesViewList"/);
 assert.match(paygroups,/data-paygroup-view-codes/);
 assert.match(paygroups,/operationCodes\.length\s*\?[^:]*data-paygroup-view-codes/);
 assert.match(paygroups,/openOperationCodeView\(view\.dataset\.paygroupViewCodes\)/);
 assert.ok(app.includes("window.TIPONPaygroups?.openAssignedPaygroupsView('Paygroups — '+m.name,m.paygroupIds)"));
 const page=html.slice(html.indexOf('id="page-paygroups"'),html.indexOf('id="page-accounts"'));
 assert.doesNotMatch(page,/<h2>Paygroup List<\/h2>/);
});

test('Member CSV Paygroup staging validates same-scope Work Location assignment before location enrollment',()=>{
 const ctx={TIPONOrgCore:{clean:v=>String(v||'').trim(),platformKey:v=>String(v||'').trim().toLowerCase().replace(/\s+/g,' ')},
  tp5Must_:(ok,message)=>{if(!ok)throw Error(message);},
  tp5Read_:type=>type==='sites'?[
   {id:'site-1',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-day']},
   {id:'site-2',coop:'Worklife',platform:'OCG',paygroupIds:['pg-other']}
  ]:[]};
 vm.createContext(ctx);vm.runInContext(source('backend-patch/Paygroups.gs'),ctx);
 ctx.tp5PGRead_=()=>[
  {id:'pg-day',name:'Daily',coop:'Asiapro',platform:'IMG'},
  {id:'pg-other',name:'Other',coop:'Worklife',platform:'OCG'}
 ];
 assert.deepEqual(Array.from(ctx.tp5PaygroupIds_(['pg-day'],{coop:'Asiapro',platform:'IMG',siteIds:[],allowUnassigned:true})),['pg-day']);
 assert.throws(()=>ctx.tp5PaygroupIds_(['pg-day'],{coop:'Asiapro',platform:'IMG',siteIds:[],allowUnassigned:false}),/matching Work Location/);
 assert.throws(()=>ctx.tp5PaygroupIds_(['pg-other'],{coop:'Asiapro',platform:'IMG',siteIds:[],allowUnassigned:true}),/member Cooperative and Business Platform/);
});
test('Member CSV upload requires server confirmation of Paygroup-aware import before sending rows',()=>{
 const org=source('organization.js');
 assert.match(org,/health\.memberImportPaygroup!==true/);
 assert.match(org,/TIPONAPI\.raw\(\{action:'paygroups'\}\)/);
 assert.match(org,/paygroupIds,workSchedule/);
});

function paygroupTerminalContext(paygroups,sitePaygroupIds){
 const nodes={};
 const node=id=>nodes[id]||(nodes[id]={id,hidden:true,innerHTML:'',textContent:'',handlers:{},
  addEventListener(type,fn){this.handlers[type]=fn;},setAttribute(){},scrollIntoView(){},
  replaceChildren(){this.innerHTML='';}});
 const site={id:'site-1',name:'Test Work Location',coop:'Asiapro',platform:'IMG',paygroupIds:sitePaygroupIds};
 const ctx={state:{paygroups,sites:[site]},TIPONOrgCore:{platformKey:v=>String(v||'').trim().toLowerCase()},
  $:id=>nodes[id]||null,esc:v=>String(v??''),setText:(id,value)=>{node(id).textContent=String(value);},
  isAdmin:()=>false,showToast:()=>{},navigator:{onLine:true},console,
  document:{readyState:'loading',getElementById:id=>nodes[id]||null,addEventListener:()=>{},querySelectorAll:()=>[]}};
 ['terminalOperationPanel','terminalOperationChoices','terminalOperationTitle','terminalOperationHelp','terminalOperationCancel'].forEach(node);
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext(source('paygroups.js'),ctx);
 ctx.TIPONPaygroups.bind();
 return {ctx,nodes,node};
}
test('Face Terminal displays every assigned Operation Code as an inline button and waits for selection before Time In',async()=>{
 const groups=[
  {id:'pg-day',name:'Daily',coop:'Asiapro',platform:'IMG',operationCodes:['CUT','TRIM']},
  {id:'pg-night',name:'Night Shift',coop:'Asiapro',platform:'IMG',operationCodes:['PACK']}
 ];
 const {ctx,nodes}=paygroupTerminalContext(groups,['pg-day','pg-night']);
 const member={id:'M-1',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-day','pg-night']};
 const pending=ctx.TIPONPaygroups.chooseForTimeIn(member,ctx.state.sites[0]);
 assert.equal(nodes.terminalOperationPanel.hidden,false);
 assert.match(nodes.terminalOperationTitle.textContent,/Select Operation Code/);
 const buttons=[...nodes.terminalOperationChoices.innerHTML.matchAll(/data-operation-code="([^"]+)"/g)].map(x=>x[1]);
 assert.deepEqual(buttons,['CUT','TRIM','PACK']);
 assert.doesNotMatch(nodes.terminalOperationChoices.innerHTML,/Continue without Operation Code|Select Paygroup/);
 nodes.terminalOperationChoices.handlers.click({target:{closest:()=>({dataset:{paygroupId:'pg-night',operationCode:'PACK'}})}});
 const selected=await pending;
 assert.deepEqual(JSON.parse(JSON.stringify(selected)),{paygroupId:'pg-night',paygroup:'Night Shift',operationCode:'PACK'});
 assert.equal(nodes.terminalOperationPanel.hidden,true);
});
test('Face Terminal automatically proceeds when assigned Paygroups have no Operation Codes',async()=>{
 const groups=[
  {id:'pg-a',name:'Daily',coop:'Asiapro',platform:'IMG',operationCodes:[]},
  {id:'pg-b',name:'Night',coop:'Asiapro',platform:'IMG',operationCodes:[]}
 ];
 const {ctx,nodes}=paygroupTerminalContext(groups,['pg-a','pg-b']);
 const selected=await ctx.TIPONPaygroups.chooseForTimeIn({id:'M-1',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-b','pg-a']},ctx.state.sites[0]);
 assert.deepEqual(JSON.parse(JSON.stringify(selected)),{paygroupId:'pg-a',paygroup:'Daily',operationCode:''});
 assert.equal(nodes.terminalOperationPanel.hidden,true);
 assert.equal(nodes.terminalOperationChoices.innerHTML,'');
});
test('Server validates the selected Time In Operation Code and inherits it unchanged on Time Out',()=>{
 const groups=[
  {id:'pg-code',name:'Daily',coop:'Asiapro',platform:'IMG',operationCodes:['CUT','PACK']},
  {id:'pg-none',name:'No Code',coop:'Asiapro',platform:'IMG',operationCodes:[]}
 ];
 let events=[{id:'in-1',sessionId:'session-1',memberId:'M-1',type:'IN',timestamp:'2026-11-19T01:00:00.000Z',
  paygroupId:'pg-code',paygroup:'Daily',operationCode:'PACK'}];
 const ctx={TIPONOrgCore:{clean:(v,n)=>String(v||'').trim().slice(0,n),platformKey:v=>String(v||'').trim().toLowerCase()},
  tp5PGRead_:()=>groups,tp5AllEvents_:()=>events,
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});}};
 vm.createContext(ctx);vm.runInContext(source('backend-patch/Paygroups.gs'),ctx);
 ctx.tp5PGRead_=()=>groups;ctx.tp5AllEvents_=()=>events;
 const member={id:'M-1',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-code','pg-none']};
 const site={id:'site-1',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-code','pg-none']};
 const timeIn={type:'IN',memberId:'M-1',paygroupId:'pg-code',operationCode:'CUT'};
 ctx.tp5ApplyAttendancePaygroup_(timeIn,member,site);
 assert.equal(timeIn.paygroup,'Daily');assert.equal(timeIn.operationCode,'CUT');
 assert.throws(()=>ctx.tp5ApplyAttendancePaygroup_({type:'IN',memberId:'M-1',paygroupId:'pg-code',operationCode:'BAD'},member,site),/valid Operation Code/);
 const noCode={type:'IN',memberId:'M-1',paygroupId:'pg-none',operationCode:''};
 ctx.tp5ApplyAttendancePaygroup_(noCode,member,site);assert.equal(noCode.operationCode,'');
 const timeOut={type:'OUT',memberId:'M-1',sessionId:'session-1',paygroupId:'pg-none',paygroup:'No Code',operationCode:'SHOULD-NOT-BE-TRUSTED'};
 ctx.tp5ApplyAttendancePaygroup_(timeOut,member,site);
 assert.equal(timeOut.paygroupId,'pg-code');assert.equal(timeOut.paygroup,'Daily');assert.equal(timeOut.operationCode,'PACK');
});
test('Server resolves a cross-device Time Out only when exactly one open Time In exists',()=>{
 let events=[{id:'in-1',sessionId:'session-1',memberId:'M-1',type:'IN',timestamp:'2026-11-19T01:00:00.000Z',
  paygroupId:'pg-1',paygroup:'Daily',operationCode:'CUT'}];
 const ctx={TIPONOrgCore:{clean:v=>String(v||'').trim()},tp5PGRead_:()=>[],tp5AllEvents_:()=>events,
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});}};
 vm.createContext(ctx);vm.runInContext(source('backend-patch/Paygroups.gs'),ctx);
 const event={type:'OUT',memberId:'M-1',sessionId:''};
 ctx.tp5InheritTimeOutPaygroup_(event);
 assert.equal(event.sessionId,'session-1');assert.equal(event.operationCode,'CUT');
 events=[...events,{id:'in-2',sessionId:'session-2',memberId:'M-1',type:'IN',timestamp:'2026-11-19T02:00:00.000Z'}];
 assert.throws(()=>ctx.tp5InheritTimeOutPaygroup_({type:'OUT',memberId:'M-1',sessionId:''}),/could not be uniquely identified/);
});
test('Attendance sync uploads the Time In Paygroup and Operation Code even for older saved uploadPayload records',()=>{
 const sync=source('sync.js');
 assert.match(sync,/paygroupId:String\(p\.paygroupId\?\?base\.paygroupId\?\?''\)/);
 assert.match(sync,/paygroup:String\(p\.paygroup\?\?base\.paygroup\?\?''\)/);
 assert.match(sync,/operationCode:String\(p\.operationCode\?\?base\.operationCode\?\?''\)/);
});
test('Face Terminal timestamps Time In after Operation Code selection and Time Out reuses the saved Time In selection',()=>{
 const app=source('app.js'),start=app.indexOf('async function recordRecognizedFace('),end=app.indexOf('function commitPunch(',start);
 const flow=app.slice(start,end);
 assert.ok(flow.indexOf('await window.TIPONPaygroups.chooseForTimeIn(member,site)')<flow.indexOf('const stamp=new Date()'));
 assert.match(flow,/paygroupSelection=\{paygroupId:String\(tx\.last\.paygroupId\|\|''\),paygroup:String\(tx\.last\.paygroup\|\|''\),operationCode:String\(tx\.last\.operationCode\|\|''\),department:String\(tx\.last\.department\|\|''\)\}/);
 assert.match(flow,/if\(tx\.type==='OUT'&&tx\.last\)/);
});

// TIPON 5.5.112: the Face Terminal must wait for Operation Code selection before Time In.
test('Face Terminal fullscreen retains GPS Verification and the Operation Code panel',()=>{
 const css=source('organization.css'),html=source('index.html');
 assert.match(html,/id="gpsStatusBadge"/);assert.match(html,/id="terminalOperationPanel"/);
 assert.match(css,/\.terminal-fullscreen \.scanner-side>\.gps-panel\{\s*display:block!important/);
 assert.match(css,/\.terminal-fullscreen \.scanner-side>\.terminal-operation-panel:not\(\[hidden\]\)/);
 assert.doesNotMatch(css,/\.terminal-fullscreen \.gps-panel,\.terminal-fullscreen \.footnote-card\{display:none!important\}/);
});

test('Server preserves the selected Operation Code when Time In and Time Out arrive in one offline sync batch',()=>{
 const ctx={TIPONOrgCore:{clean:(v,n)=>String(v||'').trim().slice(0,n),platformKey:v=>String(v||'').trim().toLowerCase()},
  tp5PGRead_:()=>[{id:'pg-1',name:'Daily',coop:'Asiapro',platform:'IMG',operationCodes:['CUT']}],
  tp5AllEvents_:()=>[],
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});}};
 vm.createContext(ctx);vm.runInContext(source('backend-patch/Paygroups.gs'),ctx);
 ctx.tp5PGRead_=()=>[{id:'pg-1',name:'Daily',coop:'Asiapro',platform:'IMG',operationCodes:['CUT']}];
 const member={id:'M-1',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-1']};
 const site={id:'site-1',coop:'Asiapro',platform:'IMG',paygroupIds:['pg-1']};
 const timeIn={id:'in-1',sessionId:'session-1',memberId:'M-1',type:'IN',paygroupId:'pg-1',operationCode:'CUT'};
 ctx.tp5ApplyAttendancePaygroup_(timeIn,member,site,[]);
 const timeOut={id:'out-1',sessionId:'',memberId:'M-1',type:'OUT'};
 ctx.tp5ApplyAttendancePaygroup_(timeOut,member,site,[timeIn]);
 assert.equal(timeOut.sessionId,'session-1');assert.equal(timeOut.paygroupId,'pg-1');
 assert.equal(timeOut.paygroup,'Daily');assert.equal(timeOut.operationCode,'CUT');
});

test('Apps Script lets scoped Users soft-delete only unused Paygroups',()=>{
 const paygroups=[{id:'pg-user',coop:'Asiapro',platform:'IMG',name:'Daily',operationCodes:[],departments:[],rev:1,deleted:false},
  {id:'pg-used',coop:'Asiapro',platform:'IMG',name:'Used',operationCodes:[],departments:[],rev:1,deleted:false},
  {id:'pg-other',coop:'Worklife',platform:'OCG',name:'Other',operationCodes:[],departments:[],rev:1,deleted:false}];
 const sites=[{id:'s-1',deleted:false,paygroupIds:['pg-used']}],members=[];
 const ctx={
  TIPONOrgCore:{clean:(v,n)=>String(v||'').trim().slice(0,n),inScope:(actor,record)=>actor.role==='admin'||actor.coop===record.coop&&actor.platform===record.platform},
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});},
  tp5Find_:(type,id)=>paygroups.find(x=>x.id===String(id))||null,
  tp5Read_:type=>type==='sites'?sites:type==='members'?members:paygroups,
  tp5ValidatePaygroup_:(actor,record)=>({...record}),
  tp5Put_:(type,record)=>{const i=paygroups.findIndex(x=>x.id===record.id);if(i>=0)paygroups[i]=record;else paygroups.push(record);},
  tp5RefreshPaygroupDirectory_:()=>{},tp5Bump_:()=>2,tp5Now_:()=> 'now',tp5Audit_:()=>{},
  tp5PGList_:()=>({paygroups}),tp5Safe_:value=>({...value}),tp5Reply_:value=>value
 };
 vm.createContext(ctx);vm.runInContext(source('backend-patch/PaygroupEndpoints.gs'),ctx);
 const user={id:'u-1',role:'registrar',coop:'Asiapro',platform:'IMG'};
 ctx.tp5PGDelete_(user,{id:'pg-user'});
 assert.equal(paygroups.find(x=>x.id==='pg-user').deleted,true);
 assert.throws(()=>ctx.tp5PGDelete_(user,{id:'pg-used'}),/assigned to a Work Location or member/);
 assert.throws(()=>ctx.tp5PGDelete_(user,{id:'pg-other'}),/approved Cooperative and Business Platform/);
 const admin={id:'a-1',role:'admin'};
 ctx.tp5PGDelete_(admin,{id:'pg-other'});
 assert.equal(paygroups.find(x=>x.id==='pg-other').deleted,true);
});
test('User Paygroup List exposes Add, Edit, and Delete actions to approved Users',()=>{
 const html=source('index.html'),paygroups=source('paygroups.js');
 const userPanel=html.slice(html.indexOf('id="userPaygroupPanel"'),html.indexOf('id="paygroupBackendStatus"'));
 assert.match(userPanel,/id="userPaygroupAdd"[^>]*hidden[^>]*>Add Paygroup/);
 assert.match(paygroups,/const canCreatePaygroup = \(\) => isAdmin\(\) \|\| state\.user\?\.role === 'registrar';/);
 assert.match(paygroups,/userPaygroupAdd.*openDialog/);
 assert.match(paygroups,/if \(\$\('userPaygroupAdd'\)\) \$\('userPaygroupAdd'\)\.hidden = !canCreatePaygroup\(\);/);
 assert.match(paygroups,/const registrar = state\.user\?\.role === 'registrar' && !isAdmin\(\)/);
 assert.match(paygroups,/if \(!isAdmin\(\) && \(coop !== state\.user\?\.coop \|\| norm\(platform\) !== norm\(state\.user\?\.platform\)\)\)/);
 assert.match(paygroups,/data-paygroup-delete=/);
 assert.match(paygroups,/if \(!isAdmin\(\) && state\.user\?\.role !== 'registrar'\) return;/);
 assert.match(paygroups,/remove && state\.user\?\.role === 'registrar'.*deletePaygroup/);
});
test('Apps Script scopes registrar Paygroup creation and editing to their own Cooperative and Business Platform',()=>{
 let rows=[];
 const ctx={
  TIPONOrgCore:{clean:(v,n)=>String(v||'').trim().slice(0,n)},
  tp5Must_:(ok,message,code)=>{if(!ok)throw Object.assign(Error(message),{code});},
  tp5PGValidate_:q=>({...q.paygroup}),
  tp5PGRead_:()=>rows,
  tp5PGWrite_:value=>{rows=value;},
  tp5Bump_:()=>{},
  tp5Audit_:()=>{},
  tp5PGList_:actor=>({paygroups:rows}),
  tp5Admin_:actor=>{if(actor.role!=='admin')throw Error('Admin only');}
 };
 vm.createContext(ctx);vm.runInContext(source('backend-patch/Paygroups.gs'),ctx);
 ctx.tp5PGValidate_=q=>({...q.paygroup});
 ctx.tp5PGRead_=()=>rows;ctx.tp5PGWrite_=value=>{rows=value;};
 ctx.tp5Bump_=()=>{};ctx.tp5Audit_=()=>{};ctx.tp5PGList_=actor=>({paygroups:rows});
 ctx.tp5Admin_=actor=>{if(actor.role!=='admin')throw Error('Admin only');};
 const registrar={id:'u-1',role:'registrar',coop:'Asiapro',platform:'IMG'};
 ctx.tp5PGAdd_(registrar,{paygroup:{id:'pg-user',coop:'Asiapro',platform:'IMG',name:'User Daily',operationCodes:['CUT']}});
 assert.equal(rows.length,1);assert.equal(rows[0].id,'pg-user');
 assert.throws(()=>ctx.tp5PGAdd_(registrar,{paygroup:{id:'pg-outside',coop:'Worklife',platform:'OCG',name:'Outside',operationCodes:[]}}),/approved Cooperative and Business Platform/);
 ctx.tp5PGUpdate_(registrar,{paygroup:{id:'pg-user',coop:'Asiapro',platform:'IMG',name:'Edited',operationCodes:[],departments:['Packing']}});
 assert.equal(rows[0].name,'Edited');
 rows.push({id:'pg-outside',coop:'Worklife',platform:'OCG',name:'Outside',operationCodes:[],departments:[]});
 assert.throws(()=>ctx.tp5PGUpdate_(registrar,{paygroup:{id:'pg-outside',coop:'Worklife',platform:'OCG',name:'Outside edit',operationCodes:[]}}),/approved Cooperative and Business Platform/);
 assert.throws(()=>ctx.tp5PGDelete_(registrar,{id:'pg-user'}),/Admin only/);
 const admin={id:'a-1',role:'admin',coop:'Asiapro',platform:'IMG'};
 ctx.tp5PGAdd_(admin,{paygroup:{id:'pg-admin',coop:'Worklife',platform:'OCG',name:'Admin Added',operationCodes:[]}});
 assert.equal(rows.length,3);
});
test('Face Terminal fullscreen uses the full viewport and balanced centered camera/GPS columns',()=>{
 const css=source('organization.css');
 assert.match(css,/body\.terminal-fullscreen main#pageHost\{[\s\S]*width:100vw!important/);
 assert.match(css,/body\.terminal-fullscreen \.scanner-grid\{[\s\S]*width:100%!important;max-width:1800px!important;[\s\S]*margin:0 auto!important/);
 assert.match(css,/grid-template-columns:minmax\(0,1\.7fr\) minmax\(340px,\.8fr\)!important/);
 assert.match(css,/@media\(max-width:900px\)/);
 assert.match(css,/body\.terminal-fullscreen \.scanner-side>\.gps-panel\{[\s\S]*display:block!important/);
});
test('Attendance sync fails closed when the central ledger has more pages than one sync cycle',()=>{
 const sync=source('sync.js');
 assert.match(sync,/for\(let pages=0;pages<50;pages\+\+\)/);
 assert.match(sync,/if\(!r\.more\)\{complete=true;break;\}/);
 assert.match(sync,/if\(!complete\)throw Object\.assign\(Error\('Attendance ledger could not be fully synchronized/);
});
test('Time Out recovers the complete central ledger when the incremental cursor misses an open Time In',async()=>{
 const app=source('app.js'),start=app.indexOf('async function transitionWithAttendanceRecovery('),end=app.indexOf('function canQueueUnresolvedTimeOut(',start);
 assert.ok(start>=0&&end>start);
 const now=Date.parse('2026-10-29T03:00:00Z');
 const previousOut={...event('previous-out','OUT',new Date(now-3*60*60*1000).toISOString()),sessionId:'previous-session'};
 const remoteIn={...event('remote-open-in','IN',new Date(now-2*60*60*1000).toISOString()),sessionId:'remote-session'};
 const state={orgId:'org-1',punches:[previousOut]};let recoveryCalls=0;
 const ctx={TIPONCore:Core,COOLDOWN_MS:90000,Date,navigator:{onLine:true},window:{TIPONSync:{recoverAttendance:async()=>{recoveryCalls++;state.punches.push(remoteIn);return {readOk:true};}}},state,loadCollections:async()=>{},renderTerminalLogs:()=>{},updateScanResult:()=>{}};
 vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
 const tx=await ctx.transitionWithAttendanceRecovery([previousOut],'TEST-1','out',true,()=>now);
 assert.equal(recoveryCalls,1);assert.equal(tx.type,'OUT');assert.equal(tx.last.id,'remote-open-in');
});
test('Time Out remains blocked when full recovery confirms there is no open Time In',async()=>{
 const app=source('app.js'),start=app.indexOf('async function transitionWithAttendanceRecovery('),end=app.indexOf('function canQueueUnresolvedTimeOut(',start);
 assert.ok(start>=0&&end>start);
 const now=Date.parse('2026-10-29T03:00:00Z'),previousOut={...event('previous-out','OUT',new Date(now-3*60*60*1000).toISOString()),sessionId:'previous-session'};
 const state={orgId:'org-1',punches:[previousOut]};let recoveryCalls=0;
 const ctx={TIPONCore:Core,COOLDOWN_MS:90000,Date,navigator:{onLine:true},window:{TIPONSync:{recoverAttendance:async()=>{recoveryCalls++;return {readOk:true};}}},state,loadCollections:async()=>{},renderTerminalLogs:()=>{},updateScanResult:()=>{}};
 vm.createContext(ctx);vm.runInContext(app.slice(start,end),ctx);
 await assert.rejects(()=>ctx.transitionWithAttendanceRecovery([previousOut],'TEST-1','out',true,()=>now),/Already timed out today/);
 assert.equal(recoveryCalls,1);
});
test('Online attendance fails closed when the central ledger read is not confirmed',()=>{
 const app=source('app.js');
 const start=app.indexOf('async function recordRecognizedFace(');
 const end=app.indexOf('function commitPunch(',start);
 const record=app.slice(start,end);
 assert.match(record,/if\(navigator\.onLine&&!centralReadOk\)/);
 assert.match(record,/transitionWithAttendanceRecovery\(relevantPunches,member\.id,mode,centralReadOk\)/);
 assert.match(record,/Attendance verification did not complete\. No punch was recorded/);
 assert.match(record,/paygroupSelection=\{paygroupId:String\(tx\.last\.paygroupId\|\|''\),paygroup:String\(tx\.last\.paygroup\|\|''\),operationCode:String\(tx\.last\.operationCode\|\|''\),department:String\(tx\.last\.department\|\|''\)\}/);
});
test('Time In is blocked for 90 seconds after the previous Time Out, matching server cooldown',()=>{
 const previousOut=event('previous-out','OUT','2026-12-14T09:20:44.000Z');
 assert.throws(()=>Core.transition([previousOut],'TEST-1','in',Date.parse('2026-12-14T09:21:25.000Z'),90000),/90 seconds after the previous Time Out/);
 assert.equal(Core.transition([previousOut],'TEST-1','in',Date.parse('2026-12-14T09:22:15.000Z'),90000).type,'IN');
});
test('Attendance correction rows are shown as review records, not valid open shifts',()=>{
 const app=source('app.js'),start=app.indexOf('function projectTerminalLogEvents(events){'),end=app.indexOf('function filteredTerminalLogRows(){',start);
 assert.ok(start>=0&&end>start);
 const ctx={Map,Set,String,Number,Date,Array,Math,TIPONOrgCore:{project:events=>events.filter(e=>!e.reviewStatus).map(e=>({key:e.sessionId||e.id,memberId:e.memberId,memberName:e.memberName,coop:e.coop,platform:e.platform,siteId:e.siteId,location:e.siteName,timeIn:e.type==='IN'?e.timestamp:'',timeOut:e.type==='OUT'?e.timestamp:'',eventIds:events.map(x=>x.id)}))},resolveAttendancePaygroup:row=>row};
 vm.createContext(ctx);vm.runInContext(app.slice(start,end)+'\nthis.project=projectTerminalLogEvents;',ctx);
 const rejected={...event('rejected-in','IN','2026-12-14T09:21:25.000Z'),reviewStatus:'OVERLAP',syncError:'Time In is too close to the previous closed session.',cloudAck:false};
 const accepted={...event('accepted-in','IN','2026-12-14T09:28:46.000Z'),sessionId:'accepted-session',cloudAck:true};
 const rows=ctx.project([rejected,accepted]);
 assert.equal(rows.length,2);
 const review=rows.find(row=>row.syncStatus==='NEEDS_REVIEW');
 assert.equal(review.timeIn,rejected.timestamp);assert.equal(review.syncError,rejected.syncError);
 const open=rows.find(row=>row.key==='accepted-session');
 assert.equal(open.syncStatus,'OPEN');assert.equal(open.timeOut,'');
});
test('Terminal Activity includes rejected and pending punches with an explicit state instead of hiding them',()=>{
 const app=source('app.js'),start=app.indexOf('function renderTerminal(){'),end=app.indexOf('function updateScanResult(',start);
 const render=app.slice(start,end);
 assert.doesNotMatch(render,/&&!e\.reviewStatus/);
 assert.match(render,/NEEDS REVIEW/);assert.match(render,/PENDING SYNC/);
 assert.match(render,/todayPH\(new Date\(e\.timestamp\)\)/);
});
test('Member open-session guard applies attendance corrections in both backend helper variants',()=>{
 const meta=source('backend-patch/MemberMetadata.gs'),loc=source('backend-patch/MemberLocationEdit.gs');
 for(const sourceText of [meta,loc]){
  const start=sourceText.indexOf('function tp5MemberOpenSession_(id){'),end=sourceText.indexOf('function tp5SameLocations_',start);
  assert.ok(start>=0&&end>start);
  const helper=sourceText.slice(start,end);
  assert.match(helper,/tp5ApplyAttendanceCorrections_\(raw,raw\)/);
  assert.match(helper,/tp5ProjectAttendanceSafe_\(corrected\)/);
 }
});
test('Member deletion no longer depends on attendance recovery or open-session state',()=>{
 const app=source('app.js'),start=app.indexOf('async function handleMemberTableClick(event){'),end=app.indexOf('function renderSites(){',start);
 assert.ok(start>=0&&end>start);
 const flow=app.slice(start,end);
 assert.doesNotMatch(flow,/recoverAttendance/);
 assert.doesNotMatch(flow,/memberOpenAttendanceSessions/);
 assert.doesNotMatch(flow,/const openSessions=/);
 assert.match(flow,/action:admin\?'adminMemberDelete':'memberUserDelete'/);
});
test('Frontend shell and release manifest use the same current version',()=>{
 const html=source('index.html'),sw=source('sw.js'),release=JSON.parse(source('release.json'));
 const assetVersion=release.version.split('.').join('');
 assert.ok(html.includes('paygroups.js?v='+assetVersion));
 assert.ok(html.includes('app.js?v='+assetVersion));
 assert.ok(sw.includes("const VERSION='"+release.version+"'"));
});

