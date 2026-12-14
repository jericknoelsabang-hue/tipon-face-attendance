/* TIPON Face Attendance — Offline-first pilot PWA.
 * This is an independent app, not the original chatgpt.site deployment.
 * Local face matching with encrypted template synchronization in v5; NOT tamper-proof payroll security.
 */
'use strict';
const $ = (id) => document.getElementById(id);
const FACE_SCRIPT = 'https://cdn.jsdelivr.net/npm/face-api.js@0.22.2/dist/face-api.min.js';
const MODEL_ROOT = 'https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@0.22.2/weights';
const MODEL_FILES = [
  'tiny_face_detector_model-weights_manifest.json','tiny_face_detector_model-shard1',
  'face_landmark_68_tiny_model-weights_manifest.json','face_landmark_68_tiny_model-shard1',
  'face_recognition_model-weights_manifest.json','face_recognition_model-shard1','face_recognition_model-shard2'
];
const OFFLINE_ASSETS = [FACE_SCRIPT, ...MODEL_FILES.map((f)=>`${MODEL_ROOT}/${f}`)];
const REMOTE_CACHE = 'tipon-face-remote-v1';
const DB_NAME='tipon-face-local-v1';
// Keep the original IndexedDB untouched when a new, independently
// authenticated organization signs in at the same GitHub Pages URL.
const TP5_ACTIVE_DB_KEY='tp5-active-organization-database-v1';
function currentOrganizationDatabaseName(){
  let candidate='';
  try{candidate=String(localStorage.getItem(TP5_ACTIVE_DB_KEY)||'');}catch{}
  return /^tipon-face-local-v1-org-[a-f0-9]{32}$/.test(candidate)?candidate:DB_NAME;
}
const DB_STORE=['users','members','sites','punches','meta','outbox','offices','schedules'];
// Keep client matching aligned with Apps Script's strict faceDistance < 0.47
// acceptance rule so a locally "recognized" face is never silently rejected.
// More conservative than the backend maximum of 0.47.
const MATCH_LIMIT=.40;
const FACE_REFERENCE_SUPPORT_LIMIT=.44;
const FACE_SECOND_BROAD_LIMIT=.50;
const FACE_TEMPLATE_COLLISION_LIMIT=.50;
const AMBIGUITY_GAP=.08;
const FACE_CONFIRM_FRAMES=3;
const SCAN_DELAY_MS=320;
const COOLDOWN_MS=90000;
const GPS_MIN_RADIUS=20;
const GPS_MAX_ACCURACY=80;
const GPS_ABSOLUTE_MAX_ACCURACY=200;
function gpsAccuracyLimit(radius){
 const meters=Number(radius)||150;
 const baseline=Math.min(GPS_MAX_ACCURACY,Math.max(30,meters));
 return Math.min(GPS_ABSOLUTE_MAX_ACCURACY,Math.max(baseline,meters*.4));
}
const PH_TIMEZONE='Asia/Manila';
let db;
const state={ user:null, page:'dashboard', members:[], sites:[], paygroups:[], paygroupBackendReady:false, users:[], punches:[], facePromise:null, modelReady:false,
  scanStream:null, scanTimer:null, scanMode:'in', scanning:false, scanBusy:false, scanCandidate:null,
  scanCandidateCount:0, scanCandidateEvidence:[], scanArmed:true, scanAbsentCount:0, scanRetryAt:0, scanRetryCount:0, lastRecognized:null, lastGPS:null,
  enrollStream:null, enrollTimer:null, enrollActive:false, gpsWatchId:null, pendingDescriptors:[], editMember:null, editSite:null,
  installPrompt:null, offlineReady:false, offlineFoundationReady:false, confirmResolver:null, deviceId:null, offices:[], memberPage:1, attendancePage:1 };

function uuid(){return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;}
function esc(v){return String(v??'').replace(/[&<>"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function roleName(role){return {admin:'Administrator',registrar:'User',kiosk:'Physical Kiosk',supervisor:'Member Supervisor',processor:'Processor'}[role]||'Staff';}
function initial(name){return String(name??'?').trim().slice(0,1).toUpperCase()||'?';}
function pad(v){return String(v).padStart(2,'0');}
function todayPH(value=new Date()){
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:PH_TIMEZONE,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(value).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function displayTime(value){return new Date(value).toLocaleTimeString('en-PH',{timeZone:PH_TIMEZONE,hour:'2-digit',minute:'2-digit',hour12:true});}
function displayDate(value){return new Date(value).toLocaleDateString('en-PH',{timeZone:PH_TIMEZONE,month:'short',day:'numeric',year:'numeric'});}
function displayStamp(value){return `${displayDate(value)} · ${displayTime(value)}`;}
function distanceM(a,b,c,d){const R=6371000,rad=Math.PI/180,dl=(c-a)*rad,dn=(d-b)*rad,h=Math.sin(dl/2)**2+Math.cos(a*rad)*Math.cos(c*rad)*Math.sin(dn/2)**2;return 2*R*Math.asin(Math.min(1,Math.sqrt(h)));}
function canEdit(){return state.user?.role==='registrar'&&window.TIPONAuth?.current()?.offlineUntil>Date.now();}
function isAdmin(){return state.user?.role==='admin';}
// A screen role alone is insufficient: the current authenticated lease must
// match the displayed account. Enrollment uses canEdit(), not this guard.
function hasTerminalSession(){
 const session=window.TIPONAuth?.current(),u=state.user;
 return !!session&&TIPONOrgCore.canUseTerminal(u)&&
   session.account?.id===u.id&&session.account?.role===u.role&&
   session.orgId===state.orgId&&Number(session.offlineUntil)>Date.now();
}
function prettyMeter(m){return m<1000?`${Math.round(m)} m`:`${(m/1000).toFixed(2)} km`;}
function safeFilename(v){return String(v).replace(/[^A-Za-z0-9_-]/g,'_');}
function setText(id,text){if($(id))$(id).textContent=text;}
function showToast(message,level='info',ms=5200){const e=document.createElement('div');e.className=`toast ${level}`;e.textContent=message;while($('toastStack').children.length>=3)$('toastStack').firstElementChild.remove();$('toastStack').append(e);setTimeout(()=>e.remove(),ms);}
function toastError(err,prefix='Error'){console.error(prefix,err);showToast(`${prefix}: ${err?.message||String(err)}`,'error',8500);}
function downloadBlob(name,blob){const a=document.createElement('a');const u=URL.createObjectURL(blob);a.href=u;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),15000);}
function pageIcon(name){return `<svg class="icon"><use href="#i-${name}"/></svg>`;}
function attach(id,event,fn){const el=$(id);if(el)el.addEventListener(event,fn);}
async function waitForCameraFrame(video,timeoutMs=8000){
 const started=Date.now();
 while(Date.now()-started<timeoutMs){
  if(video.readyState>=2&&video.videoWidth>0&&video.videoHeight>0)return;
  await new Promise(resolve=>setTimeout(resolve,120));
 }
 throw Error('Camera opened but no video frame arrived. Select another available camera, close other camera apps, and retry.');
}

function openDB(name=currentOrganizationDatabaseName()){return new Promise((resolve,reject)=>{
  const r=indexedDB.open(name,4);
  r.onupgradeneeded=()=>{const d=r.result,upgrade=r.transaction;for(const storeName of DB_STORE)if(!d.objectStoreNames.contains(storeName))d.createObjectStore(storeName,{keyPath:'id'});const punches=upgrade.objectStore('punches');if(!punches.indexNames.contains('timestamp'))punches.createIndex('timestamp','timestamp');if(!punches.indexNames.contains('memberId'))punches.createIndex('memberId','memberId');};
  r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result);};r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('Close every other TIPON tab/app window on this device, then reopen. Do not clear stored data.'));
});}
async function ensureOrganizationDatabase(orgId,{freshOnlineLogin=false}={}){
  const desired=String(orgId||'').trim();
  if(!desired)throw Error('The authenticated server did not identify an organization.');
  const bound=await getOne('meta','tp5-boundOrganization');
  if(!bound||bound.orgId===desired)return false;
  // Require a newly verified server login. Never switch storage merely from
  // a saved session, offline token, URL parameter or a stale cached account.
  if(!freshOnlineLogin||!navigator.onLine)
    throw Error('This device has records from another organization. Sign in online to open a separate secure local database; old records will be retained.');
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(desired)));
  const scopedName=DB_NAME+'-org-'+Array.from(digest.slice(0,16),x=>x.toString(16).padStart(2,'0')).join('');
  const previous=db;
  const next=await openDB(scopedName);
  db=next;
  try{
    const check=await getOne('meta','tp5-boundOrganization');
    if(check&&check.orgId!==desired)
      throw Error('The selected local database belongs to another organization. No records were changed.');
    if(!check)await saveOne('meta',{id:'tp5-boundOrganization',orgId:desired});
    await initializeLocal();
    // Do not clear, delete, migrate, or upload the previous organization's
    // IndexedDB outbox, face descriptors, or pending attendance events.
    localStorage.setItem(TP5_ACTIVE_DB_KEY,scopedName);
    state.members=[];state.sites=[];state.users=[];state.punches=[];state.offices=[];state.schedules=[];
    state.accounts=[];state.devices=[];state.reviews=[];state.lastGPS=null;
    previous.close();
    return true;
  }catch(error){
    db=previous;
    next.close();
    throw error;
  }
}
function getAll(store){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readonly');const request=tx.objectStore(store).getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}
function getOne(store,key){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readonly');const request=tx.objectStore(store).get(key);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}
function saveOne(store,data){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(data);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}
function deleteOne(store,key){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
function replaceDB(data){return new Promise((resolve,reject)=>{const tx=db.transaction(DB_STORE,'readwrite');for(const store of DB_STORE){const object=tx.objectStore(store);object.clear();for(const item of data[store]||[])object.put(item);}tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}
async function loadCollections(){const [members,sites,punches,users]=await Promise.all(['members','sites','punches','users'].map(getAll));Object.assign(state,{members,sites,punches:punches.sort((a,b)=>new Date(b.timestamp)-new Date(a.timestamp)),users});}

function b64(bytes){let output='';for(let i=0;i<bytes.length;i+=16384)output+=String.fromCharCode(...bytes.subarray(i,i+16384));return btoa(output);}
function fromB64(s){return Uint8Array.from(atob(s),(c)=>c.charCodeAt(0));}
async function deriveBytes(password,salt,iterations=190000,bits=256){
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
 return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations,hash:'SHA-256'},key,bits));
}




async function enterApp(options={}){
  if(typeof TIPONWorkspaceEnter!=='function')throw Error('Workspace module is unavailable. Reload the app files.');
  return TIPONWorkspaceEnter(options);
}
function applyRoles(){document.querySelectorAll('[data-roles]').forEach(el=>el.hidden=true);}
function refreshClock(){const now=new Date();setText('liveDateTime',now.toLocaleString('en-PH',{timeZone:PH_TIMEZONE,weekday:'short',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}));setText('bigDate',now.toLocaleDateString('en-PH',{timeZone:PH_TIMEZONE,weekday:'long',month:'short',day:'numeric',year:'numeric'}));const connected=navigator.onLine;setText('connectionText',connected?'Online / local storage':'Offline / local storage');setText('headerOnlineText',connected?'Network online':state.offlineReady?'Offline ready':'Offline / setup needed');$('onlineDot').className=`status-dot ${connected?'success':'offline'}`;$('headerOnlineDot').className=`status-dot ${connected?'success':'offline'}`;}

const pageNames={dashboard:'Dashboard',scanner:'Face Terminal',terminalLogs:'Attendance Logs',members:'Member List',sites:'Work Locations',paygroups:'Paygroup List',records:'Attendance Logs',settings:'Settings & Offline',adminSites:'Work Locations List'};
const sharedAttendanceFilters={from:'',to:'',coop:'',platform:'',site:''};
function readSharedAttendanceFilters(source='dashboard'){
 const ids=source==='logs'?['terminalLogFrom','terminalLogTo','terminalLogCoop','terminalLogPlatform','terminalLogSite']:source==='records'?['recordFrom','recordTo','','','recordSite']:['dashboardFrom','dashboardTo','dashboardCoop','',''];
 ids.forEach((id,i)=>{const el=$(id);if(el)sharedAttendanceFilters[['from','to','coop','platform','site'][i]]=el.value||'';});
 if(source==='dashboard'){sharedAttendanceFilters.platform='';sharedAttendanceFilters.site='';}
 return {...sharedAttendanceFilters};
}
function applySharedAttendanceFilters(source='dashboard',render=true){
 const f=readSharedAttendanceFilters(source);
 [['dashboardFrom','terminalLogFrom',f.from],['dashboardTo','terminalLogTo',f.to],['dashboardCoop','terminalLogCoop',f.coop],['','terminalLogSite',f.site]].forEach(([a,b,v])=>{if($(a))$(a).value=v;if($(b))$(b).value=v;});
 if($('terminalLogPlatform'))$('terminalLogPlatform').value=f.platform;
 if($('recordFrom'))$('recordFrom').value=f.from;if($('recordTo'))$('recordTo').value=f.to;if($('recordSite'))$('recordSite').value=f.site;
 if(render){state.attendancePage=1;renderDashboard();renderTerminalLogs();renderRecords();}
}
function resetSharedAttendanceFilters(render=true){
 Object.keys(sharedAttendanceFilters).forEach(k=>sharedAttendanceFilters[k]='');
 for(const id of ['dashboardFrom','dashboardTo','dashboardCoop','terminalLogFrom','terminalLogTo','terminalLogCoop','terminalLogPlatform','terminalLogSite','recordFrom','recordTo','recordSite'])if($(id))$(id).value='';
 applySharedAttendanceFilters('dashboard',render);
}

function validateAttendanceDateRange(fromId,toId,errorId,actionId=''){
 const fromField=$(fromId),toField=$(toId),error=$(errorId);
 if(!fromField||!toField)return true;
 const invalid=!!(fromField.value&&toField.value&&toField.value<fromField.value);
 toField.min=fromField.value||'';
 fromField.setAttribute('aria-invalid',String(invalid));
 toField.setAttribute('aria-invalid',String(invalid));
 if(error){error.hidden=!invalid;error.textContent=invalid?'To Date cannot be earlier than From Date. Select a valid date range to apply filters.':'';}
 if(actionId&&$(actionId))$(actionId).disabled=invalid;
 return !invalid;
}

async function showPage(page){
  if(!pageNames[page])return;
  if((page==='members'&&!canEdit()&&!isAdmin())||(page==='sites'&&!canEdit())||(page==='adminSites'&&!isAdmin()))return;
  
  if(state.page==='scanner'&&page!=='scanner')await stopScanner();
  state.page=page;
  try{if(state.user)sessionStorage.setItem('tipon-last-page:'+state.user.id,page);}catch{}
  document.querySelectorAll('.page').forEach(section=>section.hidden=section.id!==`page-${page}`);
  document.querySelectorAll('[data-page]').forEach(button=>button.classList.toggle('active',button.dataset.page===page));
  setText('crumbTitle',pageNames[page]);window.scrollTo({top:0,behavior:'instant'});
  if(page==='adminSites'){window.TIPONAdminSites?.render();}if(page==='dashboard'){applySharedAttendanceFilters('dashboard',false);renderDashboard();}if(page==='scanner'){renderTerminal();if(!state.scanning)startScanner();}if(page==='terminalLogs'){applySharedAttendanceFilters('dashboard',false);renderTerminalLogs();}if(page==='members')renderMembers();if(page==='sites'){renderSites();if(typeof renderOfficeDirectory==='function')renderOfficeDirectory();if(navigator.onLine)void TIPONSync.refreshDirectory().then(async r=>{if(r?.readOk){await loadCollections();if(state.page==='sites')renderSites();}}).catch(error=>console.warn('Work Location refresh:',error.message));}if(page==='records'){applySharedAttendanceFilters('dashboard',false);renderRecords();}if(page==='settings')await checkOfflineReady();
}
function renderDashboard(){const today=todayPH(),f=sharedAttendanceFilters;const todayPunches=state.punches.filter(e=>!e.deleted&&!e.reviewStatus&&(!f.from||TIPONCore.phStamp(e.timestamp).slice(0,10)>=f.from)&&(!f.to||TIPONCore.phStamp(e.timestamp).slice(0,10)<=f.to)&&(!f.site||String(e.siteId)===String(f.site))&&(!f.coop||e.coop===f.coop)&&(!f.platform||TIPONOrgCore.platformKey(e.platform)===TIPONOrgCore.platformKey(f.platform)));const present=new Set(todayPunches.filter(e=>e.type==='IN').map(e=>e.memberId));
 setText('metricMembers',state.members.length);setText('metricPresent',present.size);setText('metricPunches',todayPunches.length);setText('metricSites',state.sites.length);
 $('recentList').innerHTML=state.punches.filter(e=>!e.deleted&&e.day===today&&!e.reviewStatus).length?state.punches.filter(e=>!e.deleted&&e.day===today&&!e.reviewStatus).sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp)).slice(0,5).map(e=>`<div class="recent-item"><div class="initial-avatar">${esc(initial(e.memberName))}</div><div class="desc"><b>${esc(e.memberName)}</b><small>${esc(e.siteName)}</small></div><div><time>${esc(displayTime(e.timestamp))}</time><span class="badge ${e.type==='IN'?'green':'amber'}">TIME ${e.type}</span></div></div>`).join(''):`<div class="empty-state">${pageIcon('clock')}No attendance recorded yet.</div>`;
 const ready=[['Work locations',state.sites.length>0,`${state.sites.length} configured`],['Member facial enrollment',state.members.some(m=>m.active!==false&&!m.deleted&&m.descriptors?.length>=3),`${state.members.filter(m=>m.active!==false&&!m.deleted&&m.descriptors?.length>=3).length} enrolled`],['Offline AI resources',state.offlineReady,state.offlineReady?'Downloaded':'Setup required'],['Attendance stored locally',true,'Device-local database']];
 $('readinessList').innerHTML=ready.map(([label,ok,sub])=>`<div class="readiness-row"><span class="readiness-icon ${ok?'':'warn'}">${pageIcon(ok?'check':'alert')}</span><div class="desc"><b>${esc(label)}</b><small>${esc(sub)}</small></div></div>`).join('');
}
function renderTerminal(){
  document.querySelectorAll('.mode-option').forEach(button=>{
    const active=button.dataset.mode===state.scanMode;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  });
  const d=state.lastGPS;
  setText('currentLat',d?d.latitude.toFixed(6):'—');setText('currentLng',d?d.longitude.toFixed(6):'—');setText('currentAccuracy',d?`${Math.round(d.accuracy)} m`:'—');setText('currentGpsTime',d?displayTime(d.timestamp):'—');setText('gpsStatusBadge',d?'GPS received':'Not checked');
  $('gpsStatusBadge').className=`badge ${d?'green':'gray'}`;
  setText('scannerModelState',state.modelReady?'AI: Loaded':'AI: Not loaded');
  const today=todayPH();
  const todayEvents=state.punches.filter(e=>!e.deleted&&(e.orgId===state.orgId||!e.orgId)&&
    Number.isFinite(Date.parse(e.timestamp))&&todayPH(new Date(e.timestamp))===today)
    .sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp));
  $('terminalRecent').innerHTML=todayEvents.length?todayEvents.slice(0,4).map(e=>{
    const review=!!e.reviewStatus,pending=!review&&!e.cloudAck;
    const sessionKey=String(e.sessionId||e.id);
    const closed=e.type==='IN'&&state.punches.some(p=>!p.deleted&&!p.reviewStatus&&p.type==='OUT'&&
      String(p.sessionId||p.id)===sessionKey&&Date.parse(p.timestamp)>Date.parse(e.timestamp));
    const label=review?'NEEDS REVIEW':pending?'PENDING SYNC':e.type==='IN'&&!closed?'IN · OPEN':e.type;
    const kind=review?'red':pending?'amber':e.type==='IN'?'green':'amber';
    const detail=review?('Not accepted: '+String(e.syncError||e.reviewStatus||'Central server review required.')):pending?'Saved locally · awaiting central confirmation':'';
    return `<div class="mini-feed-item"><div class="initial-avatar">${esc(initial(e.memberName))}</div><div class="desc"><b>${esc(e.memberName)} <span class="badge ${kind}">${esc(label)}</span></b><small>${esc(displayStamp(e.timestamp))} · ${esc(e.siteName||'Work location unavailable')}${detail?' · '+esc(detail):''}</small></div></div>`;
  }).join(''):`<div class="empty-state">No check-ins yet</div>`;
}
function updateScanResult(title,detail,kind='neutral'){const el=$('scanResult');if(!el)return;el.className=`scan-message ${kind}`;el.innerHTML=`${pageIcon(kind==='success'?'check':kind==='error'?'alert':'scan')}<div><b>${esc(title)}</b><p>${esc(detail)}</p></div>`;if(kind==='error'&&state.page==='scanner')speakTerminal(title+'. '+detail,'error',title);}

let terminalAudio=null;
function unlockTerminalAudio(){try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;terminalAudio||=new C();if(terminalAudio.state==='suspended')terminalAudio.resume().catch(()=>{});}catch{}}
document.addEventListener('pointerdown',unlockTerminalAudio,{once:true});document.addEventListener('keydown',unlockTerminalAudio,{once:true});
function playTerminalSound(kind='face'){try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;terminalAudio||=new C();if(terminalAudio.state==='suspended')terminalAudio.resume().catch(()=>{});const tones=kind==='success'?[880,1174.66]:kind==='error'?[440,329.63]:[659.25];tones.forEach((hz,i)=>{const t=terminalAudio.currentTime+i*.12,o=terminalAudio.createOscillator(),g=terminalAudio.createGain();o.type='sine';o.frequency.value=hz;g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(.14,t+.015);g.gain.exponentialRampToValueAtTime(.0001,t+.12);o.connect(g);g.connect(terminalAudio.destination);o.start(t);o.stop(t+.13);});}catch{}}

