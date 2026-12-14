/* TIPON Organization JSON API + durable, explicit-ack synchronization. */
'use strict';
window.TIPONAPI=(()=>{
  async function raw(payload){
    if(!navigator.onLine)throw Object.assign(Error('Network unavailable. Local data is retained; keep the app open when internet returns.'),{code:'NETWORK'});
    let body;
    try{body=await TIPONGitHubBridge.request({protocol:TIPONOrgCore.PROTOCOL,deviceId:state.deviceId,...payload});}
    catch(e){throw Object.assign(Error(e.message||'Google Apps Script connection failed. Local records remain saved.'),{code:e.code||'NETWORK'});}
    if(!body.ok)throw Object.assign(Error(body.error||'Server rejected the request.'),{code:body.code||'SERVER'});
    if(body.protocol!==TIPONOrgCore.PROTOCOL)throw Object.assign(Error('App and server versions do not match.'),{code:'PROTOCOL'});
    return body;
  }
  async function call(payload){const token=await TIPONAuth.ensureOnline();return raw({...payload,token});}
  return {raw,call};
})();
window.TIPONSync=(()=>{
  let busy=false,timer=null,attempt=0,priorityOperationId='',message='Sign in to enable organization sync.',lastSync='',stopped=true,activeRun=null,siteFastRetry=0,eventVersionSupported=null;
  // Only changes owned by the signed-in account and attendance recorded by this
  // device are actionable here. A central catalog may include other users' data.
  let cachedOutbox=[],forceCatalogRefresh=false,rerunRequested=false,nextCapabilityCheckAt=0;
  function queueSummary(outbox,punches,orgId,ownerId,deviceId){
    const owners=(outbox||[]).filter(op=>op&&String(op.orgId)===String(orgId)&&String(op.ownerId)===String(ownerId));
    const local=(punches||[]).filter(p=>p&&String(p.orgId)===String(orgId)&&
      String(p.deviceId)===String(deviceId)&&(!p.cloudAck||p.reviewStatus));
    const reviewCodes=new Set(['NEEDS_REVIEW','CONFLICT','FORBIDDEN','NOT_FOUND','VALIDATION','PERMISSION','AUTHZ','ACTION','MEMBER_MISMATCH']);
    const reviewOps=owners.filter(op=>reviewCodes.has(String(op.errorCode||'').toUpperCase()));
    const queuedOps=owners.filter(op=>!reviewCodes.has(String(op.errorCode||'').toUpperCase()));
    const reviewEvents=local.filter(p=>!!p.reviewStatus);
    const queuedEvents=local.filter(p=>!p.reviewStatus);
    const queued=queuedOps.length+queuedEvents.length,needsReview=reviewOps.length+reviewEvents.length;
    const retrying=queuedOps.filter(op=>!!(op.error||op.errorCode)).length+
      queuedEvents.filter(p=>!!p.syncError).length;
    const firstProblem=String(reviewOps[0]?.error||reviewEvents[0]?.syncError||'').slice(0,160);
    return {queued,needsReview,total:queued+needsReview,retrying,firstProblem,
      queuedOps:queuedOps.length,queuedEvents:queuedEvents.length};
  }
  function localQueue(){return queueSummary(cachedOutbox,state.punches,state.orgId,state.user?.id,state.deviceId);}
  // Pause a single Work Location while an Administrator resolves a stale outbox
  // operation against an authoritative central snapshot. Other locations and
  // attendance events continue to synchronize normally.
  let recoveredCompatibleOperations=false;
  const suspendedSiteIds=new Set();
  function pauseSite(id){
    const key=String(id||'');if(!key)throw Error('Work Location ID is required.');
    suspendedSiteIds.add(key);
    let released=false;
    return ()=>{if(released)return;released=true;suspendedSiteIds.delete(key);};
  }
  async function waitUntilIdle(){
    const running=activeRun;
    if(running){try{await running;}catch(_){/* Next read checks server state. */}}
  }
  function render(){
    const s=TIPONAuth.current(),queue=localQueue(),pending=queue.queued,review=queue.needsReview;
    const liveStatus=!s?'Sign in to connect this device to central attendance.':!navigator.onLine?'Offline. New punches stay saved on this device until it reconnects.':eventVersionSupported===false?'Connected, but the server does not report attendance correction updates. Cross-device edits/deletes may need an Apps Script update.':busy?'Syncing attendance, members, and work locations…':lastSync?'Last central sync: '+lastSync+'. Automatic updates run while this app is open.':message;
    setText('attendanceLogSyncStatus',liveStatus);
    if($('attendanceLogSyncStatus'))$('attendanceLogSyncStatus').dataset.state=!navigator.onLine?'offline':eventVersionSupported===false?'warning':busy?'syncing':s&&lastSync?'connected':'waiting';
    setText('syncConnectionState',s?(busy?'Syncing organization data...':navigator.onLine?'Account connected; automatic retry enabled':'Offline: using this device\'s saved data'):'Sign in required');
    setText('syncQueueState',(pending?pending+' local change(s) awaiting automatic sync':'No local changes awaiting sync')+(review?' | '+review+' change(s) need review':''));
    setText('syncLastState',message+(lastSync?' | Last successful sync: '+lastSync:'')+(eventVersionSupported===false?' | Backend does not report attendance correction updates.':''));setText('recordSyncState',message);
    if($('syncNow'))$('syncNow').disabled=busy||!s;if($('syncRecordsNow'))$('syncRecordsNow').disabled=busy||!s;
    setText('orgSyncStamp',lastSync?'Last received: '+lastSync:'No central snapshot received yet.');
  }
  function syncStampId(){return 'tp5-last-sync:'+String(state.orgId||'')+':'+String(state.user?.id||'');}
  function start(){
    stopped=false;lastSync='';cachedOutbox=[];attempt=0;rerunRequested=false;recoveredCompatibleOperations=false;nextCapabilityCheckAt=0;
    getOne('meta',syncStampId()).then(saved=>{if(!lastSync&&saved?.value){lastSync=saved.value;render();}}).catch(()=>{});
    kick();
  }
  function stop(){stopped=true;clearTimeout(timer);cachedOutbox=[];forceCatalogRefresh=false;rerunRequested=false;}
  function schedule(){clearTimeout(timer);if(stopped)return;
    const localEventsQueued=state.punches.some(p=>p.orgId===state.orgId&&!p.cloudAck&&!p.reviewStatus&&p.deviceId===state.deviceId);
    const base=localEventsQueued?1500:2500;
    if(rerunRequested){rerunRequested=false;timer=setTimeout(run,100);return;}
    const seconds=siteFastRetry>0&&siteFastRetry<=3&&attempt===0?1800:Math.min(120000,base*2**attempt);
    timer=setTimeout(run,seconds);
  }
  function requestBackgroundSync(){
    const hasPendingAttendance=state.punches.some(p=>p.orgId===state.orgId&&!p.cloudAck&&!p.reviewStatus&&p.deviceId===state.deviceId);
    if(!hasPendingAttendance||!('serviceWorker' in navigator)||!('SyncManager' in window))return;
    navigator.serviceWorker.ready.then(registration=>registration.sync?.register('tipon-attendance-sync')).catch(()=>{});
  }
  function kick(registerBackground=true){clearTimeout(timer);if(!stopped){if(activeRun||busy)rerunRequested=true;else timer=setTimeout(run,100);}if(registerBackground!==false)requestBackgroundSync();render();}
  function resumeSync(){
    attempt=0;forceCatalogRefresh=true;
    kick();
  }
  async function markOps(reply){
    const all=await getAll('outbox');
    for(const id of reply.ackOps||[]){const item=all.find(x=>x.id===id);if(!item)continue;const receipt=(reply.receipts||[]).find(x=>x.type===item.type&&x.id===item.value.id);
      await new Promise((resolve,reject)=>{const tx=db.transaction([item.type,'outbox'],'readwrite'),store=tx.objectStore(item.type),r=store.get(item.value.id);r.onsuccess=()=>{const current=r.result;if(current&&current._pendingOp===id){current.rev=receipt?.rev||item.baseRev+1;delete current._pendingOp;delete current.pendingEdit;delete current.pendingFaceUpdate;delete current.syncIssue;store.put(current);}tx.objectStore('outbox').delete(id);};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
    }
    for(const issue of reply.operationErrors||[]){
      const item=all.find(x=>x.id===issue.id);
      if(!item)continue;
      item.error=issue.error;
      const code=String(issue.code||'SERVER').toUpperCase();
      item.errorCode=['ACTION','FORBIDDEN','AUTHZ','PERMISSION','CONFLICT','NOT_FOUND','VALIDATION'].includes(code)||
        /only an approved user|permission denied|not authorized|revision conflict/i.test(String(issue.error||''))
        ?'NEEDS_REVIEW':code;
      await OrgDB.rawSave('outbox',item);
      if(item.type==='sites'){
        const site=await getOne('sites',item.value.id);
        if(site?._pendingOp===item.id){site.syncIssue=String(issue.error||'Awaiting server acknowledgement').slice(0,180);await OrgDB.rawSave('sites',site);}
      }
    }
  }
  const wire=p=>{
    const base=p.uploadPayload||{id:p.id,deviceId:p.deviceId,sessionId:p.sessionId,memberId:String(p.memberId),
      siteId:p.siteId,siteRev:p.siteRev||0,type:p.type,timestamp:p.timestamp,lat:p.lat,lng:p.lng,
      accuracy:p.accuracy,faceDistance:p.faceDistance};
    // Preserve all Time In selection fields in every durable upload,
    // including records whose uploadPayload was created by an older app shell.
    return {...base,sessionId:String(p.sessionId||base.sessionId||''),
      paygroupId:String(p.paygroupId??base.paygroupId??''),
      paygroup:String(p.paygroup??base.paygroup??''),
      costCenter:String(p.costCenter??base.costCenter??''),
      operationCode:String(p.operationCode??base.operationCode??''),
      department:String(p.department??base.department??'')};
  };
  // Retry locally saved attendance rejected by an older GPS or department-
  // payload build, but only after validating it against today's directory.
  async function recoverAccurateGpsReviews(){
    if(!navigator.onLine)return;
    const [punches,sites,meta]=await Promise.all([getAll('punches'),getAll('sites'),getAll('meta')]);
    // Paygroups are cached in the existing `meta` object store; there is no
    // standalone `paygroups` store in DB_STORE. Keep this recovery path aligned
    // with pullCatalog() so an IndexedDB schema mismatch cannot abort sync.
    const paygroups=meta.filter(x=>x.orgId===state.orgId&&String(x.id||'').startsWith('tp5-paygroup:'))
      .map(x=>({...x,id:String(x.id).slice('tp5-paygroup:'.length)}));
    const siteById=new Map(sites.map(x=>[String(x.id),x])),paygroupById=new Map(paygroups.map(x=>[String(x.id),x]));
    const key=value=>String(value||'').trim().normalize('NFKC').replace(/\\s+/g,' ').toLocaleLowerCase();
    for(const punch of punches){
      const status=String(punch.reviewStatus||'').toUpperCase();
      if(punch.orgId!==state.orgId||punch.deviceId!==state.deviceId||punch.cloudAck||
         punch.type!=='IN'||!['GPS','OPERATION_CODE'].includes(status))continue;
      const site=siteById.get(String(punch.siteId));if(!site||site.deleted)continue;
      try{TIPONOrgCore.gps(site,punch);}catch(_){continue;}
      const group=paygroupById.get(String(punch.paygroupId||''));
      if(status==='OPERATION_CODE'){
        if(!group)continue;
        const codes=Array.isArray(group.operationCodes)?group.operationCodes:[];
        const departments=Array.isArray(group.departments)?group.departments:[];
        if(codes.length&&!codes.includes(String(punch.operationCode||'')))continue;
        if(departments.length&&(!punch.department||!departments.some(d=>key(d)===key(punch.department))))continue;
      }else if(group){
        const codes=Array.isArray(group.operationCodes)?group.operationCodes:[];
        const departments=Array.isArray(group.departments)?group.departments:[];
        if(codes.length&&!codes.includes(String(punch.operationCode||'')))continue;
        if(departments.length&&(!punch.department||!departments.some(d=>key(d)===key(punch.department))))continue;
      }
      delete punch.reviewStatus;delete punch.syncError;delete punch.uploadPayload;
      await OrgDB.rawSave('punches',punch);
    }
  }
  // Recover Admin member deletions queued by older app versions. Earlier
  // submit() rules rejected these operations after hiding the record locally.
  // Never infer deletions merely from missing local members: require an actual
  // queued deleted:true operation created by the currently signed-in Admin.
  async function reconcileLegacyAdminDeletes(){
    if(state.user?.role!=='admin')return 0;
    const pending=(await getAll('outbox'))
      .filter(o=>o.orgId===state.orgId&&o.ownerId===state.user.id&&
        o.type==='members'&&o.value?.deleted===true&&
        o.errorCode!=='NEEDS_REVIEW')
      .sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||'')))
      .slice(0,5);
    let completed=0;
    for(const op of pending){
      try{
        const reply=await TIPONAPI.call({action:'adminMemberDelete',
          memberId:op.value.id,baseRev:Number(op.baseRev)||0});
        if(!reply.member?.deleted||reply.member.id!==op.value.id){
          throw Error('Server did not acknowledge the previously queued member deletion.');
        }
        const current=await getOne('members',op.value.id);
        if(current&&current._pendingOp===op.id){
          const tombstone={...current,...reply.member,orgId:state.orgId,deleted:true,active:false,
            template:null,faceEnrollmentStatus:'deleted'};
          delete tombstone.descriptors;delete tombstone._pendingOp;
          await OrgDB.rawSave('members',tombstone);
        }
        await OrgDB.rawDelete('outbox',op.id);
        completed++;
      }catch(error){
        // A revision conflict needs explicit review. Do not silently delete a
        // member that somebody may have updated after the old confirmation.
        const code=String(error.code||'SERVER');
        op.error='Legacy member deletion: '+(error.message||'Server error')+
          (code==='ACTION'?' Deploy backend v5.5.8 to finish this deletion.':'');
        op.errorCode=['CONFLICT','FORBIDDEN','NOT_FOUND'].includes(code)?'NEEDS_REVIEW':code;
        await OrgDB.rawSave('outbox',op);
        if(code==='AUTH'||code==='DEVICE_DISABLED')throw error;
        if(code==='ACTION'||code==='NETWORK'||code==='TIMEOUT')break;
      }
    }
    if(completed)message=completed+' previously queued member deletion(s) confirmed by the central database.';
    return completed;
  }
  // A lost response must never make an already-accepted attendance correction
  // appear permanently unsynced. Only confirm against authoritative cloud-ACK
  // events, a newer correction revision, and the exact requested final state.
  function correctionAcknowledged(op,events,synthetic){
    const details=op?.value||{},ids=details.eventIds||[];
    if(!ids.length||events.length!==ids.length||events.some(p=>!p||!p.cloudAck||
      !(Number(p.correctionRev)>Number(op.baseRev||0))))return false;
    if(details.delete)return events.every(p=>p.deleted===true);
    if(events.some(p=>p.deleted))return false;
    const changes=details.changes||{},original=details.original||{};
    const timeIn=changes.timeIn||original.timeIn,timeOut=changes.timeOut||original.timeOut;
    if(!timeIn||timeOut===undefined)return false;
    if(events.some(p=>p.type==='IN'&&p.timestamp!==timeIn))return false;
    if(events.some(p=>p.type==='OUT'&&p.timestamp!==timeOut))return false;
    if(timeOut&&!events.some(p=>p.type==='OUT')&&
      (!synthetic||!synthetic.cloudAck||synthetic.deleted||synthetic.timestamp!==timeOut||
       !(Number(synthetic.correctionRev)>Number(op.baseRev||0))))return false;
    return true;
  }
  async function confirmCorrection(op,events){
    // Clear only stale sync markers, never raw attendance or reported times.
    for(const item of events){
      if(!item||!('pendingCorrection' in item)&&!item.syncError&&!item.reviewStatus)continue;
      const saved={...item};delete saved.pendingCorrection;delete saved.syncError;delete saved.reviewStatus;
      await OrgDB.rawSave('punches',saved);
    }
    await OrgDB.rawDelete('outbox',op.id);
  }
  async function reconcileConfirmedCorrections(){
    // Recheck even NEEDS_REVIEW operations: an earlier response could have
    // been lost before the app received the cloud's correction revision.
    const list=await getAll('outbox');
    for(const op of list.filter(item=>item.type==='attendanceCorrections'&&item.everSent&&
      item.orgId===state.orgId&&item.ownerId===state.user?.id)){
      const events=await Promise.all((op.value?.eventIds||[]).map(id=>getOne('punches',id)));
      const synthetic=await getOne('punches','attendance-correction-out:'+String(op.value?.sessionId||''));
      if(correctionAcknowledged(op,events,synthetic))await confirmCorrection(op,events);
    }
  }
  async function flush(){
    const actor=state.user;
    const outbox=(await getAll('outbox')).filter(op=>op.orgId===state.orgId&&op.ownerId===actor.id)
      .sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||'')));
    // Supply ownership omitted by the older manual new-enrollment path.
    for(const op of outbox.filter(o=>o.type==='members'&&Number(o.baseRev)===0&&!o.value?.deleted&&o.value?.template&&!o.value.createdBy)){
      op.value.createdBy=actor.id;
      if(/createdBy|creator|created by/i.test(op.error||'')){delete op.error;delete op.errorCode;}
      await OrgDB.rawSave('outbox',op);
    }
    if(actor.role==='admin'){
      for(const op of outbox.filter(x=>x.type==='members'&&Number(x.baseRev)>0&&!x.value?.deleted&&x.errorCode!=='NEEDS_REVIEW')){
        op.error='Legacy member edit needs review. Use the current Member List editor.';
        op.errorCode='NEEDS_REVIEW';await OrgDB.rawSave('outbox',op);
      }
    }
    // Earlier releases incorrectly marked every Admin-created new member as a legacy edit.
    // Clear only that known local error so the first enrollment can be submitted now.
    if(actor.role==='admin')for(const op of outbox.filter(x=>x.type==='members'&&Number(x.baseRev)===0&&!x.value?.deleted&&x.value?.template?.alg==='AES-GCM'&&/Legacy member edit needs review/i.test(x.error||''))){delete op.error;delete op.errorCode;await OrgDB.rawSave('outbox',op);}
    // Older deployed Apps Script builds rejected a member schedule edit with
    // the identity/assignment-only validation message. Keep that durable edit
    // queued and retry it with bounded backoff so a backend deployment can
    // acknowledge it without requiring the user to re-enter the schedule.
    if(navigator.onLine)for(const op of outbox.filter(x=>x.type==='memberEdits'&&
      x.value?.changes?.workSchedule&&(
        /Only identity and assignment fields may be edited/i.test(x.error||'')||
        /Only (?:Member ID, )?(?:Full Name|identity).*Cooperative.*Business Platform.*Assigned (?:Work )?Location can be edited/i.test(x.error||'')
      )&&
      (Number(x.retryCount)||0)<5&&Date.now()>=Number(x.nextRetryAt||0))){
      delete op.error;delete op.errorCode;op.retryCount=(Number(op.retryCount)||0)+1;
      op.nextRetryAt=Date.now()+Math.min(300000,15000*Math.pow(2,op.retryCount-1));
      await OrgDB.rawSave('outbox',op);
    }
    const specialTypes=['memberEdits','memberFaceUpdates','memberDeletes','attendanceCorrections','siteDeletes','platformChanges'];
    const eligible=outbox.filter(op=>
      !['NEEDS_REVIEW','CONFLICT','FORBIDDEN','NOT_FOUND'].includes(op.errorCode)&&
      !specialTypes.includes(op.type)&&!(actor.role==='admin'&&op.type==='members'&&!(Number(op.baseRev)===0&&!op.value?.deleted&&op.value?.template?.alg==='AES-GCM'))&&
      !(op.type==='sites'&&suspendedSiteIds.has(String(op.value?.id||''))));
    const siteQueue=eligible.filter(op=>op.type==='sites');
    const priority=priorityOperationId&&eligible.find(op=>op.id===priorityOperationId);
    const operations=actor.role==='kiosk'?[]:(priority?[priority]:(siteQueue.length?siteQueue.slice(0,3):eligible.slice(0,5)));
    if(priority)priorityOperationId='';
    // Backend submit events are limited to approved User/Physical Kiosk.
    // Administrators can edit attendance through the distinct audited
    // attendanceCorrect action, but must NEVER upload raw punches.
    const mayUploadPunches=actor.role==='registrar'||actor.role==='kiosk';
    const events=mayUploadPunches?state.punches.filter(p=>
      p.orgId===state.orgId&&!p.cloudAck&&!p.reviewStatus&&p.deviceId===state.deviceId)
      .sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp)).slice(0,8):[];
    const special=outbox.filter(op=>specialTypes.includes(op.type)&&
      (!op.nextRetryAt||Date.now()>=Number(op.nextRetryAt))&&
      !['NEEDS_REVIEW','CONFLICT','FORBIDDEN','NOT_FOUND'].includes(op.errorCode));
    if(!operations.length&&!events.length&&!special.length)return;
    const reportError=async(op,error)=>{
      const latest=await getOne('outbox',op.id);if(!latest)return;
      latest.error=String(error.message||error).slice(0,400);
      const code=String(error.code||'SERVER').toUpperCase();
      latest.errorCode=['ACTION','FORBIDDEN','AUTHZ','PERMISSION','CONFLICT','NOT_FOUND','VALIDATION','OVERLAP','OPEN_SESSION','DUPLICATE'].includes(code)||
        /only an approved user|permission denied|not authorized|revision conflict/i.test(latest.error)?'NEEDS_REVIEW':code;
      await OrgDB.rawSave('outbox',latest);
      if(op.type==='sites'){
        const site=await getOne('sites',op.value.id);
        if(site?._pendingOp===op.id){site.syncIssue=latest.error;await OrgDB.rawSave('sites',site);}
      }
    };
    const send=async(ops,punches,allowSplit=true)=>{
      for(const op of ops){op.everSent=true;await OrgDB.rawSave('outbox',op);}
      for(const p of punches){if(!p.uploadPayload){p.uploadPayload=wire(p);await OrgDB.rawSave('punches',p);}}
      let reply;
      try{
        reply=await TIPONAPI.call({action:'submit',
          operations:ops.map(op=>({id:op.id,type:op.type,value:op.value,baseRev:op.baseRev})),
          events:punches.map(wire)});
      }catch(error){
        if(allowSplit&&ops.length>1&&ops.every(op=>op.type==='sites')&&!punches.length&&
          !['AUTH','ACCOUNT','DEVICE_DISABLED'].includes(String(error.code||''))){
          let confirmed=0;
          for(const op of ops){try{await send([op],[],false);confirmed++;}catch(e){await reportError(op,e);}}
          message=confirmed?confirmed+' Work Location(s) accepted; other locations need review or retry.':'Work Location sync failed. Check Sync Status.';
          return;
        }
        for(const op of ops)await reportError(op,error);
        throw error;
      }
      await markOps(reply);
      const sent=new Set(punches.map(p=>p.id));
      if((reply.ackIds||[]).some(id=>!sent.has(id)))throw Error('Unexpected attendance acknowledgement.');
      for(const id of reply.ackIds||[]){
        const p=await getOne('punches',id);
        if(p){p.cloudAck=true;delete p.syncError;delete p.reviewStatus;await OrgDB.rawSave('punches',p);}
      }
      for(const rejected of reply.rejected||[]){
        const p=await getOne('punches',rejected.id);
        if(p){p.syncError=rejected.error;if(!['DEPENDENCY','SERVER','BUSY'].includes(rejected.code))p.reviewStatus=rejected.code;await OrgDB.rawSave('punches',p);}
      }
      const errors=(reply.operationErrors||[]).concat(reply.rejected||[]);
      if(errors.length)message='Some records could not sync: '+String(errors[0].error||'Rejected').slice(0,180);
    };
    const failSpecial=async(op,error)=>{
      const latest=await getOne('outbox',op.id);if(!latest)return;
      latest.error=String(error.message||error).slice(0,400);
      const code=String(error.code||'SERVER').toUpperCase();
      const legacyScheduleMessage=String(latest.error||'');
      const legacyScheduleRejection=op.type==='memberEdits'&&op.value?.changes?.workSchedule&&
        (/Only identity and assignment fields may be edited/i.test(legacyScheduleMessage)||
         /Only (?:Member ID, )?(?:Full Name|identity).*Cooperative.*Business Platform.*Assigned (?:Work )?Location can be edited/i.test(legacyScheduleMessage))&&
        (Number(latest.retryCount)||0)<5;
      const retryable=['NETWORK','TIMEOUT','GATEWAY_OFFLINE','BUSY','RATE_LIMIT','SERVER','DEPENDENCY'].includes(code)||legacyScheduleRejection;
      latest.errorCode=retryable&&!legacyScheduleRejection?code:'NEEDS_REVIEW';
      if(retryable){latest.retryCount=Math.min(30,(Number(latest.retryCount)||0)+1);latest.nextRetryAt=Date.now()+Math.min(300000,15000*Math.pow(2,latest.retryCount-1));}
      await OrgDB.rawSave('outbox',latest);
      if(op.type==='platformChanges')TIPONPlatforms.setPendingStatus(op.value.code,latest.errorCode,latest.error);
      // A timeout is not a server rejection; the request may already have
      // committed. Keep local edits and the durable outbox for safe recheck.
      if(retryable||op.type==='attendanceCorrections'&&code==='CONFLICT')return;
      if(op.type==='attendanceCorrections'){
        for(const eventId of op.value.eventIds||[]){
          const p=await getOne('punches',eventId);if(!p)continue;
          const original=op.value.original||{};
          if(op.value.delete)p.deleted=false;
          else if(p.type==='IN'&&original.timeIn)p.timestamp=original.timeIn;
          else if(p.type==='OUT'&&original.timeOut)p.timestamp=original.timeOut;
          p.pendingCorrection='review';p.syncError=latest.error;await OrgDB.rawSave('punches',p);
        }
      }else if(op.type==='memberEdits'){
        const id=op.value.memberId,current=await getOne('members',id),original=op.value.original;
        if(current&&original){
          Object.assign(current,{memberNumber:original.memberNumber||current.memberNumber||current.id,name:original.name,coop:original.coop,platform:original.platform,siteId:original.siteIds?.[0]||'',siteIds:original.siteIds||[],paygroupIds:original.paygroupIds||[],workSchedule:original.workSchedule||null});
          delete current._pendingOp;delete current.pendingEdit;current.syncIssue=latest.error;await OrgDB.rawSave('members',current);
        }
      }else if(op.type==='memberFaceUpdates'){
        const current=await getOne('members',op.value.memberId),original=op.value.original;
        if(current&&original){
          Object.assign(current,{memberNumber:original.memberNumber||current.memberNumber||current.id,name:original.name,coop:original.coop,platform:original.platform,
            siteId:original.siteId||original.siteIds?.[0]||'',siteIds:original.siteIds||[],paygroupIds:original.paygroupIds||[],
            template:original.template||null,consentAt:original.consentAt||null,
            enrolledBy:original.enrolledBy||'',enrolledByUsername:original.enrolledByUsername||'',
            active:original.active!==false,faceEnrollmentStatus:original.faceEnrollmentStatus||'not-enrolled'});
          current.descriptors=[];delete current._pendingOp;delete current.pendingEdit;
          current.pendingFaceUpdate='review';current.syncIssue=latest.error;
          await OrgDB.rawSave('members',current);
        }
      }else if(op.type==='memberDeletes'){
        const current=await getOne('members',op.value.memberId);
        if(current){current.deleted=false;current.active=op.value.wasActive!==false;delete current._pendingOp;current.pendingDelete='review';current.syncIssue=latest.error;await OrgDB.rawSave('members',current);}
      }else if(op.type==='siteDeletes'){
        const original=op.value.original,current=await getOne('sites',op.value.siteId);
        if(current){
          if(original)Object.assign(current,original);
          current.deleted=false;delete current._pendingOp;
          current.pendingDelete='review';current.syncIssue=latest.error;
          await OrgDB.rawSave('sites',current);
        }
      }
    };
    // Correct existing attendance independently of ordinary punch uploads.
    // Preserve the original ordering of unrelated member/site operations.
    const sendSpecial=async selected=>{
    for(const op of selected){
      try{
        if(op.type==='memberEdits'||op.type==='memberFaceUpdates'){
          const memberId=String(op.value.memberId),baseRev=Number(op.baseRev)||0;
          let reply,usedGenericSubmit=false;
          const scheduleOnly=op.type==='memberEdits'&&op.value?.mode==='weeklySchedule';
          const action=op.type==='memberFaceUpdates'?'memberFaceUpdateV2':scheduleOnly?'memberWorkScheduleUpdateV2':
            actor.role==='admin'?'adminMemberUpdateV2':'memberTransferUpdateV2';
          const routeChanges={...(op.value.changes||{})};
          if(op.type==='memberFaceUpdates'){
            delete routeChanges.enrolledBy;
            delete routeChanges.enrolledByUsername;
          }
          try{
            reply=await TIPONAPI.call(scheduleOnly?{action,memberId,baseRev,workSchedule:routeChanges.workSchedule}:
              {action,memberId,baseRev,changes:routeChanges});
          }catch(error){
            const unsupported=['ACTION','UNKNOWN_ACTION','NOT_IMPLEMENTED'].includes(String(error?.code||'').toUpperCase())||
              /unknown action|unsupported action|not implemented|is not defined/i.test(String(error?.message||''));
            if(!unsupported)throw error;
            if(scheduleOnly)throw Object.assign(Error('Weekly Work Schedule needs the updated private Apps Script deployment (memberWorkScheduleUpdateV2). No central save was confirmed.'),{code:'BACKEND_REQUIRED'});
            // Compatibility path for deployments that still expose the original
            // authenticated submit API but not the newer specialized action.
            const current=await getOne('members',memberId);
            if(!current||current.deleted)throw Object.assign(Error('Member no longer exists. Refresh the Member List.'),{code:'NOT_FOUND'});
            if(current._pendingOp&&current._pendingOp!==op.id)throw Object.assign(Error('A concurrent member update is pending.'),{code:'CONFLICT'});
            const changes=op.value.changes||{};
            const wire={...current,...changes,id:memberId,memberNumber:changes.memberNumber||current.memberNumber||current.id,
              siteIds:Array.isArray(changes.siteIds)?changes.siteIds:(current.siteIds||[current.siteId].filter(Boolean)),
              siteId:(Array.isArray(changes.siteIds)?changes.siteIds[0]:current.siteId)||'',orgId:state.orgId,rev:baseRev};
            for(const field of ['descriptors','_row','_pendingOp','pendingEdit','syncIssue','syncError','templateError','pendingFaceUpdate','pendingDelete'])delete wire[field];
            const fallback=await TIPONAPI.call({action:'submit',operations:[{id:op.id,type:'members',value:wire,baseRev}],events:[]});
            const operationError=(fallback.operationErrors||[]).find(item=>String(item.id)===String(op.id));
            if(operationError)throw Object.assign(Error(operationError.error||'The organization rejected the member update.'),{code:operationError.code||'SERVER'});
            if(!(fallback.ackOps||[]).includes(op.id))throw Error('The organization did not acknowledge the member update. No central change was assumed.');
            const receipt=(fallback.receipts||[]).find(item=>item.type==='members'&&String(item.id)===memberId);
            if(!receipt||Number(receipt.rev)!==baseRev+1)throw Error('The organization returned an incomplete member update receipt.');
            reply={member:{...wire,rev:Number(receipt.rev)}};
            usedGenericSubmit=true;
          }
          if(!reply.member||String(reply.member.id)!==memberId)throw Error('Server did not confirm member changes.');
          const changes=op.value.changes||{};
          const expectedNumber=String(changes.memberNumber||op.value.original?.memberNumber||memberId).trim();
          const expectedName=String(changes.name??op.value.original?.name??reply.member.name).trim();
          const expectedCoop=String(changes.coop??op.value.original?.coop??reply.member.coop);
          const expectedPlatform=String(changes.platform??op.value.original?.platform??reply.member.platform);
          const expectedSites=(Array.isArray(changes.siteIds)?changes.siteIds:op.value.original?.siteIds||[]).map(String);
          const expectedPaygroups=(Array.isArray(changes.paygroupIds)?changes.paygroupIds:op.value.original?.paygroupIds||[]).map(String).sort();
          const returnedPaygroups=(reply.member.paygroupIds||[]).map(String).sort();
          const returnedSites=(Array.isArray(reply.member.siteIds)&&reply.member.siteIds.length?reply.member.siteIds:[reply.member.siteId].filter(Boolean)).map(String);
          if(String(reply.member.memberNumber||reply.member.id).trim()!==expectedNumber||
             String(reply.member.name||'').trim()!==expectedName||String(reply.member.coop||'')!==expectedCoop||
             TIPONOrgCore.platformKey(reply.member.platform)!==TIPONOrgCore.platformKey(expectedPlatform)||
             returnedSites.length!==expectedSites.length||!returnedSites.every(id=>expectedSites.includes(id))||
             JSON.stringify(returnedPaygroups)!==JSON.stringify(expectedPaygroups))
            throw Error('The central organization did not confirm all member fields. Refresh the Member List before retrying.');
          if(changes.workSchedule&&(!reply.member.workSchedule||
            JSON.stringify(reply.member.workSchedule)!==JSON.stringify(changes.workSchedule)))
            throw Error('The organization did not confirm the Weekly Work Schedule. Refresh and retry after the backend update.');
          if(op.type==='memberFaceUpdates'&&(!reply.member.template||reply.member.template.alg!=='AES-GCM'||
             reply.member.template.data!==changes.template?.data||reply.member.template.iv!==changes.template?.iv||
             reply.member.faceEnrollmentStatus!=='enrolled'))
            throw Error('The organization did not confirm the encrypted face enrollment.');
          const current=await getOne('members',memberId);
          if(current?._pendingOp&&current._pendingOp!==op.id)
            throw Object.assign(Error('A concurrent member update is pending.'),{code:'CONFLICT'});
          const updated={...current,...reply.member,orgId:state.orgId};
          delete updated._pendingOp;delete updated.pendingEdit;delete updated.pendingFaceUpdate;delete updated.templateError;delete updated.syncIssue;
          await OrgDB.rawSave('members',updated);await OrgDB.rawDelete('outbox',op.id);
          if(usedGenericSubmit)message='Member update confirmed through the compatible organization submit API.';
        }else if(op.type==='memberDeletes'){
          const action=actor.role==='admin'?'adminMemberDelete':'memberUserDelete';
          const reply=await TIPONAPI.call({action,memberId:op.value.memberId,baseRev:Number(op.baseRev)||0});
          if(!reply.member?.deleted||String(reply.member.id)!==String(op.value.memberId))throw Error('Server did not confirm member deletion.');
          const current=await getOne('members',op.value.memberId);
          if(current){const deleted={...current,...reply.member,orgId:state.orgId,deleted:true,active:false,template:null,faceEnrollmentStatus:'deleted'};delete deleted.descriptors;delete deleted._pendingOp;delete deleted.pendingDelete;await OrgDB.rawSave('members',deleted);}
          await OrgDB.rawDelete('outbox',op.id);
        }else if(op.type==='siteDeletes'){
          const site=op.value.site;
          const reply=await TIPONAPI.call({action:'submit',operations:[{id:op.id,type:'sites',value:site,baseRev:Number(op.baseRev)||0}],events:[]});
          const issue=(reply.operationErrors||[]).find(item=>String(item.id)===String(op.id));
          if(issue)throw Object.assign(Error(issue.error||'Work Location deletion was rejected.'),{code:issue.code||'SERVER'});
          if(!(reply.ackOps||[]).includes(op.id))throw Error('Server did not confirm Work Location deletion.');
          const receipt=(reply.receipts||[]).find(x=>x.type==='sites'&&x.id===op.value.siteId);
          if(!receipt||Number(receipt.rev)!==Number(op.baseRev||0)+1)throw Error('Server returned an incomplete Work Location deletion receipt.');
          const current=await getOne('sites',op.value.siteId);
          if(current){const deleted={...current,deleted:true,rev:Number(receipt?.rev)||Number(current.rev||0)+1};delete deleted._pendingOp;delete deleted.pendingDelete;delete deleted.syncIssue;await OrgDB.rawSave('sites',deleted);}
          await OrgDB.rawDelete('outbox',op.id);
        }else if(op.type==='platformChanges'){
          if(actor.role!=='admin')throw Object.assign(Error('Only an Administrator can update the Business Platform directory.'),{code:'FORBIDDEN'});
          const value=op.value||{},code=String(value.code||value.abbreviation||'').trim();
          const key=TIPONOrgCore.platformKey;
          const readDirectory=async()=>{
            const response=await TIPONAPI.raw({action:'platforms'});
            const details=['businessPlatformRecords','businessPlatformDetails','platformRecords'].map(name=>response?.[name]).find(Array.isArray);
            if(!Array.isArray(response?.businessPlatforms)||!Array.isArray(details))
              throw Object.assign(Error('The central backend did not return an authoritative Business Platform directory.'),{code:'ACTION'});
            await TIPONPlatforms.accept(response.businessPlatforms,details);
            const exists=response.businessPlatforms.some(item=>key(typeof item==='string'?item:item?.code||item?.name||'')===key(code));
            const record=TIPONPlatforms.records().find(item=>key(item.code)===key(code));
            return {exists,record,coopSupported:response.businessPlatformCooperativeSupported===true};
          };
          let remote=await readDirectory();
          const confirmed=()=>value.action==='delete'? !remote.exists:
            remote.exists&&key(remote.record?.name)===key(value.name)&&
            (!value.coop||(remote.record?.coops||[]).some(coop=>key(coop)===key(value.coop)));
          if(!confirmed()){
            if(value.coop&&!remote.coopSupported)
              throw Object.assign(Error('The private Apps Script must be upgraded to store Business Platform Cooperative assignments; change is not centrally confirmed.'),{code:'BACKEND_REQUIRED'});
            let payload;
            if(value.action==='add')payload={action:'platformAdd',name:value.name,abbreviation:code,coop:value.coop};
            else if(value.action==='update')payload={action:'platformUpdate',originalName:value.originalName,name:value.name,abbreviation:code,coop:value.coop};
            else if(value.action==='delete')payload={action:'platformDelete',name:code};
            else throw Object.assign(Error('Invalid pending Business Platform action.'),{code:'VALIDATION'});
            await TIPONAPI.call(payload);
            remote=await readDirectory();
            if(!confirmed())throw Error('The central organization did not confirm the requested Business Platform change.');
          }
          await OrgDB.rawDelete('outbox',op.id);
          TIPONPlatforms.markSynced(code);
        }else if(op.type==='attendanceCorrections'){
          const ids=op.value.eventIds||[],eventsForCorrection=await Promise.all(ids.map(id=>getOne('punches',id)));
          // Older queued edits may omit memberId; recover it only from their own ledger events.
          const memberId=String(op.value.memberId??eventsForCorrection[0]?.memberId??'');
          if(!memberId||eventsForCorrection.some(p=>p&&(String(p.memberId)!==memberId||String(p.sessionId||p.id)!==String(op.value.sessionId))))
            throw Object.assign(Error('Attendance records contain conflicting member or session IDs.'),{code:'MEMBER_MISMATCH'});
          const syntheticId='attendance-correction-out:'+String(op.value.sessionId);
          const existingSynthetic=await getOne('punches',syntheticId);
          if(op.everSent&&correctionAcknowledged(op,eventsForCorrection,existingSynthetic)){
            await confirmCorrection(op,eventsForCorrection);continue;
          }
          if(!eventsForCorrection.length||eventsForCorrection.some(p=>!p||!p.cloudAck||p.requiresSessionResolution))continue;
          // Persist the sent marker before making an ambiguous network request.
          // The next poll can safely recognize a commit even if its reply is lost.
          if(!op.everSent){op.everSent=true;await OrgDB.rawSave('outbox',op);}
          const reply=await TIPONAPI.call({action:'attendanceCorrect',sessionId:op.value.sessionId,memberId,
            baseRev:Number(op.baseRev)||0,changes:op.value.changes||{},delete:!!op.value.delete,reason:op.value.reason});
          const correction=reply.correction;
          if(!correction||String(correction.sessionId)!==String(op.value.sessionId))throw Error('Server did not confirm attendance correction.');
          for(const eventId of ids){
            const p=await getOne('punches',eventId);if(!p)continue;
            if(correction.deleted)p.deleted=true;
            else{
              if(p.type==='IN'&&correction.timeIn)p.timestamp=correction.timeIn;
              if(p.type==='OUT'&&correction.timeOut)p.timestamp=correction.timeOut;
              p.deleted=false;
            }
            p.correctionRev=Number(correction.rev)||0;delete p.pendingCorrection;delete p.syncError;delete p.reviewStatus;
            await OrgDB.rawSave('punches',p);
          }
          if(correction.deleted){
            if(existingSynthetic){existingSynthetic.deleted=true;existingSynthetic.correctionRev=Number(correction.rev)||0;await OrgDB.rawSave('punches',existingSynthetic);}
          }else if(correction.createdOut&&correction.timeOut){
            const source=eventsForCorrection.find(p=>p&&p.type==='IN');
            if(!source)throw Error('The organization confirmed a Time Out correction without its original Time In.');
            const synthetic={...source,id:syntheticId,sessionId:String(op.value.sessionId),type:'OUT',
              timestamp:correction.timeOut,day:TIPONOrgCore.phDay(correction.timeOut),
              recordedById:correction.actorId||state.user.id,performedBy:correction.actorId||state.user.username||state.user.name,
              source:'attendance-correction',cloudAck:true,requiresSessionResolution:false,
              correctionRev:Number(correction.rev)||0,deleted:false};
            delete synthetic.pendingCorrection;delete synthetic.syncError;delete synthetic.reviewStatus;
            await OrgDB.rawSave('punches',synthetic);
          }else if(existingSynthetic){
            existingSynthetic.deleted=true;existingSynthetic.correctionRev=Number(correction.rev)||0;await OrgDB.rawSave('punches',existingSynthetic);
          }
          await OrgDB.rawDelete('outbox',op.id);
        }
      }catch(error){
        if(op.type==='attendanceCorrections'&&String(error?.code||'').toUpperCase()==='CONFLICT'){
          try{
            await pull();
            const originalEvents=await Promise.all((op.value.eventIds||[]).map(id=>getOne('punches',id)));
            const synthetic=await getOne('punches','attendance-correction-out:'+String(op.value.sessionId));
            if(correctionAcknowledged(op,originalEvents,synthetic)){
              await confirmCorrection(op,originalEvents);continue;
            }
          }catch(reconcileError){console.warn('Attendance correction reconciliation deferred:',reconcileError);}
        }
        await failSpecial(op,error);
      }
    }
    }
    await sendSpecial(special.filter(op=>op.type==='attendanceCorrections'));
    if(events.length)await send([],events);
    await sendSpecial(special.filter(op=>op.type!=='attendanceCorrections'));
    if(operations.length)await send(operations,[]);
  }
  function catalogId(){
    const scope=encodeURIComponent(String(state.user.coop||''))+':'+encodeURIComponent(TIPONOrgCore.platformKey(state.user.platform));
    return 'tp5-catalog:'+state.orgId+':'+state.user.id+':'+state.user.role+':v5.5.109-paygroups:'+String(state.user.version||1)+':'+scope+':'+(state.user.siteIds||[]).join(',');
  }
  async function pullCatalog(version){
    const cfgId=catalogId();
    const known=await getOne('meta',cfgId);
    const [localMembers,localSites,outbox,localMeta]=await Promise.all([getAll('members'),getAll('sites'),getAll('outbox'),getAll('meta')]);
    const scoped=localMembers.filter(m=>m.orgId===state.orgId&&TIPONOrgCore.inScope(state.user,m));
    const scopedSites=localSites.filter(s=>s.orgId===state.orgId&&TIPONOrgCore.inScope(state.user,s));
    const scopedPaygroups=localMeta.filter(x=>String(x.id||'').indexOf('tp5-paygroup:')===0&&x.orgId===state.orgId);
    const faceCount=scoped.filter(m=>!m.deleted&&m.active!==false&&m.template).length;
    const pendingSites=outbox.some(op=>op.orgId===state.orgId&&op.ownerId===state.user.id&&op.type==='sites'&&!['NEEDS_REVIEW','FORBIDDEN','CONFLICT'].includes(op.errorCode));
    const lastFull=Number(known?.refreshedAt)||0;
    const ttl=(state.page==='sites'||state.page==='adminSites')?10000:30000;
    const stillFresh=lastFull>0&&Date.now()>=lastFull&&Date.now()-lastFull<ttl;
    // Member counts alone cannot prove that all Work Locations were loaded.
    // Reconcile real site IDs/count and periodically download the *scoped*
    // authoritative snapshot, even if an older backend has a stale version.
    if(!forceCatalogRefresh&&!pendingSites&&known?.complete===true&&
       known.version===version&&Number.isInteger(known.memberCount)&&
       known.memberCount===scoped.length&&
       Number.isInteger(known.siteCount)&&known.siteCount===scopedSites.length&&
       faceCount>=Number(known.enrolledCount||0)&&Number.isInteger(known.paygroupCount)&&known.paygroupCount===scopedPaygroups.length&&stillFresh)return;
    let cursor=0,startVersion=null,pages=0,memberCount=0,enrolledCount=0;
    const seen={members:new Set(),sites:new Set(),paygroups:new Set()};
    const receivedPaygroups=[];let hasPaygroupSnapshot=false,backendPaygroupSupport=false;
    do{
      const response=await TIPONAPI.call({action:'catalog',cursor});if(startVersion===null)startVersion=response.catalogVersion;
      if(response.catalogVersion!==startVersion)throw Error('Directory changed during download. Retrying a consistent snapshot.');
      if(Array.isArray(response.paygroups)){hasPaygroupSnapshot=true;receivedPaygroups.push(...response.paygroups);}
      if(response.paygroupDirectorySupported===true)backendPaygroupSupport=true;
      if(response.businessPlatforms?.length)await TIPONPlatforms.accept(response.businessPlatforms,
        response.businessPlatformRecords||response.businessPlatformDetails||response.platformRecords||null);
      for(const type of ['sites','members','schedules'])for(const entity of response[type]||[]){
        // Never cache out-of-scope records, even if a server mistakenly sends
        // them in a catalog response. Admin/User/kiosk scopes remain enforced.
        if((type==='sites'||type==='members')&&!TIPONOrgCore.inScope(state.user,entity))continue;
        if(type==='members'||type==='sites')seen[type].add(entity.id);
        if(type==='members'){
          memberCount++;
          if(!entity.deleted&&entity.active!==false&&entity.template)enrolledCount++;
        }
        const old=await getOne(type,entity.id);
        if(old?._pendingOp){
          // A previous submit may have reached the server but its browser
          // acknowledgement was lost. Verify an exact remote site match,
          // including revision, before clearing that local pending flag.
          if(type==='members'){
            const op=await getOne('outbox',old._pendingOp);
            const expected=op?.type==='members'?op.value:null;
            const sameFields=expected&&['name','memberNumber','coop','platform','consentAt'].every(k=>String(entity[k]||'')===String(expected[k]||''))&&
              JSON.stringify((entity.paygroupIds||[]).map(String).sort())===JSON.stringify((expected.paygroupIds||[]).map(String).sort());
            const sites=m=>(m.siteIds||[m.siteId].filter(Boolean)).map(String).sort().join('|');
            if(op?.everSent&&sameFields&&Number(entity.rev)>Number(op.baseRev||0)&&
               sites(entity)===sites(expected)&&entity.template?.data===expected.template?.data&&
               entity.template?.iv===expected.template?.iv&&entity.template?.data){
              await OrgDB.rawSave('members',{...entity,orgId:state.orgId});
              await OrgDB.rawDelete('outbox',op.id);
            }
          }
          if(type==='sites'){
            const op=await getOne('outbox',old._pendingOp);
            const same=(a,b)=>String(a??'').trim().normalize('NFKC')===String(b??'').trim().normalize('NFKC');
            const fields=['name','coop','platform','address'];
            const sameFields=fields.every(k=>same(entity[k],op?.value?.[k]));
            const sameCoords=['lat','lng'].every(k=>Math.abs(Number(entity[k])-Number(op?.value?.[k]))<.0000001);
            const sameRadius=Number(entity.radius||150)===Number(op?.value?.radius||150);
            const samePaygroups=JSON.stringify((entity.paygroupIds||[]).map(String).sort())===JSON.stringify((op?.value?.paygroupIds||[]).map(String).sort());
            if(op?.everSent&&Number(entity.rev)>Number(op.baseRev||0)&&sameFields&&sameCoords&&sameRadius&&samePaygroups){
              await OrgDB.rawSave('sites',{...entity,orgId:state.orgId});
              await OrgDB.rawDelete('outbox',op.id);
            }
          }
          continue;
        }
        const value={...entity,orgId:state.orgId};
        if(type==='members'&&entity.template){await TIPONAuth.unseal(entity.template,TIPONAuth.current().faceKey,'member:'+entity.id);delete value.descriptors;}
        await OrgDB.rawSave(type,value);
      }
      cursor=response.nextCursor;pages++;setText('syncLastState','Downloading approved directory: '+Math.min(pages*50,response.total)+' / '+response.total+' members.');
      if(stopped||document.hidden)throw Error('Directory download paused. Keep the app open to finish.');
    }while(cursor!==null&&pages<500);
    if(cursor!==null)throw Error('Directory is too large for one download; contact the system owner.');
    if(!hasPaygroupSnapshot){
      try{const directory=await TIPONAPI.call({action:'paygroups'});if(Array.isArray(directory.paygroups)){hasPaygroupSnapshot=true;receivedPaygroups.push(...directory.paygroups);backendPaygroupSupport=directory.paygroupDirectorySupported!==false;}}
      catch(error){console.warn('Paygroup directory is not available from the central backend:',error?.message||error);}
    }
    if(hasPaygroupSnapshot){
      for(const pg of receivedPaygroups){
        const inScope=state.user.role==='admin'||(state.user.role==='registrar'&&TIPONOrgCore.inScope(state.user,pg))||
          (state.user.role==='kiosk'&&(pg.siteIds||[]).some(id=>(state.user.siteIds||[]).map(String).includes(String(id))));
        if(!inScope)continue;
        const id=String(pg.id||'');if(!id)continue;seen.paygroups.add(id);
        await OrgDB.rawSave('meta',{...pg,id:'tp5-paygroup:'+id,orgId:state.orgId});
      }
      const metaRows=await getAll('meta');
      for(const item of metaRows){
        if(item.orgId===state.orgId&&String(item.id||'').indexOf('tp5-paygroup:')===0&&!seen.paygroups.has(String(item.id).slice('tp5-paygroup:'.length)))
          await OrgDB.rawDelete('meta',item.id);
      }
      await OrgDB.rawSave('meta',{id:'tp5-paygroup-directory-status',orgId:state.orgId,supported:backendPaygroupSupport||receivedPaygroups.length>=0,refreshedAt:Date.now()});
      state.paygroupBackendReady=backendPaygroupSupport||receivedPaygroups.length>=0;
    }
    // A full successful server snapshot is authoritative. Purge locally cached
    // records that were deleted or moved outside this account's new MPC/BP/GPS
    // scope, except unsynced local operations. Never modify attendance punches.
    for(const type of ['members','sites']){
      const local=await getAll(type);
      for(const item of local){
        if(item.orgId===state.orgId&&!item._pendingOp&&!seen[type].has(item.id))
          await OrgDB.rawDelete(type,item.id);
      }
    }
    await OrgDB.rawSave('meta',{id:cfgId,version:startVersion,memberCount,enrolledCount,
      siteCount:seen.sites.size,paygroupCount:seen.paygroups.size,refreshedAt:Date.now(),complete:true,orgId:state.orgId});
    forceCatalogRefresh=false;
  }
  function cursorId(){
    // Changing the approved Cooperative/BP must replay the ledger for the new scope.
    // Reusing the previous cursor skips records already passed under the old scope.
    const scope=encodeURIComponent(String(state.user.coop||''))+':'+encodeURIComponent(TIPONOrgCore.platformKey(state.user.platform));
    return 'tp5-events:'+state.orgId+':'+state.user.id+':'+state.user.role+':v5.5.100-scoped-ledger:'+String(state.user.version||1)+':'+scope+':'+[...(state.user.siteIds||[])].map(String).sort().join(',');
  }
  async function pull({initialResult=null,refreshCatalog=true,updateState=!!initialResult}={}){
    const id=cursorId();let saved=await getOne('meta',id),cursor=saved?.cursor||0,eventVersion=saved?.eventVersion;
    if(eventVersion===undefined&&cursor>0)cursor=0;
    let complete=false,firstResult=initialResult;
    const liveEvents=updateState?new Map((state.punches||[]).map(p=>[String(p.id),p])):null;
    for(let pages=0;pages<50;pages++){
      const r=firstResult||await TIPONAPI.call({action:'poll',cursor});
      firstResult=null;
      if(!r||!Array.isArray(r.events))throw Error('Central attendance response is invalid.');
      eventVersionSupported=Object.prototype.hasOwnProperty.call(r,'eventVersion')&&Number.isFinite(Number(r.eventVersion));
      const remoteVersion=Number(r.eventVersion||0);
      if(eventVersion!==undefined&&Number(eventVersion)!==remoteVersion&&cursor!==0){
        cursor=0;eventVersion=remoteVersion;
        await OrgDB.rawSave('meta',{id,cursor,eventVersion,orgId:state.orgId});
        continue;
      }
      eventVersion=remoteVersion;
      for(const event of r.events){
        const old=await getOne('punches',event.id),merged={...old,...event,orgId:state.orgId,cloudAck:true};
        if(event.sessionId&&event.type==='OUT')delete merged.requiresSessionResolution;
        delete merged.reviewStatus;delete merged.syncError;
        if(event.correctionRev!==undefined)delete merged.pendingCorrection;
        await OrgDB.rawSave('punches',merged);
        if(liveEvents)liveEvents.set(String(event.id),merged);
      }
      cursor=r.cursor;await OrgDB.rawSave('meta',{id,cursor,eventVersion,orgId:state.orgId});
      state.devices=r.devices||state.devices||[];await OrgDB.rawSave('meta',{id:'tp5-deviceSnapshot',devices:state.devices,orgId:state.orgId});
      if(refreshCatalog)await pullCatalog(r.catalogVersion);
      if(!r.more){complete=true;break;}
      if(document.hidden||stopped)break;
    }
    if(!complete)throw Object.assign(Error('Attendance ledger could not be fully synchronized. Keep this terminal open and retry before recording attendance.'),{code:'SYNC_INCOMPLETE'});
    if(liveEvents)state.punches=[...liveEvents.values()].sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp));
  }
  async function checkAttendance(memberId=''){
    const memberKey=String(memberId||'');
    const pendingMemberPunch=state.punches.some(p=>p.orgId===state.orgId&&
      String(p.deviceId)===String(state.deviceId)&&(!memberKey||String(p.memberId)===memberKey)&&
      !p.cloudAck&&!p.reviewStatus);
    const pendingOperations=(cachedOutbox||[]).some(op=>op&&op.orgId===state.orgId&&
      op.ownerId===state.user?.id&&!['NEEDS_REVIEW','CONFLICT','FORBIDDEN','NOT_FOUND'].includes(String(op.errorCode||'').toUpperCase()));
    if(activeRun||stopped||!state.user||!navigator.onLine||forceCatalogRefresh||pendingOperations||pendingMemberPunch)return run();
    const ledgerKey=cursorId(),directoryKey=catalogId();
    const [ledger,directory]=await Promise.all([getOne('meta',ledgerKey),getOne('meta',directoryKey)]);
    if(activeRun||!directory?.complete||ledger?.eventVersion==null||directory.version==null||
       !(Date.now()-directory.refreshedAt>=0&&Date.now()-directory.refreshedAt<30000))return run();
    await TIPONAuth.ensureOnline();
    const result=await TIPONAPI.call({action:'poll',cursor:ledger.cursor});
    if(!state.user||ledgerKey!==cursorId())throw Error('Attendance account changed during verification.');
    if(!Array.isArray(result.events)||!Number.isFinite(Number(result.eventVersion))||
       result.catalogVersion!==directory.version)return run();
    const remoteVersion=Number(result.eventVersion),savedVersion=Number(ledger.eventVersion);
    if(!result.more&&result.events.length===0&&result.cursor===ledger.cursor&&remoteVersion===savedVersion)
      return {ok:true,readOk:true};
    const correctionReplay=remoteVersion!==savedVersion;
    await pull({initialResult:result,refreshCatalog:false,updateState:!correctionReplay});
    if(correctionReplay)await loadCollections();
    return {ok:true,readOk:true,attendanceUpdated:true};
  }
  async function recoverUnsupportedMetadataEdits(caps){
    if(!caps.memberTransferUpdate&&!caps.memberWorkScheduleUpdate)return;
    const queued=await getAll('outbox');
    for(const op of queued){
      if(op.orgId!==state.orgId||op.ownerId!==state.user.id||op.type!=='memberEdits')continue;
      const scheduleOnly=op.value?.mode==='weeklySchedule';
      if(scheduleOnly?!caps.memberWorkScheduleUpdate:!caps.memberTransferUpdate)continue;
      if(!/unknown action|unsupported action|not implemented|tp5(?:AdminMemberUpdateV2_|MemberWorkScheduleUpdateV2_|UserMemberTransferUpdateV2_|UserMemberLocationUpdate_) is not defined/i.test(op.error||''))continue;
      delete op.error;delete op.errorCode;delete op.nextRetryAt;op.everSent=false;
      await OrgDB.rawSave('outbox',op);
    }
  }
  async function runCycle(){
    if(stopped||busy||!state.user||document.hidden){schedule();return {ok:false,error:'The app is busy, signed out, or in a hidden browser tab.'};}
    if(!navigator.onLine){message='Offline: saved locally. Automatic sync resumes when internet is available and this app is open.';render();schedule();return {ok:false,error:message};}
    busy=true;message='Connecting to organization database...';render();
    let result={ok:false,error:'Synchronization did not complete.'};
    try{
      await TIPONAuth.ensureOnline();
      if(!recoveredCompatibleOperations&&Date.now()>=nextCapabilityCheckAt){
       nextCapabilityCheckAt=Date.now()+60000;
       try{
        const caps=await TIPONAPI.raw({action:'memberLocationCapabilities'});
        await recoverUnsupportedMetadataEdits(caps);
        if(caps.memberFaceUpdate&&caps.memberTransferUpdate){
         const oldOps=await getAll('outbox');
         for(const op of oldOps.filter(o=>o.orgId===state.orgId&&o.ownerId===state.user.id&&['memberFaceUpdates','memberEdits'].includes(o.type)&&/unknown action|unsupported action|not implemented/i.test(o.error||''))){delete op.error;delete op.errorCode;op.everSent=false;await OrgDB.rawSave('outbox',op);}
         recoveredCompatibleOperations=true;
        }
       }catch(error){console.warn('Backend capability check:',error.message);}
      }
       await loadCollections();
       await recoverAccurateGpsReviews();
       let uploadFailure=null;
       try{await reconcileLegacyAdminDeletes();await flush();}
       catch(error){
         // A rejected site/member operation must not prevent polling already
         // accepted attendance from other authorized devices. Preserve the error.
         if(['AUTH','ACCOUNT','DEVICE_DISABLED'].includes(String(error?.code||'')))throw error;
         uploadFailure=error;
       }
       await pull();await reconcileConfirmedCorrections();await loadCollections();
       if(uploadFailure)console.warn('Upload needs review; central attendance read succeeded:',uploadFailure);
      lastSync=TIPONCore.phStamp(new Date().toISOString());
      await OrgDB.rawSave('meta',{id:syncStampId(),value:lastSync,orgId:state.orgId,accountId:state.user.id});
      cachedOutbox=await getAll('outbox');
      const queue=localQueue();
      message=uploadFailure?'Central attendance received; upload will retry: '+String(uploadFailure.message||uploadFailure).slice(0,180):
        queue.needsReview?'Central data updated; '+queue.needsReview+' local change(s) need review. '+queue.firstProblem:
        queue.queued?'Central data updated; '+queue.queued+' local change(s) remain queued for automatic sync.':
        'Central attendance updated.';
      attempt=uploadFailure||queue.retrying?Math.min(attempt+1,4):0;
      result={ok:!uploadFailure,pending:queue.total,details:queue,
        error:uploadFailure?String(uploadFailure.message||uploadFailure):undefined,readOk:true};
      const remainingSites=cachedOutbox.filter(op=>op.orgId===state.orgId&&
        op.ownerId===state.user?.id&&op.type==='sites'&&
        !['NEEDS_REVIEW','FORBIDDEN','CONFLICT'].includes(op.errorCode));
      siteFastRetry=remainingSites.length?siteFastRetry+1:0;
      if(state.page==='terminalLogs')renderTerminalLogs();if(state.page==='dashboard')renderDashboard();if(state.page==='records')renderRecords();if(state.page==='members')renderMembers();if(state.page==='adminSites')window.TIPONAdminSites?.render();if(state.page==='accounts'&&isAdmin())await OrgUI.renderAccounts();if(state.page==='sites')renderSites();if(state.page==='scanner'){renderTerminal();renderTerminalLogs();const ready=state.members.filter(m=>m.active!==false&&!m.deleted&&m.descriptors?.length>=3).length;if(ready&&!state.scanBusy)updateScanResult('Member directory ready',ready+' enrolled face template(s) loaded on this terminal. Face matches are checked against assigned office GPS.','success');}TIPONPlatforms.render();
    }catch(e){siteFastRetry=0;message=e.message;attempt=Math.min(attempt+1,4);if(['AUTH','ACCOUNT','DEVICE_DISABLED'].includes(e.code))message+=' Sign out and sign in online.';result={ok:false,error:message,code:e.code||'SYNC'};}
    finally{if(!result.readOk)try{cachedOutbox=await getAll('outbox');}catch(_){}busy=false;render();schedule();}
    return result;
  }
  // A concurrent timer/manual caller receives the same pending cycle.
  function run(){
    if(activeRun)return activeRun;
    const job=runCycle();activeRun=job;
    const clear=()=>{if(activeRun===job)activeRun=null;};
    job.then(clear,clear);
    return job;
  }
  // An Admin edit can be queued during an existing poll. Finish that poll,
  // then explicitly submit the NEW operation rather than returning BUSY.
  async function refreshDirectory(){
    if(!navigator.onLine)throw Error('Connect to the internet to refresh Work Locations.');
    forceCatalogRefresh=true;
    if(document.hidden){
      // A mutation may already be confirmed by Apps Script while this tab is
      // backgrounded. Defer only the directory read; refresh immediately when
      // the user returns instead of showing a false save failure.
      return {ok:true,readOk:true,deferred:true};
    }
    await waitUntilIdle();
    return run();
  }
  async function submitPendingNow(operationId=''){
    const preceding=activeRun;
    if(preceding){try{await preceding;}catch(_){}}
    priorityOperationId=String(operationId||'');
    return run();
  }
  async function retryAttendanceCorrection(operationId){
    await waitUntilIdle();
    const op=await getOne('outbox',String(operationId||''));
    if(!op||op.type!=='attendanceCorrections'||op.orgId!==state.orgId||op.ownerId!==state.user?.id)
      return run();
    const error=String(op.error||'');
    const isConflict=op.errorCode==='NEEDS_REVIEW'&&/conflict|revision/i.test(error);
    const retryable=['NETWORK','TIMEOUT','GATEWAY_OFFLINE','BUSY','RATE_LIMIT','SERVER','DEPENDENCY'].includes(String(op.errorCode||'').toUpperCase());
    if(op.errorCode==='NEEDS_REVIEW'&&!isConflict)
      return {ok:false,error:error||'The server rejected this earlier attendance edit. Review the Attendance Logs before editing again.',readOk:true};
    if(retryable||isConflict||!op.errorCode){
      delete op.error;delete op.errorCode;delete op.nextRetryAt;
      await OrgDB.rawSave('outbox',op);
    }
    return run();
  }
  async function init(){
    attach('syncNow','click',kick);attach('syncRecordsNow','click',kick);
    window.addEventListener('online',resumeSync);window.addEventListener('offline',render);document.addEventListener('visibilitychange',()=>{if(!document.hidden){attempt=0;forceCatalogRefresh=true;kick();}});
    navigator.serviceWorker?.addEventListener('message',event=>{if(event.data?.type==='TIPON_SYNC_REQUEST')kick(false);});render();
  }
  async function recoverAttendance(){
   if(!state.user||!state.orgId)throw Error('Sign in before recovering attendance.');
   if(!navigator.onLine)throw Error('Internet is required to recover the central attendance ledger.');
   await waitUntilIdle();
   const id=cursorId(),prior=await getOne('meta',id);
   // Reset server read cursor only; never clear saved punches, biometric data, or outbox.
   await OrgDB.rawSave('meta',{...prior,id,cursor:0,eventVersion:undefined,orgId:state.orgId});
   return run();
  }
  return {init,start,stop,kick,render,run,checkAttendance,refreshDirectory,submitPendingNow,retryAttendanceCorrection,recoverAttendance,pauseSite,waitUntilIdle,isBusy:()=>busy,lastSuccessfulSync:()=>lastSync};
})();