// Speak attendance confirmations and errors using the device/browser voice.
// Continuous face-scan failures are throttled so they do not repeat each frame.
const terminalSpeechHistory=new Map();
let lastTerminalErrorAt=0;
function speakTerminal(text,kind='success',reason=''){
 try{
  if(state.page!=='scanner'||!window.speechSynthesis||typeof window.SpeechSynthesisUtterance!=='function')return false;
  const message=String(text||'').replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,220);
  if(!message)return false;
  const now=Date.now(),key=(kind==='error'?'error:':'success:')+String(reason||message).slice(0,110);
  const lastSame=terminalSpeechHistory.get(key)||0;
  if(kind==='error'&&(now-lastSame<25000||now-lastTerminalErrorAt<9000))return false;
  if(kind!=='error'&&now-lastSame<5000)return false;
  terminalSpeechHistory.set(key,now);if(kind==='error')lastTerminalErrorAt=now;
  if(terminalSpeechHistory.size>40){
   for(const [k,t] of terminalSpeechHistory)if(now-t>60000)terminalSpeechHistory.delete(k);
  }
  const spoken=new window.SpeechSynthesisUtterance(message);
  spoken.lang='en-PH';spoken.rate=0.95;spoken.pitch=1;spoken.volume=1;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(spoken);
  return true;
 }catch(error){console.warn('Terminal speech unavailable',error);return false;}
}

// Member registry and assigned GPS work locations.
function siteForMember(member){return state.sites.find(s=>s.id===member.siteId)||state.sites.find(s=>member.siteIds?.includes(s.id));}
function sitesForMember(member){const ids=[...(member.siteIds||[]),member.siteId].filter((v,i,x)=>v&&x.indexOf(v)===i);return ids.map(id=>state.sites.find(s=>s.id===id)).filter(Boolean);}
function fillMemberFilter(id,values,placeholder){
 const el=$(id);if(!el)return;const old=el.value,unique=[...new Set(values.filter(Boolean))].sort((x,y)=>String(x).localeCompare(String(y)));
 el.innerHTML='<option value="">'+esc(placeholder)+'</option>'+unique.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join('');
 if(unique.includes(old))el.value=old;
}
function memberEnrollerLabel(member){if(member.importedWithoutFace&&!(member.descriptors?.length>=3))return 'Not enrolled';
 const account=[state.user,...(state.users||[])].find(u=>u&&u.id===(member.createdBy||member.enrolledBy));
 return member.enrolledByUsername||account?.username||account?.name||'Not recorded';
}
function renderMembers(){
 const q=$('memberSearch').value.trim().toLowerCase(),face=$('memberFilterFace')?.value||'';
 const data=state.members.filter(m=>{
  if(m.deleted||(!isAdmin()&&!TIPONOrgCore.inScope(state.user,m)))return false;
  const enrolled=m.active!==false&&!!(m.template||m.descriptors?.length>=3);
  return (!q||[m.id,m.memberNumber,m.name,m.coop,m.platform].join(' ').toLowerCase().includes(q))&&(!face||(face==='enrolled')===enrolled);
 }).sort((x,y)=>(x.name||'').localeCompare(y.name||''));
 const pageSize=10,totalPages=Math.max(1,Math.ceil(data.length/pageSize));
 state.memberPage=Math.max(1,Math.min(totalPages,Number(state.memberPage)||1));
 const offset=(state.memberPage-1)*pageSize,visible=data.slice(offset,offset+pageSize);
 setText('memberCountLabel',data.length+' member'+(data.length===1?'':'s'));
 $('memberRows').innerHTML=visible.length?visible.map(m=>{
  const sites=sitesForMember(m),enrolled=m.active!==false&&!!(m.template||m.descriptors?.length>=3),pending=!!(m._pendingOp||m.pendingEdit||m.pendingFaceUpdate==='review'),names=sites.map(s=>s.name).join(', ');
  const faceLabel=pending?'Pending Sync':enrolled?'Enrolled':'Not Enrolled';
  const faceClass=pending?'amber':enrolled?'green':'red';
  return '<tr><td><div class="row-inline"><div class="initial-avatar">'+esc(initial(m.name))+'</div><div><b>'+esc(m.name)+'</b><small>ID: '+esc(m.memberNumber||m.id)+'</small></div></div></td>'+
   '<td>'+esc(m.coop)+'</td><td>'+esc(m.platform||sites[0]?.platform||'—')+'</td>'+
   '<td><b>'+esc(names||'Unassigned')+'</b><small>'+(sites.length?'GPS verification at assigned work location':'Assign a Work Location before attendance')+'</small></td>'+
   '<td>'+(window.TIPONPaygroups?.groupsForMember(m).length?'<button type="button" class="tiny-button" data-member-paygroups="'+esc(m.id)+'">View</button>':'—')+'</td>'+
   '<td class="member-schedule-cell">'+renderMemberWorkScheduleCell(m)+'</td>'+
   '<td><span class="badge '+faceClass+'">'+faceLabel+'</span></td>'+
   '<td><div class="row-inline member-actions"><button class="tiny-button" data-member-edit="'+esc(m.id)+'">Edit</button><button class="tiny-button delete" data-member-delete="'+esc(m.id)+'">Delete</button></div></td></tr>';
 }).join(''):'<tr><td colspan="8"><div class="empty-state">'+pageIcon('users')+'No matching members found.</div></td></tr>';
 setText('memberPageCount','Showing '+(data.length?offset+1:0)+'–'+Math.min(offset+pageSize,data.length)+' of '+data.length+' members');
 setText('memberPage','Page '+state.memberPage+' of '+totalPages);
 if($('memberPrev'))$('memberPrev').disabled=state.memberPage<=1;
 if($('memberNext'))$('memberNext').disabled=state.memberPage>=totalPages;
}

let lastUserAddressSearch=0;
async function findUserSiteAddress(){
 if(!canEdit()||!$('siteDialog')?.open)return;
 const address=$('siteAddress').value.trim();
 if(address.length<3){showToast('Enter a specific address or landmark.','info');$('siteAddress').focus();return;}
 if(!navigator.onLine){showToast('Connect to the internet for address search, or select current GPS.','error');return;}
 if(Date.now()-lastUserAddressSearch<1100){showToast('Wait a moment before searching again.','info');return;}
 lastUserAddressSearch=Date.now();
 const button=$('adminSitePlaceFind');button.disabled=true;
 try{
  const endpoint='https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ph&q='+encodeURIComponent(address);
  const response=await fetch(endpoint,{method:'GET',headers:{Accept:'application/json'}});
  if(!response.ok)throw Error('Map service returned HTTP '+response.status+'.');
  const results=await response.json();
  if(!Array.isArray(results)||!results.length)throw Error('Location not found. Specify a city or landmark, or use device GPS.');
  const lat=Number(results[0].lat),lng=Number(results[0].lon);
  if(!Number.isFinite(lat)||!Number.isFinite(lng))throw Error('Map service returned invalid coordinates.');
  $('siteLat').value=lat.toFixed(7);$('siteLng').value=lng.toFixed(7);
  updateSiteMap();
  showToast('Address located. Latitude, Longitude and Map Preview are updated.','success');
 }catch(error){toastError(error,'Find on Map');}
 finally{button.disabled=false;}
}

function enrollmentMemberKey(){return state.editMember?.id||$('memberId').value.trim();}
function memberNumberFor(id){return state.members.find(m=>String(m.id)===String(id))?.memberNumber||id;}
function memberSiteCatalog(){return state.user?.role==='registrar'&&state.memberTransferTargetMode&&Array.isArray(state.memberSiteOptions)?state.memberSiteOptions:state.sites;}
function fillMemberSites(preferred){
 const coop=$('memberCoop').value,ids=(Array.isArray(preferred)?preferred:[preferred]).filter(Boolean),platform=$('memberPlatform')?.value||state.user?.platform||'';
 const sites=memberSiteCatalog().filter(s=>!s.deleted);
 const compatible=s=>s.coop===coop&&(!platform||TIPONOrgCore.platformKey(s.platform)===TIPONOrgCore.platformKey(platform));
 $('memberSite').innerHTML=sites.filter(compatible).map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name)+' ('+esc(s.radius)+' m)</option>').join('');
 for(const option of $('memberSite').options)option.selected=ids.includes(option.value);
 $('memberSiteChoices').innerHTML=sites.map(s=>{
  const valid=compatible(s),checked=valid&&ids.includes(s.id);
  return '<label class="multi-select-option'+(valid?'':' location-unavailable')+'"><input type="checkbox" data-member-site-option="'+esc(s.id)+'" '+(checked?'checked ':'')+(!valid?'disabled ':'')+'/><span>'+esc(s.name)+' <small>'+esc(s.coop||'No cooperative')+' · '+esc(s.platform||'No BP')+(valid?' · '+esc(s.radius||150)+' m GPS':' · Select matching Cooperative/BP first')+'</small></span></label>';
 }).join('');
 updateMemberSite();
}
function updateMemberSite(){
 const catalog=memberSiteCatalog();
 $('memberSiteSummary').removeAttribute('aria-invalid');
 const sites=[...$('memberSite').selectedOptions].map(o=>catalog.find(s=>s.id===o.value)).filter(Boolean);
 setText('memberSiteSummary',sites.length?sites.length+' Location'+(sites.length===1?'':'s')+' Selected':'Select Assigned Location');
 setText('assignedSiteDetails',sites.length?
   sites.map(s=>s.name+' · '+Number(s.lat).toFixed(6)+', '+Number(s.lng).toFixed(6)+' ('+(s.radius||150)+' m GPS)').join(' | '):
   'Select at least one approved Work Location. Attendance requires an enrolled face and a valid GPS location.');
}
function parseMemberIdentity(full){
 const name=String(full||'').trim().replace(/\s+/g,' ');
 if(!name)return {last:'',first:'',middle:''};
 let last='',first='';
 if(name.includes(',')){const index=name.indexOf(',');last=name.slice(0,index).trim();first=name.slice(index+1).trim();}
 else {const parts=name.split(' ');last=parts.length>1?parts.pop():'';first=parts.join(' ')||name;}
 let middle='';
 const match=first.match(/\s+([\p{L}])\.?$/u);
 if(match){middle=match[1];first=first.slice(0,match.index).trim();}
 return {last,first,middle};
}
function memberNameFromFields(){
 const last=String($('memberLastName')?.value||'').trim().replace(/\s+/g,' ');
 const first=String($('memberFirstName')?.value||'').trim().replace(/\s+/g,' ');
 const middle=String($('memberMiddleInitial')?.value||'').trim().replace(/[.\s]/g,'');
 if(!last||!first||(middle&&!/^[\p{L}]$/u.test(middle)))return '';
 const seed=state.memberNameSeed;
 if(state.editMember&&seed&&seed.last===last&&seed.first===first&&seed.middle===middle)
  return state.editMember.name;
 return last.toLocaleUpperCase('en-PH')+', '+first.toLocaleUpperCase('en-PH')+
   (middle?' '+middle.toLocaleUpperCase('en-PH')+'.':'');
}
const MEMBER_WORK_DAYS=[{value:1,label:'Mon'},{value:2,label:'Tue'},{value:3,label:'Wed'},{value:4,label:'Thu'},{value:5,label:'Fri'},{value:6,label:'Sat'},{value:0,label:'Sun'}];
function normalizeMemberWorkSchedule(value){
 const enabled=value?.enabled!==false;
 const days=enabled&&Array.isArray(value?.days)?[...new Set(value.days.map(Number).filter(d=>Number.isInteger(d)&&d>=0&&d<=6))].sort((a,b)=>a-b):[];
 return {enabled,days,start:enabled?String(value?.start||''):'',end:enabled?String(value?.end||''):'',grace:enabled?(Number(value?.grace)||0):0};
}
function renderMemberWorkScheduleCell(member){
 // Render exactly the member's saved schedule. The edit form remains the only
 // place where days and hours may be changed.
 const flatDays=Array.isArray(member?.workDays)?member.workDays:
  String(member?.workDays||'').split(/[,;\s]+/).filter(Boolean);
 const raw=member?.workSchedule&&typeof member.workSchedule==='object'?
  member.workSchedule:{enabled:true,days:flatDays,start:member?.workStart||'',end:member?.workEnd||''};
 const schedule=normalizeMemberWorkSchedule(raw);
 const hasSchedule=schedule.enabled!==false&&schedule.days.length>0&&!!schedule.start&&!!schedule.end;
 if(!hasSchedule)return '<div class="member-weekly-schedule not-set" aria-label="Weekly Work Schedule not set"><span class="schedule-unset">—</span></div>';
 const selected=MEMBER_WORK_DAYS.filter(day=>schedule.days.includes(day.value)).map(day=>day.label);
 const label='Weekly Work Schedule: '+selected.join(', ')+'. Start Time '+schedule.start+'. End Time '+schedule.end+'.';
 const week=MEMBER_WORK_DAYS.map(day=>{
  const active=schedule.days.includes(day.value);
  return '<span class="member-schedule-day'+(active?' is-selected':'')+'"><span class="member-schedule-check" aria-hidden="true">'+(active?'✓':'')+'</span><span>'+day.label+'</span></span>';
 }).join('');
 return '<div class="member-weekly-schedule" role="group" aria-label="'+esc(label)+'">'+
  '<div class="member-schedule-days" aria-hidden="true">'+week+'</div>'+
  '<div class="member-schedule-hours"><span><small>Start Time</small><b>'+esc(schedule.start)+'</b></span>'+
  '<span><small>End Time</small><b>'+esc(schedule.end)+'</b></span></div></div>';
}
function fillMemberWorkSchedule(value){
 const schedule=normalizeMemberWorkSchedule(value);
 const root=$('memberWorkDays');if(root)root.innerHTML=MEMBER_WORK_DAYS.map(day=>'<label class="work-day-option"><input type="checkbox" data-work-day="'+day.value+'"'+(schedule.days.includes(day.value)?' checked':'')+'/><span>'+day.label+'</span></label>').join('');
 if($('memberWorkStart'))$('memberWorkStart').value=schedule.start;
 if($('memberWorkEnd'))$('memberWorkEnd').value=schedule.end;
}
function updateMemberWorkScheduleVisibility(clearWhenDisabled=true){
 const enabled=$('memberHasWorkSchedule')?.value!=='no',section=$('memberWorkScheduleSection');
 if(section)section.hidden=!enabled;
 ['memberWorkStart','memberWorkEnd'].forEach(id=>{const input=$(id);if(input){input.required=enabled;if(!enabled&&clearWhenDisabled)input.value='';}});
 if(!enabled&&clearWhenDisabled)document.querySelectorAll('#memberWorkDays [data-work-day]').forEach(input=>{input.checked=false;});
}
function readMemberWorkSchedule(){
 const enabled=$('memberHasWorkSchedule')?.value!=='no';
 return enabled
  ?{enabled:true,days:[...document.querySelectorAll('#memberWorkDays [data-work-day]:checked')].map(el=>Number(el.dataset.workDay)).sort((a,b)=>a-b),start:$('memberWorkStart')?.value||'',end:$('memberWorkEnd')?.value||'',grace:0}
  :{enabled:false,days:[],start:'',end:'',grace:0};
}
function openMemberForm(member){
 if(!canEdit())return;
 state.editMember=member||null;
 state.faceReplacementPending=false;state.enrollmentProof=null;state.livenessProof=null;
 state.memberNameSeed=parseMemberIdentity(member?.name);
 state.pendingDescriptors=member?.descriptors?.map(a=>[...a])||[];
 state.consentAcknowledgedAt=member?.consentAt||null;
 $('memberForm').reset();
 fillMemberWorkSchedule(member?.workSchedule||{enabled:false,days:[],start:'',end:''});
 $('memberHasWorkSchedule').value=member?(member.workSchedule?.enabled===false||!member.workSchedule?'no':'yes'):'yes';
 updateMemberWorkScheduleVisibility(false);
 fillCoopSelect('memberCoop');
 // New enrollments start with the explicit Cooperative/BP placeholders.
 // Existing members retain their current scope while they are edited.
 $('memberCoop').value=member?.coop||'';
 TIPONPlatforms.fillScoped('memberCoop','memberPlatform',member?.platform||'');
 $('memberPlatform').disabled=state.user?.role==='registrar';
 const identityLocked=!!member&&(member.workLocationReassignmentRequired===true||
  ((member.importPending===true||member.importedWithoutFace===true)&&!member.template));
 for(const id of ['memberLastName','memberFirstName','memberMiddleInitial'])$(id).readOnly=identityLocked;
 $('memberLastName').value=state.memberNameSeed.last;
 $('memberFirstName').value=state.memberNameSeed.first;
 $('memberMiddleInitial').value=state.memberNameSeed.middle;
 $('memberCoop').disabled=identityLocked;
 setText('memberFormTitle',identityLocked?'Assign Work Location / Enroll Face':member?'Edit Member':'Add Member');
 $('memberId').disabled=false;
 if(member){$('memberId').value=member.memberNumber||member.id;$('memberName').value=member.name;$('memberCoop').value=member.coop;}
 fillMemberSites(member?.siteIds||member?.siteId);
 window.TIPONPaygroups?.fillMemberPicker('user',member?.paygroupIds||[]);
 const enrolled=!!member&&member.active!==false&&!!(member.template||state.pendingDescriptors.length>=3);
 const mayReplace=!enrolled||TIPONOrgCore.inScope(state.user,member)||member.workLocationReassignmentRequired===true;
 setText('enrollFaceLabel',enrolled?(mayReplace?'Enrolled · Face can be replaced.':'Enrolled · Original enrollment account required.'):'Not Enrolled · Complete Face Verification.');
 $('enrollFaceButton').disabled=!mayReplace||!!member?._pendingOp;
 $('enrollFaceButton').textContent=enrolled?'Re-enroll Face':'Enroll Face';
 $('memberDialog').showModal();
}

/**
 * Compatibility with the existing TIPON v5 API for ENROLLED members.
 * Adding another approved site without removing an old site is safe even
 * when the private memberLocationUpdate route has not been deployed.
 *
 * Use the original encrypted AES-GCM template as-is. No face re-enrollment,
 * no biometric data in messages, and no optimistic local update.
 */
async function addExistingEnrolledMemberLocations(old,siteIds){
 const stored=await getOne('members',old.id);
 if(!stored||stored.deleted||stored._pendingOp)throw Object.assign(
   Error('Member has an unconfirmed change. Refresh Member List before editing.'),{code:'CONFLICT'});
 if(Number(stored.rev||0)!==Number(old.rev||0))throw Object.assign(
   Error('This member changed on another device. Refresh Member List and retry.'),{code:'CONFLICT'});
 if(!stored.template||stored.template.alg!=='AES-GCM'||!stored.template.iv||
    typeof stored.template.data!=='string'||!stored.consentAt)
   throw Object.assign(Error('Face enrollment and consent must be complete before saving with the existing server.'),{code:'ENROLLMENT_REQUIRED'});
 if(stored.createdBy!==state.user?.id&&!stored.workLocationReassignmentRequired)
   throw Object.assign(Error('This enrolled member is managed by another account. Ask the original enrollment User or an Administrator to authorize reassignment.'),{code:'FORBIDDEN'});
 const beforeIds=Array.isArray(stored.siteIds)&&stored.siteIds.length?
   stored.siteIds:[stored.siteId].filter(Boolean);
 if(beforeIds.some(id=>!siteIds.includes(id))||!siteIds.length)
   throw Object.assign(Error('Removing or replacing a Work Location requires central server assignment support.'),{code:'BACKEND_REQUIRED'});
 const wire={...stored,siteId:siteIds[0],siteIds:[...siteIds],
   updatedAt:new Date().toISOString()};
 // Send only the existing encrypted face template, never the decrypted vector.
 for(const key of ['descriptors','_row','_pendingOp','syncIssue','templateError'])
   delete wire[key];
 const opId=uuid(),baseRev=Number(stored.rev)||0;
 const response=await TIPONAPI.call({action:'submit',
   operations:[{id:opId,type:'members',value:wire,baseRev}],events:[]});
 const failure=(response.operationErrors||[]).find(item=>item.id===opId);
 if(failure)throw Object.assign(Error(failure.error||'The central organization rejected the assignment.'),
   {code:failure.code||'SERVER'});
 if(!Array.isArray(response.ackOps)||!response.ackOps.includes(opId))
   throw Error('The central organization did not acknowledge this member update. Refresh before retrying.');
 const receipt=(response.receipts||[]).find(x=>x.type==='members'&&x.id===old.id);
 if(!receipt||Number(receipt.rev)!==baseRev+1)
   throw Error('An incomplete server receipt was received. Refresh the member directory to verify the assignment.');
 const latest=await getOne('members',old.id);
 if(latest?._pendingOp)throw Error('A concurrent edit was detected after central confirmation. Refresh Member List.');
 const record={...latest,...wire,orgId:state.orgId,rev:Number(receipt.rev)};
 delete record._pendingOp;delete record.syncIssue;delete record.descriptors;
 await OrgDB.rawSave('members',record);
 return record;
}

async function saveMemberMetadata(member,changes){
 if(!member||(!isAdmin()&&!canEdit()))throw Error('An approved Administrator or User session is required.');
 const clean={memberNumber:String(changes.memberNumber||member.memberNumber||member.id).trim(),name:String(changes.name||'').trim(),coop:String(changes.coop||''),platform:String(changes.platform||'').trim(),
  paygroupIds:[...new Set((changes.paygroupIds||member.paygroupIds||[]).map(String).filter(Boolean))],siteIds:[...new Set((changes.siteIds||[]).map(String).filter(Boolean))],workSchedule:normalizeMemberWorkSchedule(changes.workSchedule||member.workSchedule)};
 const originalIds=Array.isArray(member.siteIds)&&member.siteIds.length?member.siteIds:[member.siteId].filter(Boolean);
 const workScheduleChanged=JSON.stringify(clean.workSchedule)!==JSON.stringify(normalizeMemberWorkSchedule(member.workSchedule));
 const paygroupsChanged=JSON.stringify(clean.paygroupIds.slice().sort())!==JSON.stringify([...(member.paygroupIds||[])].map(String).sort());
 const scheduleOnly=workScheduleChanged&&clean.memberNumber===String(member.memberNumber||member.id)&&
  clean.name===member.name&&clean.coop===member.coop&&
  TIPONOrgCore.platformKey(clean.platform)===TIPONOrgCore.platformKey(member.platform)&&
  clean.siteIds.length===originalIds.length&&originalIds.every(id=>clean.siteIds.includes(String(id)))&&!paygroupsChanged;
 if(clean.workSchedule.enabled&&(!clean.workSchedule.days.length||!clean.workSchedule.start||!clean.workSchedule.end||
    clean.workSchedule.start===clean.workSchedule.end))throw Error('Select at least one weekly work day and valid start and end times.');
 if(!clean.name||!clean.coop||!TIPONPlatforms.optionsForCoop(clean.coop).some(v=>TIPONOrgCore.platformKey(v)===TIPONOrgCore.platformKey(clean.platform))||!clean.siteIds.length)throw Error('Member name, Cooperative, Business Platform and at least one Assigned Work Location are required.');
 if(clean.siteIds.length>40)throw Error('Maximum 40 Assigned Work Locations.');
 clean.paygroupIds=window.TIPONPaygroups?.validateMemberAssignment(clean.coop,clean.platform,clean.siteIds,clean.paygroupIds)||clean.paygroupIds;
 if(clean.siteIds.some(id=>{const site=memberSiteCatalog().find(x=>x.id===id&&!x.deleted);return !site||site.coop!==clean.coop||TIPONOrgCore.platformKey(site.platform)!==TIPONOrgCore.platformKey(clean.platform);}))
  throw Error('Choose only synced Work Locations matching the selected Cooperative and Business Platform.');
 const opId=uuid(),payload={memberId:member.id,mode:scheduleOnly?'weeklySchedule':'memberEdit',changes:clean,original:{memberNumber:member.memberNumber||member.id,name:member.name,coop:member.coop,platform:member.platform,siteIds:originalIds,paygroupIds:member.paygroupIds||[],workSchedule:normalizeMemberWorkSchedule(member.workSchedule)}};
 const queue=async()=>{
  const stored=await getOne('members',member.id);
  if(stored?._pendingOp)throw Error('This member already has a pending change.');
  const local={...stored,...clean,siteId:clean.siteIds[0],siteIds:clean.siteIds,paygroupIds:clean.paygroupIds,updatedAt:new Date().toISOString(),_pendingOp:opId,pendingEdit:true};
  const op={id:opId,type:'memberEdits',value:payload,baseRev:Number(member.rev)||0,orgId:state.orgId,ownerId:state.user.id,createdAt:new Date().toISOString(),everSent:false};
  await new Promise((resolve,reject)=>{const tx=db.transaction(['members','outbox'],'readwrite');tx.objectStore('members').put(local);tx.objectStore('outbox').put(op);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});
  await loadCollections();TIPONSync.kick();return {member:local,pending:true,operationId:opId};
 };
 if(!navigator.onLine)return queue();
 try{
  const action=scheduleOnly?'memberWorkScheduleUpdateV2':isAdmin()?'adminMemberUpdateV2':'memberTransferUpdateV2';
  const request=scheduleOnly?{action,memberId:member.id,baseRev:Number(member.rev)||0,workSchedule:clean.workSchedule}:
    {action,memberId:member.id,baseRev:Number(member.rev)||0,changes:clean};
  const reply=await TIPONAPI.call(request);
  const saved=reply.member;
  const savedSites=Array.isArray(saved?.siteIds)&&saved.siteIds.length?saved.siteIds:[saved?.siteId].filter(Boolean);
   const savedPaygroups=(saved?.paygroupIds||[]).map(String).sort();
  const savedNumber=String(saved?.memberNumber||saved?.id||'').trim();
  if(!saved||String(saved.id)!==String(member.id)||savedNumber!==clean.memberNumber||
     String(saved.name||'').trim()!==clean.name||String(saved.coop||'')!==clean.coop||
     TIPONOrgCore.platformKey(saved.platform)!==TIPONOrgCore.platformKey(clean.platform)||
     !saved.workSchedule||JSON.stringify(normalizeMemberWorkSchedule(saved.workSchedule))!==JSON.stringify(clean.workSchedule)||
     savedSites.length!==clean.siteIds.length||!savedSites.every(id=>clean.siteIds.includes(id))||
      JSON.stringify(savedPaygroups)!==JSON.stringify(clean.paygroupIds.slice().sort()))
   throw Error('The central organization did not confirm the Member ID, identity, Cooperative, Business Platform, work schedule and Assigned Work Locations. Refresh Member List before retrying.');
  const current=await getOne('members',member.id);
  if(current?._pendingOp)throw Error('A local edit is pending. Sync and reopen the member.');
  const record={...current,...saved,workSchedule:clean.workSchedule,paygroupIds:clean.paygroupIds,orgId:state.orgId};delete record._pendingOp;delete record.pendingEdit;delete record.syncIssue;
  await OrgDB.rawSave('members',record);await loadCollections();TIPONSync.kick();
  return {member:record,pending:false};
 }catch(error){
  const unsupported=['ACTION','UNKNOWN_ACTION','NOT_IMPLEMENTED'].includes(String(error?.code||'').toUpperCase())||
    /unknown action|unsupported action|not implemented|is not defined/i.test(String(error?.message||''));
  const legacyScheduleMessage=String(error?.message||'');
  const legacyScheduleRejection=!!clean.workSchedule&&(
    /Only identity and assignment fields may be edited/i.test(legacyScheduleMessage)||
    /Only (?:Member ID, )?(?:Full Name|identity).*Cooperative.*Business Platform.*Assigned (?:Work )?Location can be edited/i.test(legacyScheduleMessage)
  );
  if(scheduleOnly&&(unsupported||legacyScheduleRejection)){
    throw Object.assign(Error('Weekly Work Schedule requires the current private Apps Script backend. Install MemberLocationEdit.gs, register memberWorkScheduleUpdateV2, and redeploy the existing Web App. No schedule change was confirmed.'),{code:'BACKEND_REQUIRED'});
  }
  if(unsupported||legacyScheduleRejection){
    // Queue through the shared sync worker. It tries the specialized transfer
    // endpoint first, then the compatible audited submit API if that action is
    // absent from the currently deployed Apps Script.
    await queue();
    if(!navigator.onLine)return {member:await getOne('members',member.id),pending:true,operationId:opId};
    const result=await TIPONSync.submitPendingNow(opId);
    await loadCollections();
    const pending=await getOne('outbox',opId),saved=await getOne('members',member.id);
    if(!pending&&!saved?._pendingOp)return {member:saved,pending:false};
    return {member:saved,pending:true,operationId:opId,error:pending?.error||result?.error||'Central confirmation is still pending.'};
  }
  if(['NETWORK','TIMEOUT','GATEWAY_OFFLINE'].includes(String(error.code||''))||!navigator.onLine)return queue();
  throw error;
 }
}
window.TIPONMemberMetadataSave=saveMemberMetadata;
async function saveMemberForm(e){
 e.preventDefault();if(!canEdit()||state.memberSaveBusy)return;
 state.memberSaveBusy=true;const saveButton=$('memberForm').querySelector('[type="submit"]');if(saveButton)saveButton.disabled=true;
 try{return await persistMemberForm();}finally{state.memberSaveBusy=false;if(saveButton)saveButton.disabled=false;}
}
function memberPlatformAllowedForEnrollment(coop,platform){
 const listed=TIPONPlatforms.optionsForCoop(coop).some(value=>
  TIPONOrgCore.platformKey(value)===TIPONOrgCore.platformKey(platform));
 if(listed)return true;
 // A registrar may always use the exact Cooperative/BP assigned to the
 // authenticated account, even if the local Business Platform directory is stale.
 const user=state.user;
 return user?.role==='registrar'&&
  TIPONOrgCore.platformKey(user.coop)===TIPONOrgCore.platformKey(coop)&&
  TIPONOrgCore.platformKey(user.platform)===TIPONOrgCore.platformKey(platform);
}
async function persistMemberForm(){
 const memberNumber=$('memberId').value.trim(),id=state.editMember?.id||memberNumber,name=memberNameFromFields(),
   coop=$('memberCoop').value,platform=$('memberPlatform').value.trim(),
   siteIds=[...$('memberSite').selectedOptions].map(o=>o.value),
   paygroupIds=window.TIPONPaygroups?.validateMemberAssignment(coop,platform,siteIds,window.TIPONPaygroups.readPicker('memberPaygroupChoices'))||[],
   workSchedule=readMemberWorkSchedule(),
   sites=siteIds.map(id=>memberSiteCatalog().find(x=>x.id===id&&!x.deleted));
 if(!memberNumber||!id||!name||!TIPONOrgCore.COOPS.includes(coop)||!memberPlatformAllowedForEnrollment(coop,platform)){
   showToast('Enter Member ID, Last Name, First Name, Cooperative and its Business Platform.','error');return;
 }
 if(workSchedule.enabled&&(!workSchedule.days.length||!workSchedule.start||!workSchedule.end||workSchedule.start===workSchedule.end)){
   showToast('Select at least one work day and a valid start and end time.','error');return;
 }
 if(!siteIds.length){$('memberSitePicker').open=true;$('memberSiteSummary').focus();$('memberSiteSummary').setAttribute('aria-invalid','true');showToast('Select at least one Assigned Work Location.','error');return;}
 if(siteIds.length>40||sites.some(s=>!s||s.coop!==coop||
   TIPONOrgCore.platformKey(s.platform)!==TIPONOrgCore.platformKey(platform))){
   showToast('Choose only approved Work Locations matching your Cooperative and Business Platform.','error');return;
 }
 if(sites.some(s=>s._pendingOp)){
   showToast('A selected Work Location is still awaiting central confirmation. Refresh Work Locations and retry, or leave the location unassigned for now.','info',8500);return;
 }
 if(!state.editMember&&state.members.some(m=>m.id.toLowerCase()===id.toLowerCase())){
   showToast('Member ID is already registered.','error');return;
 }
 if(state.members.some(m=>m.id!==id&&String(m.memberNumber||m.id).toLowerCase()===memberNumber.toLowerCase()))return showToast('Member ID is already registered.','error');
 const old=state.editMember;
 if(old&&!state.faceReplacementPending&&!state.enrollmentProof){
  const previousIds=Array.isArray(old.siteIds)&&old.siteIds.length?old.siteIds:[old.siteId].filter(Boolean);
  const sameSites=previousIds.length===siteIds.length&&previousIds.every(site=>siteIds.includes(site));
  const previousPaygroups=(old.paygroupIds||[]).map(String),samePaygroups=previousPaygroups.length===paygroupIds.length&&previousPaygroups.every(id=>paygroupIds.includes(id));
  const changed=memberNumber!==(old.memberNumber||old.id)||name!==old.name||coop!==old.coop||
    TIPONOrgCore.platformKey(platform)!==TIPONOrgCore.platformKey(old.platform)||!sameSites||!samePaygroups||
    JSON.stringify(workSchedule)!==JSON.stringify(normalizeMemberWorkSchedule(old.workSchedule));
  if(!changed){$('memberDialog').close();return;}
  if(old._pendingOp){showToast('This member already has a pending change. Sync before editing again.','error');return;}
  const submit=$('memberForm').querySelector('[type="submit"]');if(submit)submit.disabled=true;
  try{
   const result=await saveMemberMetadata(old,{name,coop,platform,siteIds,paygroupIds,memberNumber,workSchedule});
   $('memberDialog').close();await loadCollections();renderMembers();renderDashboard();
   showToast(result.pending?'Member update saved locally. Pending Sync; it will retry when internet is available.':'Member changes saved and synchronized.','success',8000);
  }catch(error){showToast(error.message||String(error),'error',8500);}
  finally{if(submit)submit.disabled=false;}
  return;
 }
 const oldIds=old?(Array.isArray(old.siteIds)&&old.siteIds.length?old.siteIds:[old.siteId].filter(Boolean)):[];
 const sameSites=old&&oldIds.length===siteIds.length&&oldIds.every(site=>siteIds.includes(site));
 const oldPaygroups=(old?.paygroupIds||[]).map(String),samePaygroups=oldPaygroups.length===paygroupIds.length&&oldPaygroups.every(id=>paygroupIds.includes(id));
 // Editing GPS assignment must not force another facial enrollment.
 // A member without an enrolled face remains NOT ENROLLED until later.
 const locationOnly=!!old&&!state.pendingDescriptors?.length&&!old.template&&samePaygroups||
   !!old&&!!old.template&&name===old.name&&coop===old.coop&&
     TIPONOrgCore.platformKey(platform)===TIPONOrgCore.platformKey(old.platform)&&samePaygroups;
 if(locationOnly&&!state.faceReplacementPending){
   if(name!==old.name||coop!==old.coop||
     TIPONOrgCore.platformKey(platform)!==TIPONOrgCore.platformKey(old.platform)){
     showToast('Only the Assigned Work Location can be changed here. Ask an Administrator to edit identity or MPC/BP.','info');return;
   }
   if(sameSites){$('memberDialog').close();showToast('No Assigned Work Location changes to save.','info');return;}
   if(!navigator.onLine){showToast('Internet access is required to update an existing member assignment.','error');return;}
   const submit=$('memberForm').querySelector('[type="submit"]');
   const fullFace=!!old.template&&old.active!==false;
   // Old Apps Script requires a face template for member writes. It can
   // enroll an imported member and assign a location in one approved save,
   // but it cannot store a NOT ENROLLED member's location by itself.
   // Do not prevent NOT ENROLLED location-only updates when the private
   // Member Location backend has been installed. If it is unavailable,
   // show an actionable alternative after the server responds.

   const addingOnly=fullFace&&siteIds.length>0&&oldIds.every(site=>siteIds.includes(site));
   if(!addingOnly){
     try{
       const available=await window.TIPONMemberLocationSupport.check();
       if(!available){
         const explanation=!fullFace?
           'This organization is still using an older backend. Assigned Location without Face Enrollment requires the Member Location backend update. You can enroll the face and assign its location together now, or ask the Administrator to activate location-only editing. No changes were made.':
           'Removing or replacing a Work Location requires the Member Location backend update. Existing assignments were not changed.';
         setText('assignedSiteDetails',explanation);
         showToast('The central server needs the Member Location upgrade before this edit can be saved. No data changed.','info',8500);
         return;
       }
     }catch(error){
       showToast('Could not check the central Member Location service: '+String(error.message||error)+'. No data changed.','error',9000);
       return;
     }
   }
   if(submit)submit.disabled=true;
   try{
     if(addingOnly){
       // The existing authenticated submit route supports adding a site to
       // an ENROLLED member without changing their current approved sites.
       // It returns an explicit operation receipt before we change local data.
       await addExistingEnrolledMemberLocations(old,siteIds);
     }else{
       // Remove/replace or NOT ENROLLED location-only writes require the
       // new private, server-authorized endpoint with open-session checks.
       const response=await TIPONAPI.call({action:'memberLocationUpdate',
         memberId:id,baseRev:Number(old.rev)||0,siteIds});
       const confirmed=response.member;
       const savedIds=Array.isArray(confirmed?.siteIds)&&confirmed.siteIds.length?
         confirmed.siteIds:[confirmed?.siteId].filter(Boolean);
       if(!confirmed||confirmed.id!==id||savedIds.length!==siteIds.length||
          !savedIds.every(x=>siteIds.includes(x)))
         throw Error('Central organization did not acknowledge this assignment. Refresh before retrying.');
       const local=await getOne('members',id);
       if(local?._pendingOp)throw Error('Existing member change is pending sync. Retry after it completes.');
       const record={...local,...confirmed,orgId:state.orgId};
       delete record._pendingOp;
       await OrgDB.rawSave('members',record);
     }
     await loadCollections();$('memberDialog').close();
     renderMembers();renderDashboard();TIPONSync.kick();
     showToast('Assigned Work Location saved and confirmed centrally. Face enrollment is unchanged.','success',7500);
   }catch(error){
     const unsupported=error.code==='ACTION'||/unknown action|unsupported action|not implemented/i.test(error.message||'');
     const message=unsupported?
       (!fullFace?'Location-only saving is not enabled on the organization server yet. Select Enroll Face, complete 3 samples, and Save Member to assign the location now; or ask the Administrator to deploy the Member Location update. No assignment was saved.':
        'Removing or replacing a Work Location requires the TIPON Member Location backend update. Ask your Administrator to deploy it. No assignment was saved.') :
       error.code==='TIMEOUT'?
       'Server response timed out. Refresh the Member List to verify the latest central assignment before trying again.':
       String(error.message||'Could not confirm the Work Location update.');
     setText('assignedSiteDetails',message);
     showToast(message,unsupported?'info':'error',9000);
   }finally{if(submit)submit.disabled=false;}
   return;
 }
 // Fail closed when the live-face module was not loaded or verified.
 const liveProof=state.enrollmentProof;
 if(!liveProof||liveProof.memberId!==id||!Number.isFinite(liveProof.at)||
    liveProof.at>Date.now()||Date.now()-liveProof.at>20*60*1000){
   showToast('Complete one blink for each of the three face captures before saving.','error');
   return;
 }
 // New facial enrollment can be completed without a GPS assignment.
 // The private backend must accept an empty siteIds array; a member with no
 // assigned location cannot use Time In or Time Out.
 if(!state.pendingDescriptors?.length||state.pendingDescriptors.length<3){
   showToast('Complete Face Enrollment before creating a new enrolled member.','error');return;
 }
 const latest=await getAll('members');
 const all=[...new Map([...latest,...state.members].filter(Boolean).map(m=>[String(m.id),m])).values()];
 const duplicate=findEnrolledFaceConflict(state.pendingDescriptors,id,all);
 if(duplicate){
   state.pendingDescriptors=[];setText('enrollFaceLabel','Duplicate face enrollment blocked.');
   showToast('This face is already enrolled to '+String(duplicate.member?.name||'another member')+
     ' (ID '+String(duplicate.member?.id||'unknown')+'). Open that member record to correct the enrollment.','error',10000);return;
 }
 if(!state.consentAcknowledgedAt&&!old?.consentAt){
   showToast('Complete the biometric consent and live Face Enrollment first.','error');return;
 }
 const last=state.punches.find(p=>p.memberId===id);
 if(last?.type==='IN'&&oldIds.some(x=>!siteIds.includes(x))){
   showToast('Complete Time Out before removing an assigned Work Location.','error');return;
 }
 if(old?._pendingOp) {showToast('This member has a pending change. Sync or review it before saving.','error');return;}
 const session=window.TIPONAuth?.current();
 if(!session?.faceKey){showToast('The encrypted face key is unavailable. Sign in again before saving enrollment.','error');return;}
 const consentAt=state.faceReplacementPending?
   new Date(state.consentAcknowledgedAt||Date.now()).toISOString():
   (old?.consentAt||new Date(state.consentAcknowledgedAt||Date.now()).toISOString());
 if(!consentAt){showToast('Biometric consent is required before saving face enrollment.','error');return;}
 try{
   const descriptors=state.pendingDescriptors.map(vector=>Array.from(vector));
   const template=await TIPONAuth.seal(descriptors,session.faceKey,'member:'+id);
   const now=new Date().toISOString();
   const record={...(old||{}),id,memberNumber,name,coop,platform,siteId:siteIds[0],siteIds,paygroupIds,workSchedule,
     descriptors,template,consentAt,enrolledBy:state.user.id,
     enrolledByUsername:state.user.username||'',
     createdBy:old?.createdBy||state.user.id,createdAt:old?.createdAt||now,updatedAt:now,active:true,faceEnrollmentStatus:'enrolled',
     orgId:state.orgId,rev:Number(old?.rev)||0};
   const serverRecord={...record};
   ['descriptors','orgId','_row','_pendingOp','pendingEdit','syncIssue','templateError'].forEach(key=>delete serverRecord[key]);
   const opId=uuid(),baseRev=Number(old?.rev)||0;
   let operation;
   if(old){
     const original={
       memberNumber:old.memberNumber||old.id,name:old.name,coop:old.coop,platform:old.platform,siteId:old.siteId||'',
       siteIds:Array.isArray(old.siteIds)&&old.siteIds.length?old.siteIds:[old.siteId].filter(Boolean),paygroupIds:old.paygroupIds||[],
       template:old.template||null,consentAt:old.consentAt||null,enrolledBy:old.enrolledBy||'',
       enrolledByUsername:old.enrolledByUsername||'',active:old.active!==false,
       faceEnrollmentStatus:old.faceEnrollmentStatus||''
     };
     const changes={name,coop,platform,siteIds,paygroupIds,memberNumber,template,consentAt,enrolledBy:state.user.id,
       enrolledByUsername:state.user.username||'',workSchedule};
     operation={id:opId,type:'memberFaceUpdates',value:{memberId:id,changes,original},
       baseRev,orgId:state.orgId,ownerId:state.user.id,createdAt:now,everSent:false};
   }else{
     operation={id:opId,type:'members',value:serverRecord,baseRev:0,
       orgId:state.orgId,ownerId:state.user.id,createdAt:now,everSent:false};
   }
   const local={...record,_pendingOp:opId,pendingEdit:true};
   await new Promise((resolve,reject)=>{
     const tx=db.transaction(['members','outbox'],'readwrite');
     tx.objectStore('members').put(local);tx.objectStore('outbox').put(operation);
     tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
   });
   await loadCollections();$('memberDialog').close();renderMembers();renderDashboard();
   let syncOutcome={ok:false,error:'Saved locally. Sync will retry when internet is available.'};
   if(navigator.onLine){
     try{syncOutcome=await TIPONSync.submitPendingNow(opId);}
     catch(syncError){syncOutcome={ok:false,error:String(syncError?.message||syncError)};}
   }else TIPONSync.kick();
   await loadCollections();
   const pending=await getOne('outbox',opId),persisted=await getOne('members',id);
   if(!pending&&!persisted?._pendingOp&&Number(persisted?.rev||0)>baseRev){
     renderMembers();renderDashboard();
     showToast(old?'Face enrollment updated and confirmed centrally.':name+' enrolled and confirmed centrally.','success',8000);
   }else{
     const detail=pending?.error||syncOutcome?.error||'The organization has not confirmed the enrollment yet.';
     showToast((navigator.onLine?'Enrollment saved locally; central sync needs attention. ':'Enrollment saved locally; sync is pending. ')+String(detail).slice(0,180),'info',10000);
   }
 }catch(error){
   const message=error.code==='ACTION'||/unknown action|unsupported action|not implemented/i.test(error.message||'')
     ?'The organization backend does not support this enrollment update yet. No central save was confirmed.'
     :String(error.message||'Unable to save member enrollment.');
   showToast(message,'error',9000);
 }
}
function memberOpenAttendanceSessions(memberId){
 const punches=state.punches.filter(p=>(p.orgId===state.orgId||!p.orgId)&&String(p.memberId)===String(memberId));
 return TIPONCore.openSessionsForMember(punches,memberId);
}
function describeMemberOpenAttendanceSessions(member,sessions){
 const detail=sessions.slice(0,3).map(p=>displayStamp(p.timestamp)+' · '+String(p.siteName||p.location||'Work location unavailable')).join('; ');
 const more=sessions.length>3?' and '+(sessions.length-3)+' more':'';
 return 'Cannot delete '+member.name+': '+sessions.length+' accepted open Time In session(s) remain. '+detail+more+'. Open Attendance Logs, edit the Time Out or delete the specific attendance session, then retry.';
}
async function handleMemberTableClick(event){
 const edit=event.target.closest('[data-member-edit]'),del=event.target.closest('[data-member-delete]');
 if(edit){
  const member=state.members.find(x=>x.id===edit.dataset.memberEdit&&!x.deleted);
  if(member){
   if(member._pendingOp){showToast('This member has a saved change awaiting sync. Refresh or review it before editing.','info');TIPONSync.kick();return;}
   openMemberForm(member);
   if(navigator.onLine)TIPONSync.kick();
  }
  return;
 }
 if(!del)return;
 let member=state.members.find(x=>x.id===del.dataset.memberDelete&&!x.deleted);
 if(!member)return;
 const admin=isAdmin(),userAuthorized=canEdit()&&TIPONOrgCore.inScope(state.user,member);
 if(!admin&&!userAuthorized){showToast('Only an Administrator or authorized User in this MPC/BP can delete this member.','error');return;}
 del.disabled=true;
 try{
  if(member._pendingOp&&navigator.onLine){
   await TIPONSync.submitPendingNow();await loadCollections();
   member=state.members.find(x=>x.id===member.id&&!x.deleted)||member;
  }
  let stored=await getOne('members',member.id);
  if(!stored||stored.deleted)throw Error('Member record is no longer available. Refresh Member List and try again.');
  if(stored._pendingOp){showToast('This member has an unconfirmed edit. Complete central sync before deleting.','error');return;}
  if(navigator.onLine){
   showToast('Refreshing the complete attendance ledger before member deletion…','info',5000);
   const refreshed=await TIPONSync.recoverAttendance();
   if(!refreshed?.readOk)throw Error(refreshed?.error||'The complete attendance ledger could not be verified. No member data was changed.');
   await loadCollections();renderTerminalLogs();
   member=state.members.find(x=>x.id===member.id&&!x.deleted)||member;
   stored=await getOne('members',member.id);
   if(!stored||stored.deleted)throw Error('Member record changed or was deleted on another device. Refresh Member List.');
   if(stored._pendingOp)throw Error('A member edit is still awaiting central confirmation. No deletion was attempted.');
  }
  const openSessions=memberOpenAttendanceSessions(member.id);
  if(openSessions.length){showToast(describeMemberOpenAttendanceSessions(member,openSessions),'error',11000);return;}
  const yes=await confirmAction('Delete Member',
   'Remove '+member.name+' from the Member List? Attendance history is retained. The deletion is verified by the organization when online.');
  if(!yes)return;
  if(!navigator.onLine){
   const opId=uuid(),local={...stored,deleted:true,active:false,pendingDelete:true,_pendingOp:opId};
   const op={id:opId,type:'memberDeletes',value:{memberId:member.id,wasActive:stored.active!==false},baseRev:Number(stored.rev)||0,
    orgId:state.orgId,ownerId:state.user.id,createdAt:new Date().toISOString(),everSent:false};
   await new Promise((resolve,reject)=>{
    const tx=db.transaction(['members','outbox'],'readwrite');
    tx.objectStore('members').put(local);tx.objectStore('outbox').put(op);
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
   });
   await loadCollections();renderMembers();renderDashboard();TIPONSync.kick();
   showToast('Deletion queued locally. The organization will confirm it when online.','info',8000);
   return;
  }
  const deleteOnServer=()=>TIPONAPI.call({action:admin?'adminMemberDelete':'memberUserDelete',
   memberId:member.id,baseRev:Number(stored.rev)||0});
  let reply;
  try{reply=await deleteOnServer();}
  catch(error){
   if(String(error?.code||'').toUpperCase()!=='OPEN_SESSION')throw error;
   const recovered=await TIPONSync.recoverAttendance();
   if(!recovered?.readOk)throw error;
   await loadCollections();renderTerminalLogs();
   const remaining=memberOpenAttendanceSessions(member.id);
   if(remaining.length)throw Object.assign(Error(describeMemberOpenAttendanceSessions(member,remaining)),{code:'OPEN_SESSION'});
   try{reply=await deleteOnServer();}
   catch(retryError){
    if(String(retryError?.code||'').toUpperCase()==='OPEN_SESSION')
     throw Error('The central server still reports an open session although the full corrected attendance ledger shows none. The private Apps Script open-session helper needs its attendance-correction update. No member data was deleted.');
    throw retryError;
   }
  }
  if(!reply.member||!reply.member.deleted||reply.member.id!==member.id||reply.member.active!==false)
   throw Error('The central server did not confirm Member deletion. No local deletion was applied.');
  const latest=await getOne('members',member.id);
  if(latest?._pendingOp)throw Error('A concurrent edit appeared before deletion. Sync and try again.');
  const tombstone={...latest,...member,...reply.member,orgId:state.orgId,
   deleted:true,active:false,template:null,consentAt:null,faceEnrollmentStatus:'deleted'};
  delete tombstone.descriptors;delete tombstone._pendingOp;
  await OrgDB.rawSave('members',tombstone);
  await loadCollections();renderMembers();renderDashboard();
  TIPONSync.kick();
  showToast('Member deleted centrally. Attendance history remains available in existing logs.','success',7500);
 }catch(error){
  const message=error.code==='ACTION'||
   /unknown action|unsupported action|not implemented/i.test(String(error.message||''))?
   (admin?'Admin deletion requires the current private Apps Script backend. Nothing was deleted.':
    'User Delete requires the private Apps Script memberUserDelete route. Nothing was deleted.'):
   String(error.message||'Central deletion failed. No local deletion was applied.');
  showToast(message,'error',11000);
 }finally{del.disabled=false;}
}
function renderSites(){
 const rows=(state.sites||[]).filter(s=>!s.deleted&&TIPONOrgCore.inScope(state.user,s)).sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));
 const size=6,total=rows.length,pages=Math.max(1,Math.ceil(total/size));state.sitePage=Math.max(1,Math.min(pages,Number(state.sitePage)||1));const start=(state.sitePage-1)*size,page=rows.slice(start,start+size);
 $('siteCards').innerHTML=page.length?page.map(site=>'<tr><td><b>'+esc(site.name)+'</b></td><td>'+esc(site.coop)+'</td><td>'+esc(site.platform||'—')+'</td><td>'+((site.paygroupIds||[]).length?'<button class="tiny-button" data-site-paygroups="'+esc(site.id)+'">View</button>':'—')+'</td><td><div class="site-actions"><button class="tiny-button" data-site-edit="'+esc(site.id)+'">Edit</button><button class="tiny-button delete" data-site-delete="'+esc(site.id)+'">Delete</button></div></td></tr>').join(''):'<tr><td colspan="5"><div class="empty-state">'+pageIcon('pin')+'No Work Locations are available for your approved Cooperative / Business Platform. Select “Add Work Location” to register an authorized GPS site.</div></td></tr>';
 setText('sitePageCount',total?'Showing '+(start+1)+'–'+Math.min(start+size,total)+' of '+total+' work locations':'Showing 0–0 of 0 work locations');setText('sitePage','Page '+state.sitePage+' of '+pages);if($('sitePrev'))$('sitePrev').disabled=state.sitePage<=1;if($('siteNext'))$('siteNext').disabled=state.sitePage>=pages;
}
function openSiteForm(site){
 state.editSite=site||null;$('siteForm').reset();window.TIPONSiteScopes?.reset(site,isAdmin());setText('siteFormTitle',site?'Edit Work Location':'Add Work Location');$('siteRadius').value='150';
 const addressSection=$('siteAddressSection'),addressField=$('siteAddress');
 const addressRequired=isAdmin()||!!site;
 if(addressSection)addressSection.hidden=!addressRequired;
 if(addressField){addressField.required=addressRequired;addressField.setAttribute('aria-required',addressRequired?'true':'false');}
 setText('siteAddressCaption',isAdmin()?'Address':'Address / Site Description');
 if($('adminSitePlaceFind'))$('adminSitePlaceFind').textContent=isAdmin()?'Find Location on Map':'Find on Map';
 if(site){$('siteName').value=site.name;$('siteCoop').value=site.coop;$('siteAddress').value=site.address||'';$('siteLat').value=site.lat;$('siteLng').value=site.lng;$('siteRadius').value=Number(site.radius)||150;}
 window.TIPONPaygroups?.fillSitePicker(site?.paygroupIds||[]);
 updateSiteMap();$('siteDialog').showModal();
}
function updateSiteMap(){
 const latInput=$('siteLat').value.trim(),lngInput=$('siteLng').value.trim();
 const lat=Number(latInput),lng=Number(lngInput);
 const valid=!!latInput&&!!lngInput&&Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180;
 const adminPicker=isAdmin()&&$('siteDialog')?.open;
 if(!valid){
  $('siteOpenMap').hidden=!adminPicker;
  setText('mapCoordLabel',adminPicker?'Choose the exact location on the map or enter coordinates.':'Enter coordinates or use current GPS.');
  if(adminPicker){$('siteMapFrame').hidden=true;window.TIPONAdminSites?.syncFromInputs();}
  else{$('siteMapFrame').hidden=true;$('mapOffline').hidden=false;}
  return;
 }
 setText('mapCoordLabel',lat.toFixed(7)+', '+lng.toFixed(7)+' · '+($('siteRadius').value||150)+' m radius');
 $('siteOpenMap').href='https://www.openstreetmap.org/?mlat='+lat+'&mlon='+lng+'#map=16/'+lat+'/'+lng;
 $('siteOpenMap').hidden=false;
 if(adminPicker){
  if($('siteMapPreview').classList.contains('map-fallback')){
   const box=[lng-.015,lat-.010,lng+.015,lat+.010].join(',');
   const target='https://www.openstreetmap.org/export/embed.html?bbox='+encodeURIComponent(box)+'&layer=mapnik&marker='+lat+'%2C'+lng;
   if($('siteMapFrame').src!==target)$('siteMapFrame').src=target;
   $('siteMapFrame').hidden=false;$('mapOffline').hidden=true;
  }else{
   $('siteMapFrame').hidden=true;
   window.TIPONAdminSites?.syncFromInputs();
  }
  return;
 }
 const zoomLat=.010,zoomLng=.015,box=[lng-zoomLng,lat-zoomLat,lng+zoomLng,lat+zoomLat].join(',');
 if(navigator.onLine){
  const src='https://www.openstreetmap.org/export/embed.html?bbox='+encodeURIComponent(box)+'&layer=mapnik&marker='+lat+'%2C'+lng;
  if($('siteMapFrame').src!==src)$('siteMapFrame').src=src;
  $('siteMapFrame').hidden=false;$('mapOffline').hidden=true;
 }else{$('siteMapFrame').hidden=true;$('mapOffline').hidden=false;}
}
async function saveSiteForm(e){
 e.preventDefault();
 if(!canEdit()&&!isAdmin())return;
 const admin=isAdmin(),previous=state.editSite;
 if(previous?._pendingOp){showToast('This Work Location already has an unconfirmed change. Sync it before editing again.','info',8000);return;}
 const name=$('siteName').value.trim();
 const latText=$('siteLat').value.trim(),lngText=$('siteLng').value.trim();
 const lat=Number(latText),lng=Number(lngText),radius=Number($('siteRadius').value);
 const addressText=$('siteAddress').value.trim();
 if((admin||previous)&&!addressText){showToast('Address is required. Search for a location or enter its address.','error');$('siteAddress').focus();return;}
 const address=addressText||('GPS coordinates: '+latText+', '+lngText);
 if(!name||!latText||!lngText||!Number.isFinite(lat)||!Number.isFinite(lng)||
    Math.abs(lat)>90||Math.abs(lng)>180||!Number.isFinite(radius)||radius<GPS_MIN_RADIUS||radius>2000){
  showToast('Enter a Work Location Name and select valid GPS coordinates.','error');return;
 }
 let pairs;
 try{pairs=window.TIPONSiteScopes?.pairs(previous)||[{coop:$('siteCoop').value,platform:$('sitePlatform').value.trim()}];}
 catch(error){showToast(error.message,'error',8500);return;}
 const validPlatforms=new Set(TIPONOrgCore.platformNames(TIPONPlatforms.names()).map(TIPONOrgCore.platformKey));
 const valid=pairs.length&&pairs.every(p=>TIPONOrgCore.COOPS.includes(p.coop)&&validPlatforms.has(TIPONOrgCore.platformKey(p.platform))&&TIPONOrgCore.inScope(state.user,p));
 if(!valid){showToast('Select approved Cooperatives and Business Platforms.','error');return;}
 const gpsChanged=!!previous&&(Number(previous.lat)!==lat||Number(previous.lng)!==lng||Number(previous.radius)!==radius);
 if(previous&&gpsChanged){
  const open=TIPONOrgCore.project(state.punches.filter(p=>!p.reviewStatus)).filter(p=>p.siteId===previous.id&&p.timeIn&&!p.timeOut);
  if(open.length){showToast('Complete Time Out before changing the existing location geofence.','error',9000);return;}
 }
 const normalized=value=>String(value||'').trim().normalize('NFKC').replace(/\s+/g,' ').toLowerCase();
 const samePair=(site,p)=>site.coop===p.coop&&TIPONOrgCore.platformKey(site.platform)===TIPONOrgCore.platformKey(p.platform);
 // Existing site retains its MPC/BP ID and history. Other selected pairs
 // receive independent site IDs because the central schema is scoped to one pair.
 const proposals=[],seenIds=new Set(),existingInSync=[];
 for(const pair of pairs){
  const current=previous&&samePair(previous,pair)?previous:null;
  const paygroupIds=window.TIPONPaygroups?.validateSiteAssignment(pair.coop,pair.platform,window.TIPONPaygroups.readPicker('sitePaygroupChoices'))||[];
  const samePaygroups=(a,b)=>[...(a||[])].map(String).sort().join('|')===[...(b||[])].map(String).sort().join('|');
  const duplicate=state.sites.find(s=>s.id!==current?.id&&!s.deleted&&samePair(s,pair)&&normalized(s.name)===normalized(name));
  if(duplicate){
   const identical=Math.abs(Number(duplicate.lat)-lat)<.0000001&&Math.abs(Number(duplicate.lng)-lng)<.0000001&&
     Number(duplicate.radius||150)===radius&&normalized(duplicate.address)===normalized(address)&&samePaygroups(duplicate.paygroupIds,paygroupIds);
   if(!identical){showToast('A Work Location named "'+name+'" already exists for '+pair.coop+' / '+pair.platform+'. Edit it instead of creating a duplicate.','error',9500);return;}
   if(duplicate._pendingOp)existingInSync.push(duplicate.id);
   continue;
  }
  const site={id:current?.id||uuid(),name,coop:pair.coop,platform:pair.platform,address,paygroupIds,
    lat,lng,radius,createdAt:current?.createdAt||new Date().toISOString()};
  if(current&&current.name===name&&normalized(current.address)===normalized(address)&&!gpsChanged&&samePaygroups(current.paygroupIds,paygroupIds))continue;
  proposals.push(site);seenIds.add(site.id);
 }
 if(!proposals.length&&!existingInSync.length){
  $('siteDialog').close();showToast('The selected Work Locations already exist with these details.','info');return;
 }
 // Validate every intended pair before writes; do not stage a partial invalid group.
 const submit=$('siteForm').querySelector('[type="submit"],.dialog-actions .btn.primary');
 if(submit)submit.disabled=true;
 const staged=[],allIds=[...existingInSync];let syncResult=null;
 try{
  for(const site of proposals){
   const current=await getOne('sites',site.id);
   if(current?._pendingOp)throw Error('This Work Location already has an unconfirmed change. Sync it before saving another edit.');
   const opId=uuid(),baseRev=Number(current?.rev)||0;
   const local={...site,rev:baseRev,orgId:state.orgId,_pendingOp:opId,pendingEdit:true};
   const op={id:opId,type:'sites',value:site,baseRev,orgId:state.orgId,ownerId:state.user.id,
     createdAt:new Date().toISOString(),everSent:false};
   await new Promise((resolve,reject)=>{
    const tx=db.transaction(['sites','outbox'],'readwrite');
    tx.objectStore('sites').put(local);tx.objectStore('outbox').put(op);
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
   });
   staged.push(site.id);allIds.push(site.id);
  }
  await loadCollections();
  if(!navigator.onLine){
   $('siteDialog').close();renderSites();if(admin)window.TIPONAdminSites?.render();renderDashboard();
   TIPONSync.kick();
   showToast('Work Location saved locally. It will sync automatically when internet returns.','success',7500);
   return;
  }
  // Sending more than one scoped site may require several server batches.
  // Verify each ID after every pass; a generic "sync ok" is never proof.
  let outstanding=allIds.slice();
  for(let attempt=0;attempt<Math.ceil(allIds.length/3)+2&&outstanding.length;attempt++){
   syncResult=await TIPONSync.submitPendingNow();
   outstanding=(await Promise.all(allIds.map(async id=>{
     const site=await getOne('sites',id);
     return site?._pendingOp?id:null;
   }))).filter(Boolean);
   if(!syncResult?.ok)break;
  }
  await loadCollections();
  $('siteDialog').close();renderSites();window.TIPONAdminSites?.render();renderDashboard();
  const confirmed=allIds.length-outstanding.length;
  if(!outstanding.length){
   showToast(confirmed+' Work Location'+(confirmed===1?'':'s')+' confirmed in the central database.','success',7000);
  }else{
   const failed=await Promise.all(outstanding.map(async id=>{
     const site=await getOne('sites',id);return site?._pendingOp?await getOne('outbox',site._pendingOp):null;
   }));
   const needsReview=failed.some(op=>op?.errorCode==='NEEDS_REVIEW'||op?.errorCode==='FORBIDDEN'||op?.errorCode==='CONFLICT');
   const info=needsReview?'Some records need authorized review.': 'Automatic sync remains active for unconfirmed records.';
   // Compact and non-alarming; never paste unrelated server rejection text
   // (for example, an invalid Admin member edit) into the Work Location toast.
   showToast(confirmed+' of '+allIds.length+' Work Locations centrally confirmed. '+info,'info',9000);
  }
 }catch(error){
  await loadCollections().catch(()=>{});
  renderSites();if(admin)window.TIPONAdminSites?.render();
  const count=staged.length;
  if(count)showToast(count+' Work Location change'+(count===1?' was':'s were')+' stored locally; central confirmation is not complete. Open Settings & Offline for sync details.','info',9500);
  else toastError(error,'Could not save Work Location');
 }finally{if(submit)submit.disabled=false;}
}
async function queueWorkLocationDelete(site){
 if(!site||!canEdit()||!TIPONOrgCore.inScope(state.user,site))throw Error('This Work Location is outside your approved scope.');
 if(state.members.some(m=>!m.deleted&&(m.siteId===site.id||(m.siteIds||[]).includes(site.id))))
  throw Error('Reassign members before deleting this Work Location.');
 if(TIPONOrgCore.project(state.punches.filter(p=>!p.deleted&&!p.reviewStatus)).some(r=>r.siteId===site.id&&r.timeIn&&!r.timeOut))
  throw Error('Complete the open Time Out before deleting this Work Location.');
 const stored=await getOne('sites',site.id);
 if(!stored||stored.deleted)return {alreadyDeleted:true};
 if(stored._pendingOp)throw Error('Sync the existing Work Location change before deleting it.');
 const opId=uuid(),original={...stored},value={...stored,id:site.id,deleted:true,active:false,updatedAt:new Date().toISOString()};
 for(const field of ['_row','_pendingOp','syncIssue','descriptors','templateError','pendingDelete'])delete value[field];
 const op={id:opId,type:'siteDeletes',value:{siteId:site.id,site:value,original},baseRev:Number(stored.rev)||0,
  orgId:state.orgId,ownerId:state.user.id,createdAt:new Date().toISOString(),everSent:false};
 const pending={...stored,deleted:true,active:false,pendingDelete:true,_pendingOp:opId};
 await new Promise((resolve,reject)=>{
  const tx=db.transaction(['sites','outbox'],'readwrite');
  tx.objectStore('sites').put(pending);tx.objectStore('outbox').put(op);
  tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
 });
 await loadCollections();renderSites();TIPONSync.kick();
 if(!navigator.onLine){showToast('Deletion queued locally. It will be verified when internet returns.','info',8000);return {pending:true};}
 const result=await TIPONSync.submitPendingNow(),remaining=await getOne('outbox',opId);
 await loadCollections();renderSites();
 if(!remaining){showToast('Work Location deleted and synchronized.','success');return {pending:false};}
 const message=remaining.error||result?.error||'The organization has not confirmed this deletion.';
 showToast((remaining.errorCode==='NEEDS_REVIEW'?'Deletion needs review: ':'Deletion not yet confirmed: ')+message,'error',8500);
 return {pending:true,error:message};
}
async function handleSiteCardsClick(e){
 const edit=e.target.closest('[data-site-edit]'),del=e.target.closest('[data-site-delete]');
 if(edit){const site=state.sites.find(s=>s.id===edit.dataset.siteEdit);if(site)openSiteForm(site);return;}
 if(!del)return;
 const site=state.sites.find(s=>s.id===del.dataset.siteDelete&&!s.deleted);if(!site)return;
 if(!canEdit()||!TIPONOrgCore.inScope(state.user,site)){showToast('This Work Location is outside your approved account scope.','error');return;}
 if(!await confirmAction('Delete Work Location',`Delete ${site.name}? Assigned members must be reassigned first. Attendance history is retained.`))return;
 del.disabled=true;
 try{await queueWorkLocationDelete(site);}
 catch(error){showToast(error.message||String(error),'error',8500);}
 finally{del.disabled=false;}
}



function confirmAction(title,body){
 return new Promise(resolve=>{
  state.confirmResolver=resolve;
  setText('confirmTitle',title);
  setText('confirmBody',body);
  const confirmButton=$('confirmYes');
  // All Confirm actions use the approved green theme. Destructive actions
  // still require this explicit confirmation and retain their warning text.
  confirmButton.classList.add('confirm-success');
  confirmButton.classList.remove('danger-button');
  $('confirmDialog').showModal();
 });
}
function resolveConfirm(answer){if($('confirmDialog').open)$('confirmDialog').close();const r=state.confirmResolver;state.confirmResolver=null;if(r)r(answer);}

// Prefer the live GPS-watch fix already shown on screen when it is recent and accurate.
// Only request another fix when the cached reading is stale or too inaccurate.
function usableAttendanceGPS(gps,now=Date.now(),maxAge=25000){
 return !!gps&&Number.isFinite(gps.latitude)&&Math.abs(gps.latitude)<=90&&
  Number.isFinite(gps.longitude)&&Math.abs(gps.longitude)<=180&&
  Number.isFinite(gps.accuracy)&&gps.accuracy>=0&&gps.accuracy<=GPS_ABSOLUTE_MAX_ACCURACY&&
  Number.isFinite(gps.timestamp)&&Math.abs(now-gps.timestamp)<=maxAge;
}
function readGPS(){return new Promise((resolve,reject)=>{
 const cached=state.lastGPS;
 if(usableAttendanceGPS(cached)){resolve({...cached});return;}
 if(!navigator.geolocation)return reject(Error('This phone/browser has no geolocation capability.'));
 navigator.geolocation.getCurrentPosition(pos=>{
  const gps={latitude:pos.coords.latitude,longitude:pos.coords.longitude,accuracy:pos.coords.accuracy,timestamp:pos.timestamp};
  state.lastGPS=gps;if(state.page==='scanner')renderTerminal();
  // A recent, accurate watch fix is preferable to a newly returned low-accuracy fix.
  if(!usableAttendanceGPS(gps)&&usableAttendanceGPS(cached,Date.now(),30000)){resolve({...cached});return;}
  resolve(gps);
 },error=>{
  // GPS watchPosition may already have delivered a usable fix while this request timed out.
  if(usableAttendanceGPS(state.lastGPS,Date.now(),30000)){resolve({...state.lastGPS});return;}
  const reason={1:'GPS permission denied. Allow location access in browser settings.',2:'Current location unavailable. Try outdoors.',3:'GPS timed out; move to an open area and try again.'}[error.code]||error.message||'GPS failed';
  reject(Error(reason));
 },{enableHighAccuracy:true,timeout:8000,maximumAge:5000});
 });}
function startGPSWatch(){if(!navigator.geolocation){setText('gpsStatusBadge','GPS unavailable');return;}if(state.gpsWatchId!==null)return;state.gpsWatchId=navigator.geolocation.watchPosition(pos=>{state.lastGPS={latitude:pos.coords.latitude,longitude:pos.coords.longitude,accuracy:pos.coords.accuracy,timestamp:pos.timestamp};if(state.page==='scanner')renderTerminal();},err=>{const reason={1:'Allow location access for automatic kiosk verification.',2:'Current location unavailable; move to an open area.',3:'GPS timed out; retry or use Refresh GPS reading.'}[err.code]||'GPS reading unavailable.';setText('gpsStatusBadge','GPS waiting');setText('cameraBottomTag',reason);},{enableHighAccuracy:true,timeout:18000,maximumAge:5000});readGPS().catch(err=>setText('cameraBottomTag',err.message));}
function stopGPSWatch(){if(state.gpsWatchId!==null&&navigator.geolocation){navigator.geolocation.clearWatch(state.gpsWatchId);state.gpsWatchId=null;}}

async function useGpsForSite(){if(isAdmin()){showToast('Administrators select the official site coordinates on the map, not from their current GPS.','info');return;}try{setText('mapCoordLabel','Locating your device…');const gps=await readGPS();$('siteLat').value=gps.latitude.toFixed(7);$('siteLng').value=gps.longitude.toFixed(7);updateSiteMap();showToast(`GPS acquired, accuracy ±${Math.round(gps.accuracy)} m.`,'success');}catch(err){toastError(err,'GPS not available');}}

// Worksite coordinates are captured from device GPS; address geocoding has been removed.
// Time logs and Excel export.
function filteredAttendanceRows(){
 if(!validateAttendanceDateRange('recordFrom','recordTo','recordDateError','exportExcel'))throw Error('To Date cannot be earlier than From Date.');
 const data=TIPONCore.rows(state.punches,state.deviceId),f=sharedAttendanceFilters;
 return TIPONCore.filterRows(data,f.from,f.to,f.site).filter(row=>(!f.coop||row.coop===f.coop)&&(!f.platform||TIPONOrgCore.platformKey(row.platform)===TIPONOrgCore.platformKey(f.platform)));
}
function renderRecords(){
 validateAttendanceDateRange('recordFrom','recordTo','recordDateError','exportExcel');
 if(isAdmin()){return;}
 const old=$('recordSite').value;
 const sites=new Map(state.sites.map(s=>[s.id,s.name]));for(const p of state.punches)if(p.siteId&&!sites.has(p.siteId))sites.set(p.siteId,p.siteName);
 $('recordSite').innerHTML='<option value="">All locations</option>'+[...sites].map(([id,name])=>`<option value="${esc(id)}">${esc(name)}</option>`).join('');
 if(sites.has(old))$('recordSite').value=old;
 try{const data=filteredAttendanceRows();const values=TIPONExport.table(data).slice(1);
 setText('recordCountLabel',`${data.length} paired attendance rows`);
 $('recordRows').innerHTML=values.length?values.map(row=>'<tr>'+row.map(v=>`<td>${esc(v)}</td>`).join('')+'</tr>').join(''):'<tr><td colspan="5"><div class="empty-state">No attendance records for this selection.</div></td></tr>';
 }catch(err){setText('recordCountLabel',err.message);$('recordRows').innerHTML='';}
 if(window.TIPONSync)TIPONSync.render();
}
function fillLogFilter(id,values,placeholder){
 const el=$(id);if(!el)return;const old=el.value,unique=[...new Set(values.filter(Boolean))].sort((x,y)=>String(x).localeCompare(String(y)));
 el.innerHTML='<option value="">'+esc(placeholder)+'</option>'+unique.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join('');
 if(unique.includes(old))el.value=old;
 if(id==='terminalLogPlatform')TIPONPlatforms.fillScoped('terminalLogCoop','terminalLogPlatform',el.value);
}
function resolveAttendancePaygroup(row){
 const groups=(state.paygroups||[]).filter(pg=>pg&&!pg.deleted);
 const norm=value=>String(value||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
 const inScope=pg=>(!row.coop||norm(pg.coop)===norm(row.coop))&&(!row.platform||norm(pg.platform)===norm(row.platform));
 const includes=(values,value)=>(Array.isArray(values)?values:[]).some(item=>norm(item)===norm(value));
 let matches=[];
 const id=String(row.paygroupId||'').trim();
 if(id){matches=groups.filter(pg=>String(pg.id)===id);}
 const name=String(row.paygroup||row.paygroupName||'').trim();
 if(!matches.length&&name){matches=groups.filter(pg=>inScope(pg)&&norm(pg.name||pg.paygroup||pg.paygroupName)===norm(name));}
 const oldCostCenter=String(row.costCenter||row.paygroupCostCenter||row.costCenterSnapshot||'').trim();
 if(!matches.length&&oldCostCenter){matches=groups.filter(pg=>inScope(pg)&&norm(pg.name||pg.paygroup||pg.paygroupName)===norm(oldCostCenter));}
 const department=String(row.department||'').trim(),operationCode=String(row.operationCode||'').trim();
 if(!matches.length&&department&&operationCode){
  matches=groups.filter(pg=>inScope(pg)&&includes(pg.departments,department)&&includes(pg.operationCodes,operationCode));
  
 }
 const centers=[...new Set(matches.map(pg=>String(pg.costCenter||'').trim()).filter(Boolean))];
 const group=matches.length===1?matches[0]:null;
 const groupName=group?String(group.name||group.paygroup||group.paygroupName||''):name;
 const knownNames=new Set(groups.map(pg=>norm(pg.name||pg.paygroup||pg.paygroupName)).filter(Boolean));
 const rawCostCenter=oldCostCenter&&!knownNames.has(norm(oldCostCenter))?oldCostCenter:'';
 const costCenter=group?.costCenter||((centers.length===1)?centers[0]:'')||rawCostCenter;
 return {...row,paygroupId:id||(group?String(group.id):''),paygroup:groupName,costCenter:String(costCenter||'')};
}
function projectTerminalLogEvents(events){
 const sessions=new Map(),rows=[],seenIds=new Set();
 for(const event of [...events].filter(e=>e&&!e.deleted).sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp)||String(a.id).localeCompare(String(b.id)))){
  if(seenIds.has(String(event.id)))continue;seenIds.add(String(event.id));
  const key=String(event.sessionId||event.id),list=sessions.get(key)||[];list.push(event);sessions.set(key,list);
 }
 for(const list of sessions.values()){
  const accepted=list.filter(event=>!event.reviewStatus&&!event.deleted);
  const flagged=list.filter(event=>!!event.reviewStatus&&!event.deleted);
  if(accepted.length){
   try{
    const projected=TIPONOrgCore.project(accepted);
    rows.push(...projected.map(row=>{
     const syncError=accepted.find(event=>event.syncError)?.syncError||'';
     const pending=accepted.some(event=>!event.cloudAck);
     const syncStatus=syncError?'SYNC_RETRY':pending?'PENDING_SYNC':row.timeIn&&!row.timeOut?'OPEN':'SYNCED';
     return {...row,syncStatus,syncError,reviewStatus:''};
    }));
   }catch(error){
    const valid=accepted.filter(event=>Number.isFinite(Date.parse(event.timestamp))&&(event.type==='IN'||event.type==='OUT'));
    const firstIn=valid.find(event=>event.type==='IN'),lastOut=[...valid].reverse().find(event=>event.type==='OUT');
    const source=accepted[0]||{};
    rows.push({key:String(source.sessionId||source.id),memberId:String(source.memberId||''),memberName:source.memberName||'',
     coop:source.coop||'',platform:source.platform||'',siteId:source.siteId||'',location:source.siteName||source.location||'',
     correctionRev:Math.max(0,...accepted.map(event=>Number(event.correctionRev)||0)),
     timeIn:firstIn?.timestamp||'',timeOut:lastOut?.timestamp||'',eventIds:accepted.map(event=>event.id),
     projectionIssue:String(error?.message||'Conflicting attendance events in this session.'),
     syncStatus:accepted.some(event=>!event.cloudAck)?'PENDING_SYNC':'SYNCED',syncError:''});
   }
  }
  for(const event of flagged){
   rows.push({key:'review:'+String(event.id),memberId:String(event.memberId||''),memberName:event.memberName||'',
    coop:event.coop||'',platform:event.platform||'',siteId:event.siteId||'',location:event.siteName||event.location||'',
    paygroupId:String(event.paygroupId||''),paygroup:String(event.paygroup||''),costCenter:String(event.costCenter||''),
    operationCode:String(event.operationCode||''),department:String(event.department||''),
    timeIn:event.type==='IN'?event.timestamp:'',timeOut:event.type==='OUT'?event.timestamp:'',
    eventIds:[event.id],correctionRev:Number(event.correctionRev)||0,syncStatus:'NEEDS_REVIEW',
    reviewStatus:String(event.reviewStatus||'REVIEW'),
    syncError:String(event.syncError||event.error||'This punch was not accepted by the central attendance ledger.')});
  }
 }
 return rows.map(resolveAttendancePaygroup).sort((a,b)=>Date.parse(a.timeIn||a.timeOut)-Date.parse(b.timeIn||b.timeOut)||String(a.key).localeCompare(String(b.key)));
}
function filteredTerminalLogRows(){
 const filters=readSharedAttendanceFilters('logs');
 const from=filters.from,to=filters.to,siteId=filters.site,admin=isAdmin();
 const coop=admin?filters.coop:'',platform=admin?filters.platform:'',search=String($('terminalLogSearch')?.value||'').trim().toLowerCase();
 if(!validateAttendanceDateRange('terminalLogFrom','terminalLogTo','terminalLogDateError','terminalLogExport'))throw Error('To Date cannot be earlier than From Date.');
 const rows=projectTerminalLogEvents(state.punches.filter(p=>!p.deleted)).filter(r=>{
  const stamp=r.timeIn||r.timeOut,day=TIPONCore.phStamp(stamp).slice(0,10);
  // A hidden filter must never expand data beyond the authenticated User MPC/BP
  // or a Physical Kiosk's GPS-approved site list.
  const allowed=admin||TIPONOrgCore.inScope(state.user,r);
  return allowed&&(!from||day>=from)&&(!to||day<=to)&&
   (!search||[r.memberName,r.memberId,memberNumberFor(r.memberId)].join(' ').toLowerCase().includes(search))&&
   (!coop||r.coop===coop)&&(!platform||TIPONOrgCore.platformKey(r.platform)===TIPONOrgCore.platformKey(platform))&&
   (!siteId||r.siteId===siteId);
 });
 // Shared Admin/User Attendance Logs: newest Philippine attendance date first,
 // then latest Time In (or Time Out when no IN exists), before pagination/export.
 const stampKey=row=>String(row.timeIn||row.timeOut||'');
 const dayKey=stamp=>stamp?TIPONCore.phStamp(stamp).slice(0,10):'';
 return rows.sort((a,b)=>{
  const dayA=dayKey(stampKey(a)),dayB=dayKey(stampKey(b));
  if(dayA!==dayB)return dayA>dayB?-1:1;
  const timeA=Date.parse(stampKey(a)),timeB=Date.parse(stampKey(b));
  if(Number.isFinite(timeA)&&Number.isFinite(timeB)&&timeA!==timeB)return timeB-timeA;
  if(Number.isFinite(timeA)!==Number.isFinite(timeB))return Number.isFinite(timeA)?-1:1;
  return String(a.key||'').localeCompare(String(b.key||''));
 });
}
function canCorrectAttendance(){const u=state.user,a=window.TIPONAuth?.current();return !!u&&!!a&&a.account?.id===u.id&&a.orgId===state.orgId&&a.offlineUntil>Date.now()&&(isAdmin()||u.role==='registrar');}
function attendanceMemberName(row,memberNames){
 const current=String(memberNames.get(String(row.memberId))||'').trim();
 const historical=String(row.memberName||'').trim();
 return current||historical||'Name unavailable';
}

function renderTerminalLogs(){
 if(!$('terminalLogRows'))return;
 const sites=[...state.sites],events=state.punches,shared=sharedAttendanceFilters;
 if(isAdmin()){
  fillLogFilter('terminalLogCoop',[...TIPONOrgCore.COOPS,...state.members.map(m=>m.coop),...events.map(p=>p.coop)],'All cooperatives');
  fillLogFilter('terminalLogPlatform',[...state.members.map(m=>m.platform),...sites.map(x=>x.platform),...events.map(p=>p.platform)],'All business platforms');
 }else{
  $('terminalLogCoop').value='';$('terminalLogPlatform').value='';
 }
 const selector=$('terminalLogSite'),selected=selector.value;
 const sitesById=new Map([...sites.map(x=>[x.id,x.name]),...events.filter(p=>p.siteId).map(p=>[p.siteId,p.siteName])]);
 selector.innerHTML='<option value="">All work locations</option>'+
  [...sitesById].map(([id,name])=>'<option value="'+esc(id)+'">'+esc(name||id)+'</option>').join('');
 if(sitesById.has(selected))selector.value=selected;
 if($('dashboardCoop'))fillCoopSelect('dashboardCoop',true);
 for(const [id,value] of [['dashboardFrom',shared.from],['dashboardTo',shared.to],['dashboardCoop',shared.coop],['terminalLogFrom',shared.from],['terminalLogTo',shared.to],['terminalLogCoop',shared.coop],['terminalLogPlatform',shared.platform],['terminalLogSite',shared.site]])if($(id))$(id).value=value;
 try{
  const filteredRows=filteredTerminalLogRows(),pageSize=10;
  const totalPages=Math.max(1,Math.ceil(filteredRows.length/pageSize));
  state.attendancePage=Math.max(1,Math.min(totalPages,Number(state.attendancePage)||1));
  const offset=(state.attendancePage-1)*pageSize,rows=filteredRows.slice(offset,offset+pageSize);
  const memberNames=new Map((state.members||[]).filter(m=>m&&m.id).map(m=>[String(m.id),String(m.name||'').trim()]));
  $('terminalLogRows').innerHTML=rows.length?rows.map(row=>{
   const location=row.location||sitesById.get(row.siteId)||'—';
   const stamp=row.timeIn||row.timeOut;
   const localInput=value=>value?TIPONCore.phStamp(value).replace(' ','T').slice(0,16):'';
   const action=row.syncStatus==='NEEDS_REVIEW'?'<span class="badge red" title="'+esc(row.syncError||'Not accepted by the central server.')+'">Not accepted</span>':canCorrectAttendance()?'<div class="row-inline">'+
     '<button type="button" class="tiny-button" data-attendance-edit="'+esc(row.key)+'" data-in="'+esc(localInput(row.timeIn))+'" data-out="'+esc(localInput(row.timeOut))+'">Edit</button>'+
     '<button type="button" class="tiny-button delete" data-attendance-delete="'+esc(row.key)+'">Delete</button>'+
     '</div>':'—';
   const data=[
    attendanceMemberName(row,memberNames),memberNumberFor(row.memberId),
    stamp?TIPONCore.phStamp(stamp).slice(0,10):'—',
    row.timeIn?TIPONCore.phStamp(row.timeIn).slice(-8):'—',
    row.timeOut?TIPONCore.phStamp(row.timeOut).slice(-8):'—',
    row.timeOut?TIPONCore.phStamp(row.timeOut).slice(0,10):'—',
    row.coop||'—',row.platform||'—',location,row.paygroup||'—',row.costCenter||'—',row.operationCode||'—',row.department||'—'
   ];
   const statusLabel={NEEDS_REVIEW:'Needs review',SYNC_RETRY:'Sync retry',PENDING_SYNC:'Pending sync',OPEN:'Open',SYNCED:'Synced'}[row.syncStatus]||'Unknown';
   const statusClass=row.syncStatus==='NEEDS_REVIEW'?'red':row.syncStatus==='SYNCED'?'green':row.syncStatus==='OPEN'||row.syncStatus==='PENDING_SYNC'||row.syncStatus==='SYNC_RETRY'?'amber':'gray';
   const statusCell='<span class="badge '+statusClass+'"'+(row.syncError?' title="'+esc(row.syncError)+'"':'')+'>'+statusLabel+'</span>';
   return '<tr>'+data.map(value=>'<td>'+esc(value)+'</td>').join('')+'<td>'+statusCell+'</td><td>'+action+'</td></tr>';
  }).join(''):'<tr><td colspan="15"><div class="empty-state">No records are available in this view. Try Reset Filters or Refresh. Stored records will not be erased.</div></td></tr>';
  setText('terminalLogPageCount','Showing '+(filteredRows.length?offset+1:0)+'–'+Math.min(offset+pageSize,filteredRows.length)+' of '+filteredRows.length+' attendance records');
  setText('terminalLogPage','Page '+state.attendancePage+' of '+totalPages);
  if($('terminalLogPrev'))$('terminalLogPrev').disabled=state.attendancePage<=1;
  if($('terminalLogNext'))$('terminalLogNext').disabled=state.attendancePage>=totalPages;
 }catch(err){
  setText('terminalLogCount',err.message);
  setText('terminalLogPageCount','Showing 0 attendance records');
  setText('terminalLogPage','Page 1 of 1');
  if($('terminalLogPrev'))$('terminalLogPrev').disabled=true;
  if($('terminalLogNext'))$('terminalLogNext').disabled=true;
  $('terminalLogRows').innerHTML='<tr><td colspan="15">'+esc(err.message)+'</td></tr>';
 }
}
function attendanceRowByKey(key){
 return projectTerminalLogEvents(state.punches.filter(p=>!p.deleted)).find(row=>String(row.key)===String(key));
}
async function saveAttendanceCorrection(row,changes,reason,deleted=false){
 if(!canCorrectAttendance())throw Error('An approved Administrator or User session is required.');
 const sessionId=String(row.key);
 let existing=(await getAll('outbox')).find(item=>
   item.type==='attendanceCorrections'&&String(item.value?.sessionId)===sessionId&&item.orgId===state.orgId);
 if(existing&&String(existing.ownerId)!==String(state.user.id))
   throw Error('Another account has an unsynchronized edit for this session. Sign in with that account to finish syncing first.');
 let latest=attendanceRowByKey(sessionId)||row;
 if(existing?.everSent){
   const desired={changes:changes||{},delete:!!deleted};
   const prior={changes:existing.value?.changes||{},delete:!!existing.value?.delete};
   const sameIntent=JSON.stringify(desired)===JSON.stringify(prior);
   const detail=String(existing.error||'');
   const definitivelyRejected=existing.errorCode==='NEEDS_REVIEW'&&!!detail;
   if(definitivelyRejected){
     if(sameIntent)throw Error('The earlier edit was rejected by the server: '+detail.slice(0,180)+' Adjust the time, then save again.');
     // A confirmed validation rejection did not change the central ledger.
     // Replace the rejected payload using its original server revision.
     latest=attendanceRowByKey(sessionId)||latest;
   }else{
     setText('attendanceEditStatus','Checking the earlier attendance edit with the central database…');
     const retry=await TIPONSync.retryAttendanceCorrection(existing.id);
     existing=await getOne('outbox',existing.id);
     if(existing){
       const pendingDetail=String(existing.error||retry?.error||'The server has not confirmed the earlier attendance edit yet.');
       throw Error('Earlier attendance edit is still pending: '+pendingDetail.slice(0,220));
     }
     await loadCollections();renderTerminalLogs();renderDashboard();
     if(sameIntent){showToast(deleted?'Attendance deletion synchronized.':'Attendance correction synchronized.','success');$('attendanceEditDialog')?.close();return;}
     latest=attendanceRowByKey(sessionId)||latest;
   }
 }
 let queued=existing;
 const events=state.punches.filter(p=>(latest.eventIds||row.eventIds||[]).includes(p.id));
 if(!events.length)throw Error('Attendance events are not available on this device. Refresh the Attendance Logs and try again.');
 if(!latest.memberId||events.some(p=>String(p.memberId)!==String(latest.memberId)||String(p.sessionId||p.id)!==sessionId))
   throw Error('Attendance records contain conflicting member or session IDs. Refresh the logs before editing.');
 if(events.some(p=>p.requiresSessionResolution&&!p.cloudAck))throw Error('This cross-device session is still downloading. Sync the Attendance Logs, then save again.');
 const op=queued||{id:uuid(),type:'attendanceCorrections',orgId:state.orgId,ownerId:state.user.id,createdAt:new Date().toISOString(),everSent:false};
 const previous=queued?.value?.original;
 op.value={sessionId,memberId:String(latest.memberId),eventIds:events.map(p=>p.id),changes:changes||{},delete:!!deleted,
   reason:String(reason||'').trim(),original:previous||{timeIn:latest.timeIn||'',timeOut:latest.timeOut||''}};
 op.baseRev=queued?Number(queued.baseRev)||0:Number(latest.correctionRev)||0;
 op.orgId=state.orgId;op.ownerId=state.user.id;
 delete op.error;delete op.errorCode;delete op.nextRetryAt;delete op.retryCount;
 await new Promise((resolve,reject)=>{
  const tx=db.transaction(['punches','outbox'],'readwrite'),store=tx.objectStore('punches');
  for(const original of events){
   const p={...original,pendingCorrection:'pending',correctionReason:op.value.reason,correctionRev:op.baseRev};
   if(deleted)p.deleted=true;
   else{
    if(changes.timeIn&&p.type==='IN')p.timestamp=changes.timeIn;
    if(changes.timeOut&&p.type==='OUT')p.timestamp=changes.timeOut;
    if(p.type==='IN'||p.type==='OUT')p.day=todayPH(new Date(p.timestamp));
   }
   p.syncError='';delete p.reviewStatus;store.put(p);
  }
  tx.objectStore('outbox').put(op);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
 });
 await loadCollections();renderTerminalLogs();renderDashboard();
 // Editing must not hold the modal open through the 30-second Apps Script
 // gateway. A local durable save is not a server ACK; report it accurately.
 if(!navigator.onLine){
   showToast('Attendance edit saved locally. It will sync automatically when internet returns.','info',7500);
   TIPONSync.kick();return;
 }
 showToast('Attendance edit saved locally. Syncing with the organization…','info',5500);
 // Queue a real sync immediately, with the existing single-flight protection,
 // but do not block the form or claim success until the correction is ACKed.
 const expectedUser=state.user.id,operationId=op.id;
 void TIPONSync.submitPendingNow().then(async(result)=>{
   const pending=await getOne('outbox',operationId);
   if(state.user?.id!==expectedUser)return;
   if(!pending){
     await loadCollections();renderTerminalLogs();renderDashboard();
     showToast(deleted?'Attendance deletion synchronized.':'Attendance correction synchronized.','success');
   }else if(pending.errorCode==='NEEDS_REVIEW'){
     showToast('Attendance edit needs review: '+String(pending.error||'Server rejected this correction.').slice(0,190),'error',9000);
   }else if(!result?.readOk){
     showToast('Attendance edit is saved locally and will retry. '+String(result?.error||'Sync not completed.').slice(0,170),'info',8500);
   }
 }).catch(error=>{
   if(state.user?.id===expectedUser)showToast('Attendance edit is saved locally. Sync will retry: '+String(error?.message||error).slice(0,170),'info',8500);
 });
}
function editAttendanceFromLog(event){
 const button=event.target.closest('[data-attendance-edit]');if(!button||!canCorrectAttendance())return;
 const row=attendanceRowByKey(button.dataset.attendanceEdit);if(!row)return;
 const stamp=value=>value?TIPONCore.phStamp(value):'';
 const ti=stamp(row.timeIn),to=stamp(row.timeOut),dialog=$('attendanceEditDialog');
 dialog.dataset.sessionId=String(row.key);
 setText('attendanceEditMember',row.memberName||row.memberId);
 $('attendanceEditDate').value=ti.slice(0,10);$('attendanceEditTimeIn').value=ti.slice(11,19);
 $('attendanceEditDateOut').value=to.slice(0,10);$('attendanceEditTimeOut').value=to.slice(11,19);
 for(const id of ['attendanceEditDateOut','attendanceEditTimeOut']){$(id).disabled=false;$(id).required=!!row.timeOut;}
 setText('attendanceEditStatus','');dialog.showModal();$('attendanceEditDate').focus();
}
function attendanceInputStamp(day,time){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!/^\d{2}:\d{2}(:\d{2})?$/.test(time))throw Error('Enter a valid date and time.');
 const input=day+' '+(time.length===5?time+':00':time),date=new Date(input.replace(' ','T')+'+08:00');
 if(!Number.isFinite(date.getTime())||TIPONCore.phStamp(date.toISOString())!==input)throw Error('Enter a valid calendar date and time.');
 return date.toISOString();
}
async function submitAttendanceEdit(event){
 event.preventDefault();if(!canCorrectAttendance())return;
 const row=attendanceRowByKey($('attendanceEditDialog').dataset.sessionId);if(!row)return;
 const button=$('attendanceEditSave');button.disabled=true;
 try{
  const changes={timeIn:attendanceInputStamp($('attendanceEditDate').value,$('attendanceEditTimeIn').value)};
  const outDate=$('attendanceEditDateOut').value,outTime=$('attendanceEditTimeOut').value;
  if(Boolean(outDate)!==Boolean(outTime))throw Error('Enter both Date Time Out and Time Out, or leave both blank for an open session.');
  if(row.timeOut&&!outDate)throw Error('A completed attendance session must retain both Date Time Out and Time Out.');
  if(outDate&&outTime)changes.timeOut=attendanceInputStamp(outDate,outTime);
  if(changes.timeOut&&Date.parse(changes.timeOut)<=Date.parse(changes.timeIn))throw Error('Time Out must be after Time In.');
  if(changes.timeOut&&Date.parse(changes.timeOut)-Date.parse(changes.timeIn)<COOLDOWN_MS)throw Error('Time Out must be at least 90 seconds after Time In.');
  if(Object.values(changes).some(t=>Date.parse(t)>Date.now()+300000))throw Error('Attendance cannot be set in the future.');
  setText('attendanceEditStatus','Saving…');await saveAttendanceCorrection(row,changes,'Attendance edited',false);$('attendanceEditDialog').close();
 }catch(error){setText('attendanceEditStatus',error.message||'Unable to save.');}
 finally{button.disabled=false;}
}
async function deleteAttendanceFromLog(event){
 const button=event.target.closest('[data-attendance-delete]');if(!button||!canCorrectAttendance())return;
 const row=attendanceRowByKey(button.dataset.attendanceDelete);if(!row)return;
 if(!await confirmAction('Delete attendance session?','Delete this attendance session for '+row.memberName+'?'))return;
 try{await saveAttendanceCorrection(row,{},'Attendance deleted',true);}catch(error){showToast(error.message||String(error),'error',8500);}
}

async function exportTerminalLogs(){
 const btn=$('terminalLogExport');try{
  const rows=filteredTerminalLogRows().filter(row=>(row.eventIds||[]).every(id=>{
      const event=state.punches.find(p=>p.id===id);
      return event&&!event.reviewStatus;
    }));
    if(!rows.length){showToast('No valid attendance records to export. Resolve rows marked Sync Error first.','error');return;}
  btn.disabled=true;await new Promise(resolve=>setTimeout(resolve,0));
  const bytes=TIPONExport.xlsx(rows.map(r=>({...r,memberId:memberNumberFor(r.memberId)})));downloadBlob('TIPON_Attendance_'+todayPH()+'.xlsx',new Blob([bytes],{type:TIPONExport.MIME}));
  showToast('Exported '+rows.length+' attendance session(s).','success');
 }catch(err){toastError(err,'Attendance export');}finally{btn.disabled=false;}
}

function loadScript(url,check){if(check())return Promise.resolve();return new Promise((resolve,reject)=>{const old=document.querySelector(`script[data-remote="${url}"]`);if(old)old.remove();const el=document.createElement('script');el.src=url;el.crossOrigin='anonymous';el.dataset.remote=url;el.onload=()=>resolve();el.onerror=()=>reject(Error(`Could not load ${url.split('/').pop()}. Download offline resources while connected.`));document.body.appendChild(el);});}
async function exportExcel(){
 let data;try{if(!validateAttendanceDateRange('recordFrom','recordTo','recordDateError','exportExcel'))throw Error('To Date cannot be earlier than From Date.');data=filteredAttendanceRows();}catch(err){toastError(err,'Export');return;}
 if(!data.length){showToast('No attendance records to export.','error');return;}
 const button=$('exportExcel');button.disabled=true;
 try{
  // Yield once so the disabled button paints before creating the workbook.
  await new Promise(resolve=>setTimeout(resolve,0));
  const bytes=TIPONExport.xlsx(data);
  downloadBlob(`TIPON_Attendance_${todayPH()}.xlsx`,new Blob([bytes],{type:TIPONExport.MIME}));
  showToast(`Exported ${data.length} rows with MemberId, Date, Time In, Time Out, Date Time Out, Paygroup and Operation Code. Unsynced local records are included.`,'success',7500);
 }catch(err){toastError(err,'Excel export failed');}finally{button.disabled=false;}
}
async function loadFaceModels(){
 if(state.modelReady)return;
 if(state.facePromise)return state.facePromise;
 state.facePromise=(async()=>{
   setText('scannerModelState','AI: Loading…');
   await loadScript(FACE_SCRIPT,()=>!!window.faceapi);
   if(!window.faceapi)throw Error('Face recognition library unavailable.');
   await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_ROOT),
      faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODEL_ROOT),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_ROOT)
   ]);
   state.modelReady=true;setText('scannerModelState','AI: Ready');
 })();
 try{await state.facePromise;}catch(e){state.facePromise=null;setText('scannerModelState','AI: Setup required');throw e;}
}
async function getCameraStream(context='scan'){return TIPONCamera.open(context);}
function optionsFace(){return new faceapi.TinyFaceDetectorOptions({inputSize:256,scoreThreshold:.40});}
async function detectFaces(video){return await faceapi.detectAllFaces(video,optionsFace()).withFaceLandmarks(true).withFaceDescriptors();}
function euclidean(a,b){let sum=0;for(let i=0;i<a.length;i++)sum+=(a[i]-b[i])**2;return Math.sqrt(sum);}

function validFaceVector(v){return (Array.isArray(v)||ArrayBuffer.isView(v))&&v.length===128&&Array.from(v).every(Number.isFinite);}
function nearestMember(descriptor,catalog=state.members){
 let best=null,second=null;
 if(!validFaceVector(descriptor))return {best,second};
 for(const member of catalog||[]){
  if(!member||member.deleted||member.active===false||!Array.isArray(member.descriptors))continue;
  let distance=Infinity,support=0,count=0;
  for(const reference of member.descriptors){
   if(!validFaceVector(reference))continue;
   const score=euclidean(reference,descriptor);
   if(!Number.isFinite(score))continue;
   count++;
   distance=Math.min(distance,score);
   if(score<FACE_REFERENCE_SUPPORT_LIMIT)support++;
  }
  if(count<3)continue;
  if(!best||distance<best.distance){
   second=best;
   best={member,distance,support};
  }else if(!second||distance<second.distance){
   second={member,distance,support};
  }
 }
 return {best,second};
}
function faceMatchVerdict(found){
 const best=found?.best,second=found?.second;
 if(!best)return {ok:false,reason:'No eligible enrolled face templates are available.'};
 if(best.distance>=MATCH_LIMIT||best.support<2)
  return {ok:false,reason:'Face verification is not strong enough across the stored enrollment samples.'};
 if(second&&(second.distance<FACE_SECOND_BROAD_LIMIT||second.distance-best.distance<AMBIGUITY_GAP))
  return {ok:false,conflict:true,reason:'More than one member record matches this scan. Ask an Administrator to review the face enrollments.'};
 return {ok:true,member:best.member,distance:best.distance};
}
function faceTemplateCollision(member,catalog=state.members){
 if(!member||!Array.isArray(member.descriptors))return true;
 const vectors=member.descriptors.filter(validFaceVector);
 if(vectors.length<3)return true;
 for(const other of catalog||[]){
  if(!other||other.deleted||other.active===false||String(other.id||'').toLowerCase()===String(member.id||'').toLowerCase())continue;
  for(const ref of (Array.isArray(other.descriptors)?other.descriptors:[])){
   if(validFaceVector(ref)&&vectors.some(v=>euclidean(ref,v)<FACE_TEMPLATE_COLLISION_LIMIT))return true;
  }
 }
 return false;
}
function verifiedFaceEvidence(frames,id,catalog=state.members){
 if(!Array.isArray(frames)||frames.length!==FACE_CONFIRM_FRAMES)return false;
 const member=(catalog||[]).find(m=>String(m.id)===String(id));
 if(!member||member.deleted||member.active===false||faceTemplateCollision(member,catalog))return false;
 return frames.every(vector=>{
  const verdict=faceMatchVerdict(nearestMember(vector,catalog));
  return verdict.ok&&String(verdict.member.id)===String(id);
 });
}

/* Duplicate checks for enrollment use available synced templates; attendance matching is unchanged. */
const ENROLLMENT_DUPLICATE_FACE_DISTANCE=0.50;
function findEnrolledFaceConflict(samples,excludeId='',catalog=state.members){
 const vectors=(Array.isArray(samples?.[0])?samples:[samples]).filter(v=>v&&v.length===128);
 if(!vectors.length)return null;
 let match=null;
 for(const member of catalog||[]){
  if(!member||member.deleted||String(member.id||'').toLowerCase()===String(excludeId||'').toLowerCase())continue;
  if(!Array.isArray(member.descriptors))continue;
  for(const reference of member.descriptors){
   if(!reference||reference.length!==128)continue;
   for(const sample of vectors){
    const distance=euclidean(reference,sample);
    if(Number.isFinite(distance)&&distance<ENROLLMENT_DUPLICATE_FACE_DISTANCE&&(!match||distance<match.distance)){
     match={member,distance};
    }
   }
  }
 }
 return match;
}

async function startScanner(){if(!hasTerminalSession()){showToast('Face Terminal is available to approved user accounts and authorized kiosks, not the administrator screen.','error');return;}if(state.scanning||state.scanBusy)return;const run=(state.scanRun||0)+1;state.scanRun=run;const enrolled=state.members.filter(m=>m.active!==false&&!m.deleted&&m.descriptors?.length>=3).length;
 startGPSWatch();state.scanBusy=true;$('startCamera').disabled=true;updateScanResult('Preparing camera…','Loading available cameras and automatic GPS verification.','neutral');
 try{
   await loadFaceModels();if(!hasTerminalSession()||state.scanRun!==run||state.page!=='scanner'||document.hidden)return;const stream=await getCameraStream();if(!hasTerminalSession()||state.scanRun!==run||state.page!=='scanner'||document.hidden){stream.getTracks().forEach(t=>t.stop());return;}state.scanStream=stream;
   const v=$('scanVideo');v.srcObject=stream;await v.play();await waitForCameraFrame(v);
   if(!hasTerminalSession()||state.scanRun!==run||state.page!=='scanner'||document.hidden){
     stream.getTracks().forEach(t=>t.stop());if(v.srcObject===stream){v.pause();v.srcObject=null;}if(state.scanStream===stream)state.scanStream=null;return;
   }
   $('cameraIdle').hidden=true;$('startCamera').hidden=true;$('stopCamera').hidden=false;
   state.scanning=true;state.scanArmed=true;state.scanCandidate=null;state.scanCandidateCount=0;state.scanCandidateEvidence=[];state.scanAbsentCount=0;state.scanRetryAt=0;state.scanRetryCount=0;
   setText('cameraTopTag',TIPONCamera.label('scan').toUpperCase()+' SCANNING');setText('cameraBottomTag','Scanning automatically — no capture button');
   updateScanResult(enrolled?'Scanning for member':'No enrolled faces',enrolled?'Position one face in the frame. Eligible members are checked against their assigned GPS worksite.':'Camera is live. Enroll member face templates to enable attendance.','neutral');
   scanTick();
 }catch(err){toastError(err,'Scanner unavailable');updateScanResult('Scanner unavailable',err.message,'error');await stopScanner();}
 finally{state.scanBusy=false;$('startCamera').disabled=false;}
}
async function stopScanner(){state.scanRun=(state.scanRun||0)+1;state.scanning=false;state.scanCandidate=null;state.scanCandidateCount=0;state.scanCandidateEvidence=[];state.scanRetryAt=0;state.scanRetryCount=0;stopGPSWatch();if(state.scanTimer){clearTimeout(state.scanTimer);state.scanTimer=null;}const v=$('scanVideo');v.pause();v.srcObject=null;if(state.scanStream){state.scanStream.getTracks().forEach(t=>t.stop());state.scanStream=null;}
 $('cameraIdle').hidden=false;$('startCamera').hidden=state.user?.role==='kiosk';$('stopCamera').hidden=true;setText('cameraTopTag','AWAITING CAMERA');setText('cameraBottomTag','Camera will start automatically when the kiosk opens');
}
async function scanTick(){if(!state.scanning)return;if(!hasTerminalSession()){await stopScanner();updateScanResult('Sign in required','Face Terminal is only for a current approved user or kiosk session.','error');return;}const run=state.scanRun;
 try{
  const video=$('scanVideo');if(video.readyState>=2&&!state.scanBusy){
   const faces=await detectFaces(video);
   if(!state.scanning||state.scanRun!==run)return;
   if(faces.length===0){
    state.scanCandidate=null;state.scanCandidateCount=0;state.scanCandidateEvidence=[];
    state.scanAbsentCount++;
    if(state.scanAbsentCount>=3){state.scanArmed=true;state.lastRecognized=null;}
    setText('cameraBottomTag','Looking for one face…');
   }else if(faces.length!==1){
    state.scanCandidate=null;state.scanCandidateCount=0;state.scanCandidateEvidence=[];state.scanAbsentCount=0;
    updateScanResult('Multiple faces detected','Only one member may be in the frame.','error');
    setText('cameraBottomTag','Only one face is allowed');
   }else{
    state.scanAbsentCount=0;
    const descriptor=faces[0].descriptor;
    const verdict=faceMatchVerdict(nearestMember(descriptor));
    if(!verdict.ok){
      state.scanCandidate=null;state.scanCandidateCount=0;state.scanCandidateEvidence=[];
      updateScanResult(verdict.conflict ? 'Face enrollment review needed' : 'Face identity not verified',
        verdict.reason + ' No attendance was recorded.', 'error');
      setText('cameraBottomTag',verdict.conflict ? 'Ask an Administrator to review enrollment' : 'Center your face and hold still');
    }else{
      const member=verdict.member;
      if(!state.scanArmed&&state.lastRecognized!==member.id)state.scanArmed=true;
      if(!state.scanArmed){
        setText('cameraBottomTag','Scan checked. Move away from camera before trying again.');
      }else{
        if(state.scanCandidate===member.id){
          state.scanCandidateCount++;state.scanCandidateEvidence.push(Array.from(descriptor));
        }else{
          state.scanCandidate=member.id;state.scanCandidateCount=1;
          state.scanCandidateEvidence=[Array.from(descriptor)];
        }
        setText('cameraBottomTag','Verifying identity · frame '+state.scanCandidateCount+'/'+FACE_CONFIRM_FRAMES);
        if(state.scanCandidateCount>=FACE_CONFIRM_FRAMES){
          const evidence=state.scanCandidateEvidence.slice(0,FACE_CONFIRM_FRAMES);
          state.scanCandidate=null;state.scanCandidateCount=0;state.scanCandidateEvidence=[];
          if(!verifiedFaceEvidence(evidence,member.id)){
            state.scanArmed=false;state.lastRecognized=member.id;
            updateScanResult('Face enrollment conflict',
              'Stored member face templates overlap or are inconsistent. No attendance was recorded. Ask an Administrator to check both member records and re-enroll correctly.','error');
            setText('cameraBottomTag','Face conflict · Administrator review required');
          }else{
            state.scanArmed=false;state.lastRecognized=member.id;
            await recordRecognizedFace(member,verdict.distance,evidence);
          }
        }
      }
    }
   }
  }
 }catch(e){console.error('Face recognition tick',e);playTerminalSound('error');updateScanResult('Camera processing issue',e.message,'error');}
 finally{if(state.scanning&&state.scanRun===run)state.scanTimer=setTimeout(scanTick,SCAN_DELAY_MS);}
}
async function transitionWithAttendanceRecovery(punches,memberId,mode,centralReadOk,clock=()=>Date.now()){
 try{return TIPONCore.transition(punches,memberId,mode,clock(),COOLDOWN_MS);}
 catch(error){
  const message=String(error?.message||error);
  const missingOpen=String(mode).toLowerCase()==='out'&&/Already timed out today|No open Time In to close/.test(message);
  if(!missingOpen||!centralReadOk||!navigator.onLine||typeof window.TIPONSync?.recoverAttendance!=='function')throw error;
  updateScanResult('Refreshing attendance ledger','The selected Time Out could not find its open Time In locally. Rechecking the complete central attendance history.','neutral');
  const recovered=await window.TIPONSync.recoverAttendance();
  if(!recovered?.readOk)throw Error('The central attendance ledger could not be fully refreshed. No Time Out was recorded. Keep this terminal online, select Sync Now, and retry.');
  const memberEvents=state.punches.filter(p=>(p.orgId===state.orgId||!p.orgId)&&String(p.memberId)===String(memberId));
  try{return TIPONCore.transition(memberEvents,memberId,mode,clock(),COOLDOWN_MS);}
  catch(retryError){
   const key=p=>String(p.sessionId||p.id);
   const hasLaterAcceptedOut=input=>memberEvents.some(p=>p&&!p.deleted&&!p.reviewStatus&&p.type==='OUT'&&key(p)===key(input)&&Date.parse(p.timestamp)>Date.parse(input.timestamp));
   const flaggedOpen=memberEvents.some(p=>p&&!p.deleted&&p.type==='IN'&&!!p.reviewStatus&&!hasLaterAcceptedOut(p));
   if(flaggedOpen)throw Error('The Time In shown in Attendance Logs is flagged for review and is not an accepted attendance session. It cannot be closed until an Administrator reviews or corrects it. No new punch was recorded.');
   const outOfScopeOpen=memberEvents.some(p=>p&&!p.deleted&&!p.reviewStatus&&p.type==='IN'&&p.orgId&&p.orgId!==state.orgId&&!hasLaterAcceptedOut(p));
   if(outOfScopeOpen)throw Error('An open Time In shown in Attendance Logs is outside this organization’s verified ledger. No Time Out was recorded. Ask an Administrator to reconcile the record.');
   throw retryError;
  }
 }
}

function canQueueUnresolvedTimeOut(mode,online,centralReadOk,error){
 // Only a missing local Time In may use the offline/cross-device resolution
 // path. "Already timed out" must never be converted into another OUT punch.
 return mode==='out'&&(!online||!centralReadOk)&&
  /No Time In on this device/.test(String(error?.message||''));
}

/* A slow full-catalog poll must not block local biometric capture. Reuse the
 * currently running sync (if any), limit the preflight wait, and allow the
 * usual authenticated backend to validate queued records asynchronously. */
async function fastAttendanceLedgerRead(maxWaitMs=20000,memberId=''){
 if(!navigator.onLine)return {ok:false,readOk:false,offline:true};
 let timer;
 const pending=Promise.resolve().then(()=>TIPONSync.checkAttendance ? TIPONSync.checkAttendance(memberId) : TIPONSync.run()).catch(error=>({
  ok:false,readOk:false,code:error?.code||'SYNC',error:String(error?.message||error)
 }));
 const cutoff=new Promise(resolve=>{
  timer=setTimeout(()=>resolve({ok:false,readOk:false,timedOut:true}),maxWaitMs);
 });
 try{return await Promise.race([pending,cutoff]);}
 finally{clearTimeout(timer);}
}
async function recordRecognizedFace(member,faceDistance,faceEvidence){
 // scanTick verified this evidence immediately before calling. Recheck after the asynchronous directory refresh below.
 if(member.active===false||member.deleted){playTerminalSound('error');speakTerminal('Attendance error. This member is inactive.','error','inactive');showToast('This member is inactive.','error');return;}
 if(!hasTerminalSession()){speakTerminal('Attendance error. Sign in or authorize this kiosk again.','error','session');showToast('Sign in or authorize this kiosk again.','error');return;}
 if(state.scanBusy)return;state.scanBusy=true;let mode=state.scanMode;const run=state.scanRun,actorId=state.user.id;
 let centralReadOk=false;
 document.querySelectorAll('.mode-option').forEach(b=>b.disabled=true);
 // Start GPS and the central attendance check in parallel; the cached GPS
 // watch value is used instantly when accurate and recent.
 const gpsOutcome=readGPS().then(gps=>({gps}),error=>({error}));
 try{
  updateScanResult('Checking attendance records', 'Verifying the member’s latest Time In and Time Out.');
  const refreshed=await fastAttendanceLedgerRead(20000,member.id);
  centralReadOk=!!refreshed?.readOk;
  if(!centralReadOk&&['AUTH','ACCOUNT','DEVICE_DISABLED','FORBIDDEN','PROTOCOL'].includes(String(refreshed?.code||'').toUpperCase()))
   throw Object.assign(Error(refreshed.error||'Attendance account must reconnect.'),{code:refreshed.code});
  // While connected, never create a punch from a stale local ledger. A fresh
  // server read is required so another kiosk's open Time In blocks duplicates.
  // Offline punching remains available and is reconciled by Apps Script later.
  if(navigator.onLine&&!centralReadOk)
   throw Error('Attendance verification did not complete. No punch was recorded. Check Settings & Offline for sync status, then step back and scan again.');
  if(!verifiedFaceEvidence(faceEvidence,member.id))
   throw Error('Face identity could not be verified against the latest directory. Attendance was NOT recorded. Ask an Administrator to check enrollment.');
  member=state.members.find(m=>m.id===member.id);
  if(!member)throw Error('Verified member is missing from the current directory. No attendance recorded.');
  let tx,needsSessionResolution=false;
  const relevantPunches=state.punches.filter(p=>(p.orgId===state.orgId||!p.orgId)&&String(p.memberId)===String(member.id));
  try{tx=await transitionWithAttendanceRecovery(relevantPunches,member.id,mode,centralReadOk);}
  catch(error){
   if(canQueueUnresolvedTimeOut(mode,navigator.onLine,centralReadOk,error)){
    tx={type:'OUT',last:null,mode:'out'};needsSessionResolution=true;
   }else throw error;
  }
  mode=tx.mode||mode;
  if(tx.dateSwitched){
   state.scanMode=mode;
   document.querySelectorAll('.mode-option').forEach(button=>{
    const active=button.dataset.mode===mode;
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
   });
   setText('cameraBottomTag','New Philippine date detected. Starting today with TIME IN.');
   showToast('Your previous Time Out was '+tx.previousDay+'. Switched to Time In for '+tx.currentDay+'.','info',7000);
  }
  let assignedSites=sitesForMember(member);
  if(!assignedSites.length)throw Error('This member has no assigned work location.');
  if(tx.type==='OUT'&&tx.last){
   // A metadata reassignment must not strand an existing shift at its original site.
   const original=state.sites.find(s=>s.id===tx.last.siteId)||await getOne('sites',tx.last.siteId);
   const canonical=original?.mergedIntoSiteId&&state.sites.find(s=>s.id===original.mergedIntoSiteId);
   if(!original||(original.deleted&&!canonical))throw Error('The original Time In work location is unavailable. Refresh Work Locations.');
   assignedSites=[original.deleted?{...original,deleted:false,rev:Number(original.mergedFromRev)||Math.max(0,Number(original.rev)-1)}:original];
  }
  assignedSites=assignedSites.filter(site=>TIPONOrgCore.inScope(state.user,site));
  if(!assignedSites.length)throw Error('No assigned work location is available to this attendance account.');
  updateScanResult('Face recognized',`${member.name} · ${member.id}. Checking current GPS against assigned work location(s)…`);
  const gpsResult=await gpsOutcome;
  if(gpsResult.error)throw gpsResult.error;
  const gps=gpsResult.gps;
  if(!state.scanning||state.scanRun!==run||state.user?.id!==actorId||!hasTerminalSession()||document.hidden)throw Error('Scanner or session changed before GPS verification completed. Retry with the current camera.');
  if(!Number.isFinite(gps.accuracy)||gps.accuracy<0||Math.abs(Date.now()-gps.timestamp)>30000)throw Error('GPS fix is missing, stale, or invalid. Retry outdoors.');
  const candidates=assignedSites.map(site=>({site,distance:distanceM(site.lat,site.lng,gps.latitude,gps.longitude)})).sort((x,y)=>x.distance-y.distance);
  const match=candidates.find(x=>{
   const radius=Number(x.site.radius)||150;
   return x.distance<=radius&&gps.accuracy<=gpsAccuracyLimit(radius);
  });
  if(!match){
   const inRadius=candidates.find(x=>x.distance<=(Number(x.site.radius)||150));
   if(inRadius){
    const radius=Number(inRadius.site.radius)||150,required=gpsAccuracyLimit(radius);
    throw Error(`GPS accuracy ${Math.round(gps.accuracy)} m is too poor for this ${radius} m worksite radius. Required: ${required} m or better.`);
   }
   const closest=candidates[0],radius=Number(closest.site.radius)||150;
   throw Error(`Face recognized: ${member.name}. Nearest assigned work location is ${Math.round(closest.distance)} m away; maximum allowed is ${radius} m.`);
  }
  const {site,distance}=match;
  let paygroupSelection={paygroupId:'',paygroup:'',operationCode:'',department:''};
  if(tx.type==='IN'){
   if(window.TIPONPaygroups){
    if((member.paygroupIds||[]).length){
     updateScanResult('Checking assigned Paygroups',member.name+' · Verifying the Paygroup selection required for Time In.','neutral');
    }
    paygroupSelection=await window.TIPONPaygroups.chooseForTimeIn(member,site);
    if(!paygroupSelection)throw Error('Time In cancelled. Select an Operation Code before recording attendance.');
   }else if((member.paygroupIds||[]).length){
    throw Error('Paygroup selection is unavailable. Refresh the Face Terminal before recording Time In.');
   }
  }else if(tx.type==='OUT'&&tx.last){
   // Time Out inherits the exact Paygroup and Operation Code selected at Time In.
   // No Operation Code selection is requested again.
   paygroupSelection={paygroupId:String(tx.last.paygroupId||''),paygroup:String(tx.last.paygroup||''),operationCode:String(tx.last.operationCode||''),department:String(tx.last.department||'')};
  }
  // Timestamp the punch only after any required Operation Code button is clicked.
  const stamp=new Date();
  // One bounded preflight was already attempted; a second full sync would
  // delay every punch. The server still checks queued records for duplicates.
  const punch={id:uuid(),orgId:state.orgId,siteRev:site.rev||0,deviceId:state.deviceId,timestamp:stamp.toISOString(),day:todayPH(stamp),type:tx.type,
    memberId:member.id,memberName:member.name,coop:member.coop,platform:site.platform,paygroupId:paygroupSelection.paygroupId,paygroup:paygroupSelection.paygroup,costCenter:String((state.paygroups||[]).find(pg=>String(pg.id)===String(paygroupSelection.paygroupId))?.costCenter||''),operationCode:paygroupSelection.operationCode,department:paygroupSelection.department,recordedById:state.user.id,siteId:site.id,siteName:site.name,requiresSessionResolution:needsSessionResolution,
    siteLat:site.lat,siteLng:site.lng,radius:Number(site.radius)||150,lat:gps.latitude,lng:gps.longitude,
    accuracy:gps.accuracy,distance,faceDistance,performedBy:state.user.username||state.user.name};
  await commitPunch(punch,mode);state.scanRetryAt=0;state.scanRetryCount=0;TIPONAuth?.touchActivity?.();
  const statePunchIndex=state.punches.findIndex(item=>String(item.id)===String(punch.id));
  if(statePunchIndex>=0)state.punches[statePunchIndex]=punch;else state.punches.unshift(punch);
  renderTerminal();if(state.page==='terminalLogs')renderTerminalLogs();if(state.page==='dashboard')renderDashboard();
  const syncPending=!centralReadOk;
  updateScanResult(`TIME ${punch.type} saved locally`,`${member.name} | ${member.memberNumber||member.id} | ${site.name} | ${displayTime(stamp)}. Stored on this device; automatic central sync follows.${syncPending?' Central confirmation pending.':''}`,'success');
  playTerminalSound('success');speakTerminal('Time '+(punch.type==='IN'?'in':'out')+' recorded for '+member.name+'.','success','punch:'+punch.id);showToast(`${member.name}: TIME ${punch.type} recorded.${syncPending?' Sync pending.':''}`,'success');
  if(navigator.vibrate){try{navigator.vibrate(80);}catch{}}
  // Queue another cycle if a poll is already running, and keep scanning responsive.
  window.TIPONSync?.kick();
 }catch(err){
   const message=String(err?.message||err);
   const retryableGps=/GPS timed out|Current location unavailable|GPS fix is missing, stale, or invalid|GPS accuracy \d+ m is too poor|Nearest assigned work location is \d+ m away/i.test(message);
   state.scanArmed=false;state.lastRecognized=member.id;state.scanCandidate=null;
   state.scanCandidateCount=0;state.scanCandidateEvidence=[];state.scanLiveness=null;state.livenessProof=null;
   // Retry transient GPS once; every retry still repeats face verification,
   // location-radius and server duplicate checks.
   if(retryableGps&&Number(state.scanRetryCount||0)<1){
    state.scanRetryCount=Number(state.scanRetryCount||0)+1;
    state.scanRetryAt=Date.now()+2500;
    setText('cameraBottomTag','GPS reading was not reliable. Retrying once in 3 seconds; keep your face in frame.');
   }else{
    state.scanRetryAt=0;
    if(!retryableGps)state.scanRetryCount=0;
   }
   playTerminalSound('error');updateScanResult('Attendance NOT recorded',message,'error');
   if(/assigned work location|nearest assigned|150 m|same assigned work location/i.test(message))speakTerminal('Not In Assigned Location','error','location');
  }
 finally{state.scanBusy=false;document.querySelectorAll('.mode-option').forEach(b=>b.disabled=false);}
}
function commitPunch(punch,mode){return new Promise((resolve,reject)=>{
 const tx=db.transaction('punches','readwrite'),store=tx.objectStore('punches');let problem;
 const fail=error=>{problem=error||Error('Unable to read this member attendance history.');try{tx.abort();}catch{}};
 const commit=records=>{try{
   const previous=TIPONCore.normalize((records||[]).filter(p=>(p.orgId===state.orgId||!p.orgId)&&String(p.memberId)===String(punch.memberId)&&!p.reviewStatus),state.deviceId);
   let action;
   if(punch.requiresSessionResolution&&mode==='out')action={type:'OUT',last:null};
   else action=TIPONCore.transition(previous,punch.memberId,mode,Date.parse(punch.timestamp),COOLDOWN_MS);
   if(action.type==='OUT'&&action.last&&action.last.siteId!==punch.siteId)throw Error('Time Out must be recorded at the same assigned work location as Time In.');
   punch.sessionId=action.type==='IN'?punch.id:(action.last?.sessionId||'');
   if(action.type==='OUT'&&action.last)punch.siteName=action.last.siteName;
   store.add(punch);
  }catch(error){fail(error);}};
 if(store.indexNames.contains('memberId')){
  const index=store.index('memberId'),memberKey=String(punch.memberId),keys=[memberKey];
  if(/^\d+$/.test(memberKey)&&Number.isSafeInteger(Number(memberKey)))keys.push(Number(memberKey));
  let pending=keys.length;const records=[];
  for(const key of keys){
   const request=index.getAll(key);
   request.onsuccess=()=>{records.push(...request.result);pending--;if(!pending)commit([...new Map(records.map(item=>[String(item.id),item])).values()]);};
   request.onerror=()=>fail(request.error);
  }
 }else{
  const request=store.getAll();request.onsuccess=()=>commit(request.result);request.onerror=()=>fail(request.error);
 }
 tx.oncomplete=resolve;tx.onabort=()=>reject(problem||tx.error||Error('Attendance transaction aborted.'));tx.onerror=()=>reject(tx.error);
});}
function eyeAspectRatio(points,indices){
 const p=indices.map(i=>points[i]);if(p.some(x=>!x))return null;
 const d=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y),width=d(p[0],p[3]);return width?((d(p[1],p[5])+d(p[2],p[4]))/(2*width)):null;
}
function blinkRatio(face){
 const p=face?.landmarks?.positions;if(!Array.isArray(p)||p.length<48)return null;
 const l=eyeAspectRatio(p,[36,37,38,39,40,41]),r=eyeAspectRatio(p,[42,43,44,45,46,47]);
 return l==null||r==null?null:(l+r)/2;
}
// The previous fixed .17/.22 rule often missed normal (<300ms) blinks on
// slower computers. Calibrate per face and sample quickly without removing the
// live blink requirement. This is a basic liveness check, not spoof-proof.
function advanceEnrollmentBlink(ratio,now=Date.now()){
 if(!Number.isFinite(ratio)||ratio<0.045||ratio>0.60)
  return 'Eye landmarks unclear. Move closer and face the camera in good lighting.';
 const sample=state.enrollBlinkOpen||0;
 if(!state.enrollBlinkClosed){
  if(ratio>=0.10&&ratio<=0.50){
   state.enrollBlinkOpen=Math.max(sample*0.995,ratio);
   state.enrollBlinkBaselineFrames=(state.enrollBlinkBaselineFrames||0)+1;
  }
  if((state.enrollBlinkBaselineFrames||0)<2)
   return 'Keep both eyes open and centered briefly to calibrate blink detection.';
  const baseline=state.enrollBlinkOpen;
  if(ratio<Math.max(0.07,baseline*0.80)&&ratio<baseline*0.85){
   state.enrollBlinkClosed=true;state.enrollBlinkClosedAt=now;
   return 'Closed eyes detected. Open your eyes to confirm the live blink.';
  }
  return 'Face detected. Close BOTH eyes for one second, then open them.';
 }
 const elapsed=now-(state.enrollBlinkClosedAt||now);
 if(elapsed>4500){
  state.enrollBlinkClosed=false;
  return 'Blink timed out. Keep your face centered and blink slowly again.';
 }
 const open=state.enrollBlinkOpen||0.23;
 if(elapsed>80&&ratio>Math.max(0.10,open*0.84)){
  state.enrollBlinkSeen=true;
  return 'Live blink verified. Turn slightly left and right for three face samples.';
 }
 return 'Keep opening your eyes until the live blink check is confirmed.';
}
async function beginEnrollment(){
 if(!canEdit())return;
 if(state.scanBusy){showToast('Wait for the current attendance check to finish.','info');return;}
 await stopScanner();
 const existing=state.editMember;
 if(existing?.active!==false&&existing?.descriptors?.length>=3&&
    !TIPONOrgCore.inScope(state.user,existing)&&!existing.workLocationReassignmentRequired){
  showToast('Only an authorized User in this member\'s current Cooperative/Business Platform can replace this face.','error');return;
 }
 const fullName=memberNameFromFields();
  if(!fullName||!$('memberId').value.trim()){showToast('Enter Member ID, Last Name and First Name first.','error');return;}
  $('memberName').value=fullName;
 // Clicking Enroll face is the explicit acknowledgement shown beside the approved biometric privacy notice.
 state.consentAcknowledgedAt=new Date().toISOString();
 if($('memberDialog').open)$('memberDialog').close();if(!$('enrollDialog').open)$('enrollDialog').showModal();state.enrollActive=true;state.enrollCollected=[];state.enrollBlinkClosed=false;state.enrollBlinkSeen=false;state.enrollBlinkOpen=0;state.enrollBlinkBaselineFrames=0;state.enrollBlinkClosedAt=0;
 const run=(state.enrollRun||0)+1;state.enrollRun=run;TIPONCamera.render();
 setText('enrollCount','0 / 3 samples');setText('enrollStatus','Position one face in the frame. Three samples will capture automatically. No blink or button press is required.');$('enrollProgress').style.width='0%';$('retryEnrollment').hidden=true;
 try{await loadFaceModels();if(!state.enrollActive||state.enrollRun!==run)return;
  const stream=await getCameraStream('enroll');if(!state.enrollActive||state.enrollRun!==run||document.hidden){stream.getTracks().forEach(t=>t.stop());return;}state.enrollStream=stream;const v=$('enrollVideo');v.srcObject=stream;await v.play();await waitForCameraFrame(v);enrollTick();
 }catch(err){state.enrollStream?.getTracks().forEach(track=>track.stop());state.enrollStream=null;$('enrollVideo').pause();$('enrollVideo').srcObject=null;setText('enrollStatus',err.message);$('retryEnrollment').hidden=false;toastError(err,'Enrollment camera');}
}
async function enrollTick(){if(!state.enrollActive)return;const run=state.enrollRun;
 try{
  const v=$('enrollVideo');if(v.readyState>=2){const faces=await detectFaces(v);
   if(!state.enrollActive||state.enrollRun!==run)return;
   if(faces.length!==1){setText('enrollStatus',faces.length?'Only one face may be in view.':'Center one face inside the frame.');}
   else{
     const descriptor=Array.from(faces[0].descriptor);
     if(findEnrolledFaceConflict([descriptor],enrollmentMemberKey())){
       setText('enrollStatus','Face is already enrolled under another Member ID. Enrollment blocked.');
       showToast('This face cannot be enrolled under another name.','error',8000);
       $('retryEnrollment').hidden=false;await stopEnrollment(true);return;
     }
     const ratio=blinkRatio(faces[0]);
     if(!state.enrollBlinkSeen){
       setText('enrollStatus',advanceEnrollmentBlink(ratio));
     }else{
       // Every frame was already checked for collisions before the blink test.
       const previous=state.enrollCollected.at(-1);
       if(previous&&euclidean(previous,descriptor)<.023){
         setText('enrollStatus',state.enrollCollected.length===1?'Turn slightly left for a distinct sample.':'Turn slightly right for a distinct sample.');
       }else{
         state.enrollCollected.push(descriptor);playTerminalSound('success');setText('enrollCount',`${state.enrollCollected.length} / 3 samples`);
         setText('enrollStatus',state.enrollCollected.length===1?'Sample 1 saved. Turn slightly right.':state.enrollCollected.length===2?'Sample 2 saved. Look toward the camera again.':'3 samples collected.');
         $('enrollProgress').style.width=`${state.enrollCollected.length/3*100}%`;
         if(state.enrollCollected.length===3){
           if(findEnrolledFaceConflict(state.enrollCollected,enrollmentMemberKey())){
             setText('enrollStatus','Duplicate face detected. Enrollment blocked.');
             $('retryEnrollment').hidden=false;await stopEnrollment(true);return;
           }
           state.pendingDescriptors=state.enrollCollected;state.faceReplacementPending=!!state.editMember?.template;setText('enrollFaceLabel','Verified · 3 Live Samples Ready to Save');
           playTerminalSound('success');showToast('Live face enrollment complete. Save the member record next.','success');await finishEnrollment(false);return;
         }
       }
     }
   }
  }
 }catch(err){setText('enrollStatus',`Recognition error: ${err.message}`);$('retryEnrollment').hidden=false;}
 if(state.enrollActive&&state.enrollRun===run)state.enrollTimer=setTimeout(enrollTick,state.enrollBlinkSeen?220:90);
}
async function stopEnrollment(keepOpen=false){state.enrollRun=(state.enrollRun||0)+1;state.enrollActive=false;if(state.enrollTimer){clearTimeout(state.enrollTimer);state.enrollTimer=null;}const v=$('enrollVideo');v.pause();v.srcObject=null;if(state.enrollStream){state.enrollStream.getTracks().forEach(x=>x.stop());state.enrollStream=null;}if(!keepOpen&&$('enrollDialog').open)$('enrollDialog').close();}
async function finishEnrollment(cancel){await stopEnrollment();if(cancel)showToast('Face enrollment canceled. Previous samples, if any, were retained.');if(!$('memberDialog').open)$('memberDialog').showModal();}

// Offline pack: assets are fetched once from pinned public CDNs and cached by SW.
let workerUpdateNoticeBound=false;
async function registerWorker(){
 if(!('serviceWorker' in navigator))return;
 try{
  const wasControlled=!!navigator.serviceWorker.controller;
  if(!workerUpdateNoticeBound){
   workerUpdateNoticeBound=true;
   navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(wasControlled){setText('appUpdateStatus','New app files activated. Reload after finishing your current task.');showToast('App updated. Reload after finishing your current task.','info',9000);}
   });
  }
  const registration=await navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'});
  if(navigator.onLine)await registration.update();
 }catch(err){console.warn('Service worker registration failed:',err.message);}
}
async function openAppUpdater(){
 if(state.scanBusy||state.enrollActive||window.TIPONSync?.isBusy())return showToast('Finish the active scan, enrollment or upload, then check for updates.','info');
 if(document.querySelector('dialog[open]'))return showToast('Save or close the open form before updating.','info');
 if(!navigator.onLine)return showToast('Connect to the internet to check published app files.','info');
 if(!await confirmAction('Check app update?','This stops the camera and reloads app files. Saved attendance, members and pending uploads are retained. You may need to sign in again.'))return;
 await stopScanner();location.assign('./update.html');
}
async function checkOfflineFoundation(){
 let shellReady=false,workerActive=false,controlled=false,databaseReady=false,persisted=null;
 try{
  if('caches' in window){
   const names=(await caches.keys()).filter(name=>name.startsWith('tipon-face-shell-')).sort();
   const shellName=names[names.length-1];
   if(shellName){
    const shell=await caches.open(shellName);
    const required=['./index.html','./app.js','./auth.js','./sync.js','./logo.png','./manifest.webmanifest'];
    const cached=await Promise.all(required.map(path=>shell.match(new URL(path,location.href),{ignoreSearch:true})));
    shellReady=cached.every(Boolean);
   }
  }
  if('serviceWorker' in navigator){
   const registration=await navigator.serviceWorker.getRegistration(location.href);
   workerActive=!!registration?.active;
   controlled=!!navigator.serviceWorker.controller;
  }
  databaseReady=!!db&&DB_STORE.every(name=>db.objectStoreNames.contains(name));
  if(navigator.storage?.persisted)persisted=await navigator.storage.persisted();
 }catch(err){console.warn('Offline foundation check failed:',err);}
 const storageLabel=persisted===true?'persistent':persisted===false?'browser-managed':'not reported';
 setText('offlineFoundationStatus',`App shell: ${shellReady?'cached':'missing'} · Local database: ${databaseReady?'ready':'missing'} · Service Worker: ${workerActive?(controlled?'controlling':'active; reload once'):'not active'} · Storage: ${storageLabel}.`);
 state.offlineFoundationReady=shellReady&&databaseReady&&workerActive&&controlled;
 return state.offlineFoundationReady;
}
async function checkOfflineReady(){
 let ok=false,count=0;
 try{if('caches' in window){const store=await caches.open(REMOTE_CACHE);for(const asset of OFFLINE_ASSETS){if(await store.match(asset))count++;}ok=count===OFFLINE_ASSETS.length;}}
 catch(err){console.warn(err);}
 state.offlineReady=ok;
 setText('offlinePackageStatus',ok?`Offline face AI ready (Excel export is built in): ${count}/${OFFLINE_ASSETS.length} files stored on device.`:`Offline resources ${count}/${OFFLINE_ASSETS.length} files downloaded. Internet required to complete first setup.`);
 $('offlineBar').style.width=`${Math.round(count/OFFLINE_ASSETS.length*100)}%`;
 if($('downloadOffline'))$('downloadOffline').textContent=ok?'Re-download / refresh offline package':'Download offline resources';
 if(state.user&&state.page==='dashboard')renderDashboard();return ok;
}
let offlineSetupJob;
function prepareOfflineAssets(){
 if(offlineSetupJob)return offlineSetupJob;
 offlineSetupJob=(async()=>{
  const cache=await caches.open(REMOTE_CACHE);
  for(const asset of OFFLINE_ASSETS){
   if(await cache.match(asset))continue;
   const response=await fetch(asset,{mode:'cors',credentials:'omit'});
   if(!response.ok)throw Error('Offline download failed: '+asset.split('/').pop());
   await cache.put(asset,response);
  }
  return checkOfflineReady();
 })().finally(()=>{offlineSetupJob=null;});
 return offlineSetupJob;
}
function warmOfflineAssets(){
 if(navigator.onLine&&'caches' in window&&'serviceWorker' in navigator)
  void prepareOfflineAssets().catch(error=>console.warn('Offline setup will retry on reconnect:',error.message));
}
async function installOfflinePack(){
 if(!('caches' in window)){showToast('Service worker/cache storage is unavailable on this browser.','error');return;}
 if(!navigator.onLine){showToast('Connect to the internet for the first offline AI download.','error');return;}
 const btn=$('downloadOffline');btn.disabled=true;const store=await caches.open(REMOTE_CACHE);let done=0;
 try{
  for(const asset of OFFLINE_ASSETS){
   setText('offlinePackageStatus',`Downloading required AI files… ${done}/${OFFLINE_ASSETS.length}`);
   const res=await fetch(asset,{mode:'cors',cache:'reload'});
   if(!res.ok)throw Error(`Cannot download ${asset.split('/').pop()} (${res.status}).`);
   await store.put(asset,res.clone());done++;
   $('offlineBar').style.width=`${done/OFFLINE_ASSETS.length*100}%`;
  }
  const ready=await checkOfflineReady();if(!ready)throw Error('Offline cache verification was incomplete.');
   // Ask the browser to keep encrypted member/attendance data and cached AI
   // through ordinary storage cleanup. Not guaranteed by every browser.
   if(navigator.storage?.persist){
     try{await navigator.storage.persist();}catch(error){console.warn('Persistent storage not granted',error);}
   }
  showToast('Offline face recognition resources cached. Excel export is built in.','success',6500);
 }catch(err){toastError(err,'Offline setup failed');setText('offlinePackageStatus',`${done}/${OFFLINE_ASSETS.length} assets downloaded. Retry while online.`);}
 finally{btn.disabled=false;}
}
async function encryptBackup(passphrase,data){const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12)),iterations=260000;const raw=await deriveBytes(passphrase,salt,iterations);const key=await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt']);const bytes=new TextEncoder().encode(JSON.stringify(data));const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,bytes));return {format:'tipon-face-backup',version:1,algorithm:'AES-256-GCM+PBKDF2',salt:b64(salt),iv:b64(iv),iterations,payload:b64(encrypted)};}
async function decryptBackup(passphrase,data){if(data.format!=='tipon-face-backup'||data.version!==1)throw Error('Unsupported backup file.');const keyBytes=await deriveBytes(passphrase,fromB64(data.salt),data.iterations);const key=await crypto.subtle.importKey('raw',keyBytes,'AES-GCM',false,['decrypt']);const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:fromB64(data.iv)},key,fromB64(data.payload));return JSON.parse(new TextDecoder().decode(plaintext));}
async function saveEncryptedBackup(){if(!isAdmin())return;const pass=prompt('Create a strong passphrase (12+ characters) for the encrypted backup. Do not forget it: the file cannot be restored without it.');if(pass===null)return;if(pass.length<12){showToast('Use a backup passphrase with at least 12 characters.','error');return;}
 const confirm=prompt('Type your backup passphrase again to confirm:');if(pass!==confirm){showToast('Backup passphrases did not match.','error');return;}
 try{const stores=Object.fromEntries(await Promise.all(DB_STORE.map(async name=>[name,await getAll(name)])));stores.users=[];stores.meta=stores.meta.filter(x=>!['googleSheetsSyncV4'].includes(x.id));const encrypted=await encryptBackup(pass,{createdAt:new Date().toISOString(),stores});downloadBlob(`TIPON_Face_Backup_${todayPH()}.json`,new Blob([JSON.stringify(encrypted)],{type:'application/json'}));showToast('Encrypted backup saved. Store it securely.','success');}catch(err){toastError(err,'Backup failed');}
}
async function restoreEncryptedBackup(event){if(!isAdmin())return;if(window.TIPONSync?.isBusy()){showToast('Wait for the current sync attempt to finish before restoring a backup.','error');event.target.value='';return;}const file=event.target.files?.[0];event.target.value='';if(!file)return;const pass=prompt('Enter the passphrase for the encrypted TIPON backup:');if(pass===null)return;
 try{
   const encrypted=JSON.parse(await file.text());const parsed=await decryptBackup(pass,encrypted);
   if(!parsed.stores||!Array.isArray(parsed.stores.members)||!Array.isArray(parsed.stores.sites)||!Array.isArray(parsed.stores.punches))throw Error('Backup contains invalid or incomplete data.');
   const okay=await confirmAction('Replace device data?',`RESTORE WILL OVERWRITE all local enrolled faces, sites, and attendance on this device. Restore from ${file.name}?`);if(!okay)return;
   await stopScanner();if(window.TIPONSync)TIPONSync.disconnect();parsed.stores.users=[];parsed.stores.meta=(parsed.stores.meta||[]).filter(x=>x.id!=='googleSheetsSyncV4');await replaceDB(parsed.stores);await initializeLocal();await enterApp();if(window.TIPONSync)await TIPONSync.init();showToast('Backup restored. Google Sheets must be reconnected in Settings.','success',9500);
 }catch(err){toastError(err,'Backup restore failed');}
}

let directoryRefreshBusy=false,lastDirectorySyncNotice='',lastDirectorySyncNoticeAt=0;
function showDirectorySyncNotice(message,level='info',duration=6500){
 const now=Date.now();
 if(message===lastDirectorySyncNotice&&now-lastDirectorySyncNoticeAt<12000)return;
 lastDirectorySyncNotice=message;lastDirectorySyncNoticeAt=now;
 showToast(message,level,duration);
}
async function refreshDirectoryView(kind,buttonId=''){
 if(directoryRefreshBusy)return;
 if(!navigator.onLine){showToast('Offline: saved records are still available. Connect to the internet to refresh from Google Sheets.','info');return;}
 directoryRefreshBusy=true;
 const button=$(buttonId||(kind==='members'?'memberRefresh':'terminalLogRefresh'));
 const controls=[...new Set([button,$('terminalLogRefresh'),$('terminalLogSync'),$('memberRefresh'),$('siteRefresh')].filter(Boolean))];
 const previous=controls.map(el=>[el,el.disabled]);
 controls.forEach(el=>{el.disabled=true;});
 try{
  const sync=(kind==='sites'||kind==='members')?await TIPONSync.refreshDirectory():await TIPONSync.submitPendingNow();
  if(!sync?.readOk&&!sync?.ok)throw Error(sync?.error||'Central synchronization has not completed. Try Refresh again.');
  await loadCollections();
  if(kind==='members')renderMembers();
  else if(kind==='sites')renderSites();
  else renderTerminalLogs();
  const subject=kind==='members'?'member directory':kind==='sites'?'work locations':'attendance logs';
  const details=sync.details||{};
  if(details.needsReview){
   showDirectorySyncNotice('Latest central '+subject+' loaded. '+details.needsReview+
    ' local change(s) need review in Settings & Offline. '+(details.firstProblem||'No saved record was erased.'),'error',8500);
  }else if(sync.error){
   showDirectorySyncNotice('Latest central '+subject+' loaded, but an upload could not finish: '+sync.error,'error',8500);
  }else if(details.queued||sync.pending){
   showDirectorySyncNotice('Latest central '+subject+' loaded. '+(details.queued||sync.pending)+
    ' local change(s) are saved and queued for automatic retry.','info',6500);
  }else showDirectorySyncNotice('Latest central '+subject+' loaded.','success');
 }catch(error){showDirectorySyncNotice('Refresh failed: '+(error?.message||String(error)),'error',8500);}
 finally{directoryRefreshBusy=false;for(const [el,disabled] of previous)el.disabled=disabled;}
}
function bindEvents(){
 document.querySelectorAll('[data-page]').forEach(el=>el.addEventListener('click',()=>showPage(el.dataset.page)));
 document.querySelectorAll('[data-jump]').forEach(el=>el.addEventListener('click',()=>showPage(el.dataset.jump)));
 attach('topStartScan','click',()=>showPage('scanner'));
 attach('memberSearch','input',()=>{state.memberPage=1;renderMembers();});
 attach('memberRefresh','click',()=>refreshDirectoryView('members'));
 attach('siteRefresh','click',()=>refreshDirectoryView('sites','siteRefresh'));
 attach('sitePrev','click',()=>{state.sitePage=Math.max(1,(state.sitePage||1)-1);renderSites();});attach('siteNext','click',()=>{state.sitePage=(state.sitePage||1)+1;renderSites();});
 attach('siteCards','click',ev=>{const b=ev.target.closest('[data-site-paygroups]');if(!b)return;const s=state.sites.find(x=>String(x.id)===b.dataset.sitePaygroups);if(s)window.TIPONPaygroups?.openAssignedPaygroupsView('Paygroups — '+s.name,s.paygroupIds);});
 attach('terminalLogRefresh','click',()=>refreshDirectoryView('logs'));
 attach('memberFilterFace','change',()=>{state.memberPage=1;renderMembers();});
 attach('memberResetFilters','click',()=>{
  $('memberSearch').value='';$('memberFilterFace').value='';state.memberPage=1;renderMembers();
 });
 attach('memberPrev','click',()=>{state.memberPage=Math.max(1,(state.memberPage||1)-1);renderMembers();});
 attach('memberNext','click',()=>{state.memberPage=(state.memberPage||1)+1;renderMembers();});
 attach('memberRows','click',ev=>{const b=ev.target.closest('[data-member-paygroups]');if(!b)return;const m=state.members.find(x=>String(x.id)===b.dataset.memberPaygroups);if(m)window.TIPONPaygroups?.openAssignedPaygroupsView('Paygroups — '+m.name,m.paygroupIds);});
 const rerenderLogFilters=()=>applySharedAttendanceFilters('logs',true);
 attach('terminalLogSearch','input',()=>{state.attendancePage=1;renderTerminalLogs();});
 ['terminalLogFrom','terminalLogTo','terminalLogCoop','terminalLogPlatform','terminalLogSite'].forEach(id=>attach(id,'change',rerenderLogFilters));
 attach('terminalLogReset','click',()=>{if($('terminalLogSearch'))$('terminalLogSearch').value='';resetSharedAttendanceFilters();});
 attach('terminalLogPrev','click',()=>{state.attendancePage=Math.max(1,(state.attendancePage||1)-1);renderTerminalLogs();});
 attach('terminalLogNext','click',()=>{state.attendancePage=(state.attendancePage||1)+1;renderTerminalLogs();});
 attach('terminalLogExport','click',exportTerminalLogs);attach('terminalLogSync','click',()=>refreshDirectoryView('logs','terminalLogSync'));
  attach('terminalLogRows','click',editAttendanceFromLog);attach('terminalLogRows','click',deleteAttendanceFromLog);
  attach('attendanceEditForm','submit',submitAttendanceEdit);

 document.addEventListener('fullscreenchange',()=>document.body.classList.toggle('terminal-fullscreen',!!document.fullscreenElement&&state.page==='scanner'));
 attach('addMember','click',()=>openMemberForm(null));attach('memberRows','click',handleMemberTableClick);
 attach('memberForm','submit',saveMemberForm);
 attach('memberHasWorkSchedule','change',()=>updateMemberWorkScheduleVisibility(true));
 attach('memberCoop','change',()=>{TIPONPlatforms.fillScoped('memberCoop','memberPlatform','');fillMemberSites();});attach('memberPlatform','change',()=>fillMemberSites());attach('memberSiteChoices','change',e=>{const cb=e.target.closest('[data-member-site-option]');if(!cb)return;const option=[...$('memberSite').options].find(o=>o.value===cb.dataset.memberSiteOption);if(option)option.selected=cb.checked;updateMemberSite();});
 attach('enrollFaceButton','click',beginEnrollment);
 attach('adminSitePlaceFind','click',findUserSiteAddress);
 attach('siteAddress','keydown',event=>{if(event.key==='Enter'&&canEdit()&&$('siteDialog')?.open){event.preventDefault();void findUserSiteAddress();}});
  attach('retryEnrollment','click',async()=>{await stopEnrollment(true);if($('enrollDialog').open)$('enrollDialog').close();if(!$('memberDialog').open)$('memberDialog').showModal();await beginEnrollment();});
 attach('enrollDialog','cancel',(e)=>{e.preventDefault();finishEnrollment(true);});
 attach('addSite','click',()=>openSiteForm(null));attach('siteCards','click',handleSiteCardsClick);
 attach('siteForm','submit',saveSiteForm);attach('siteUseGps','click',useGpsForSite);
 ['siteLat','siteLng','siteRadius'].forEach(id=>attach(id,'change',updateSiteMap));
 document.querySelectorAll('.close-dialog').forEach(btn=>btn.addEventListener('click',()=>{const dialog=btn.closest('dialog');if(dialog.id==='enrollDialog')finishEnrollment(true);else dialog.close();}));
 attach('confirmCancel','click',()=>resolveConfirm(false));attach('confirmYes','click',()=>resolveConfirm(true));
 attach('confirmDialog','cancel',e=>{e.preventDefault();resolveConfirm(false);});
 attach('startCamera','click',startScanner);attach('stopCamera','click',stopScanner);
 document.querySelectorAll('.mode-option').forEach(btn=>btn.addEventListener('click',()=>{
  const mode=btn.dataset.mode;if(!['in','out'].includes(mode))return;
  if(state.scanBusy){showToast('Wait for the current attendance check to finish before changing mode.','info');return;}
  state.scanMode=mode;
  state.scanArmed=true;state.lastRecognized=null;state.scanCandidate=null;state.scanCandidateCount=0;state.scanCandidateEvidence=[];
  state.scanAbsentCount=0;state.scanRetryAt=0;state.scanRetryCount=0;state.scanLiveness=null;state.livenessProof=null;
  document.querySelectorAll('.mode-option').forEach(el=>{
    const active=el.dataset.mode===mode;el.classList.toggle('active',active);el.setAttribute('aria-pressed',String(active));
  });
  const label=mode==='in'?'TIME IN':'TIME OUT';
  updateScanResult('Attendance mode: '+label,'Face scanning will attempt '+label+' only. Keep one face centered and remain within 150 m of the assigned Work Location.','neutral');
  setText('cameraBottomTag','Attendance mode: '+label+' · Looking for one face…');
  showToast('Attendance mode: '+btn.textContent.trim(),'info');
 }));
 attach('refreshGps','click',async()=>{try{await readGPS();showToast('Current GPS location refreshed.','success');}catch(err){toastError(err,'GPS check failed');}});
 ['recordFrom','recordTo','recordSite'].forEach(id=>attach(id,'change',()=>applySharedAttendanceFilters('records',true)));
 attach('clearRecordFilters','click',resetSharedAttendanceFilters);
 ['dashboardFrom','dashboardTo','dashboardCoop'].forEach(id=>attach(id,'change',()=>applySharedAttendanceFilters('dashboard',true)));
 attach('dashboardResetFilters','click',resetSharedAttendanceFilters);
 attach('exportExcel','click',exportExcel);
 attach('downloadOffline','click',installOfflinePack);attach('verifyOffline','click',async()=>{const aiReady=await checkOfflineReady(),foundationReady=await checkOfflineFoundation();showToast(aiReady&&foundationReady?'Offline AI, app shell, local database, and Service Worker are ready.':aiReady?'AI files are ready, but the app shell or local storage needs attention.':'Offline AI files are incomplete. Complete the download while online.',aiReady&&foundationReady?'success':'error',8500);});
 attach('installApp','click',async()=>{if(state.installPrompt){state.installPrompt.prompt();await state.installPrompt.userChoice;state.installPrompt=null;}else showToast('To install: Android Chrome → menu → Install app; iPhone Safari → Share → Add to Home Screen.','info',7500);});
 attach('exportBackup','click',saveEncryptedBackup);attach('importBackup','click',()=>{$('importBackupFile').click();});attach('importBackupFile','change',restoreEncryptedBackup);
 window.addEventListener('online',refreshClock);window.addEventListener('offline',refreshClock);
 window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();state.installPrompt=e;});
 document.addEventListener('visibilitychange',()=>{if(document.hidden&&state.scanning)stopScanner();if(document.hidden&&state.enrollActive)finishEnrollment(true);});
}

async function boot(){
 bindEvents();OrgUI.bind();TIPONCamera.bind();TIPONPlatforms.bind();window.TIPONAdminSites?.bind();attach('refreshAppFiles','click',openAppUpdater);void registerWorker().catch(console.warn);setInterval(refreshClock,30000);refreshClock();
 if(!window.isSecureContext||!('indexedDB' in window)||!window.crypto?.subtle){$('bootAlert').hidden=false;setText('bootAlert','Open the app using HTTPS (or localhost). Camera, GPS and offline account access need a secure browser.');return;}
 try{db=await openDB();await initializeLocal();await TIPONCamera.init();await TIPONSync.init();await TIPONAuth.init();await checkOfflineFoundation();window.addEventListener('online',warmOfflineAssets);warmOfflineAssets();}
 catch(err){$('bootAlert').hidden=false;setText('bootAlert',`Startup failed: ${err.message}`);console.error(err);}
}
async function initializeLocal(){
 let identity=await getOne('meta','deviceIdentity');if(!identity){identity={id:'deviceIdentity',value:uuid()};await OrgDB.rawSave('meta',identity);}state.deviceId=identity.value;
 const punches=await getAll('punches');
 const normalized=TIPONCore.normalize(punches,state.deviceId);
 for(const p of normalized){const old=punches.find(x=>x.id===p.id);if(!old.deviceId||!old.sessionId)await OrgDB.rawSave('punches',p);}
}
window.addEventListener('DOMContentLoaded',boot);

window.TIPONWorkspaceEnter=(options={})=>enterApp(options);

