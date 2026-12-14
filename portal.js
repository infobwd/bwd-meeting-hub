/* BWD Meeting Hub R2 — requires a provisioned Supabase backend + enforced RLS.
 * This page never connects R1 localStorage data to official records.
 */
(() => {
"use strict";

const cfg=window.BWD_SUPABASE_CONFIG||{};
const $=id=>document.getElementById(id);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const names={board:"กรรมการสถานศึกษา",teacher:"ประชุมครู",management:"ฝ่ายบริหาร",working:"คณะทำงาน",community:"ร่วมกับหน่วยงาน",other:"การประชุมอื่น"};
const roles={admin:"ผู้บริหาร",secretary:"เลขานุการ",member:"ครู / ผู้รับมอบหมาย",guest:"ผู้ร่วมประชุมภายนอก"};
const statuses={todo:"ยังไม่เริ่ม",doing:"กำลังดำเนินการ",blocked:"ติดปัญหา",submitted:"ส่งให้ตรวจ",approved:"ตรวจรับแล้ว",cancelled:"ยกเลิก"};
const sections={"1":"ประธานแจ้งให้ทราบ","2":"รับรองรายงานครั้งก่อน","3":"เรื่องสืบเนื่อง","4":"เรื่องเพื่อพิจารณา","5":"เรื่องอื่น ๆ"};
const state={
  client:null,user:null,member:null,profile:null,meetings:[],access:[],agendas:[],decisions:[],
  minutes:[],tasks:[],links:[],updates:[],evidence:[],profiles:[],documents:[],participations:[],externalReports:[],
  page:"overview",activeMeeting:null,loadedAt:0,loadedDay:"",nowOverride:null,dataSignature:"",meetingListScroll:0,taskFilter:"all",meetingFilter:"all",agendaOpen:{},taskDetailsOpen:{},loading:false,loadError:""
};
const modal=$("modal"), actionForm=$("actionForm");
let editMode="", editCtx={},authChangeTimer,toastTimer,modalReturnFocus,formSnapshot="",formSubmitting=false,discardPromptActive=false;
let previewObjectUrl=null,previewFile=null,previewReturnFocus=null,previewRequestId=0;
const HISTORY_PAGE_SIZE=20;
let historyTaskId=null,historyOffset=0,historyTotal=null,historyRequest=0,historyLoading=false,historyReturnFocus=null;
const historySeen=new Set();
let coverGalleryRequest=0,coverGalleryLoading=false;
let assigneeLookupRequest=0,assigneeLookupLoading=false;
const meetingStates={
  draft:{label:"ฉบับร่าง",tone:"gold"},
  scheduled:{label:"กำหนดการประชุมแล้ว",tone:""},
  held:{label:"ประชุมแล้ว — รอรายงาน",tone:""},
  minutes_review:{label:"รอตรวจทานรายงาน",tone:"purple"},
  reviewed:{label:"ผู้บริหารตรวจทานแล้ว",tone:"green"},
  ratified:{label:"รับรองแล้ว",tone:"green"},
  archived:{label:"จัดเก็บแล้ว",tone:""}
};
function meetingStatusLabel(status){
  const item=meetingStates[status]||{label:"รอตรวจสอบสถานะ",tone:""};
  return '<span class="status '+esc(item.tone)+'">'+esc(item.label)+'</span>';
}
function agendaKey(meetingId,section){return meetingId+":"+section;}
function agendaIsOpen(meetingId,section,first){
  const key=agendaKey(meetingId,section);
  return Object.prototype.hasOwnProperty.call(state.agendaOpen,key)?state.agendaOpen[key]:section===first;
}
function renderAgendaGroup(m,number,items,first,editable){
 const label=sections[number]||"วาระอื่น ๆ";
 const rows=items.map(a=>{
   const d=state.decisions.find(x=>x.agenda_id===a.id);
   return '<article class="agenda-entry"><h3>'+esc(a.title)+'</h3>'+
     (a.notes?'<p class="agenda-notes">'+esc(a.notes)+'</p>':'')+
     (d?'<div class="note"><strong>ข้อสรุป'+(d.status==="ratified"?" (บันทึกว่ารับรองแล้ว)":" (รอรับรอง)")+'</strong><div>'+esc(d.body)+'</div></div>':'')+
     '<div class="actions">'+
       (editable&&m.status!=="ratified"&&m.status!=="minutes_review"?button(d?"แก้ไขข้อสรุป":"บันทึกข้อสรุป","decision",{"agenda-id":a.id}):"")+
       (editable?button("＋ มอบหมายงาน","newTask",{"meeting-id":m.id,"agenda-id":a.id}):"")+
     '</div></article>';
 }).join("");
 return '<details class="agenda-group" data-agenda-group="'+esc(number)+'" data-meeting-id="'+esc(m.id)+'" '+
   (agendaIsOpen(m.id,number,first)?'open':'')+'>'+
   '<summary><span class="agenda-number">วาระที่ '+esc(number)+'</span>'+
   '<span class="agenda-heading">'+esc(label)+'</span>'+
   '<span class="agenda-count">'+items.length+' เรื่อง</span>'+
   '<span class="agenda-chevron" aria-hidden="true">⌄</span></summary>'+
   '<div class="agenda-entries">'+rows+'</div></details>';
}
function statusLabel(s){const tone=s==="approved"?"green":s==="blocked"?"red":s==="submitted"?"purple":s==="doing"?"gold":"";return '<span class="status '+tone+'">'+esc(statuses[s]||s)+'</span>';}
function formatDate(v){if(!v)return "ยังไม่กำหนดวัน";const d=new Date(v+"T12:00:00");return Number.isNaN(d.getTime())?"ยังไม่กำหนดวัน":new Intl.DateTimeFormat("th-TH",{year:"numeric",month:"short",day:"numeric"}).format(d);}
/* TODAY-01: "วันนี้" uses the device's own calendar day (the school runs on Asia/Bangkok).
 * Dates in the database are plain dates (no time), so we compare whole days only. */
const OPEN_TASK_STATUSES=["todo","doing","blocked"];
function nowDate(){return state.nowOverride?new Date(state.nowOverride):new Date();}
function localISO(d){return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
function todayISO(){return localISO(nowDate());}
function dayNumber(iso){const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso||""));return m?Date.UTC(+m[1],+m[2]-1,+m[3])/86400000:null;}
function daysFromToday(iso){const a=dayNumber(iso),b=dayNumber(todayISO());return a===null||b===null?null:a-b;}
function taskDue(t){
 if(!t?.due_on||!OPEN_TASK_STATUSES.includes(t.status))return null;
 const days=daysFromToday(t.due_on);
 if(days===null)return null;
 return {days,kind:days<0?"overdue":days===0?"today":days<=7?"soon":"later"};
}
function dueText(t){
 const d=taskDue(t);
 if(!d||d.kind==="later")return "";
 return d.kind==="overdue"?"เลยกำหนด "+(-d.days)+" วัน":d.kind==="today"?"ครบกำหนดวันนี้":d.days===1?"ครบกำหนดพรุ่งนี้":"อีก "+d.days+" วันครบกำหนด";
}
function dueBadge(t){
 const text=dueText(t);
 return text?'<span class="due-badge due-'+esc(taskDue(t).kind)+'">'+esc(text)+'</span>':"";
}
function dayLabel(iso){
 const days=daysFromToday(iso);
 if(days===0)return "วันนี้";
 if(days===1)return "พรุ่งนี้";
 const d=new Date(String(iso)+"T12:00:00");
 return Number.isNaN(d.getTime())?"":new Intl.DateTimeFormat("th-TH",{weekday:"short",day:"numeric",month:"short"}).format(d);
}
function todayHeading(){return new Intl.DateTimeFormat("th-TH",{weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(nowDate());}
const byDueDate=(a,b)=>String(a.due_on||"").localeCompare(String(b.due_on||""));
const byMeetingDate=(a,b)=>String(a.scheduled_on||"").localeCompare(String(b.scheduled_on||""));
/* Everything below only reads what RLS already returned for this account. */
function todayData(){
 const dated=state.meetings.filter(m=>m.status!=="archived"&&m.scheduled_on&&daysFromToday(m.scheduled_on)!==null);
 const meetingsToday=dated.filter(m=>daysFromToday(m.scheduled_on)===0).sort(byMeetingDate);
 const meetingsWeek=dated.filter(m=>{const d=daysFromToday(m.scheduled_on);return d>0&&d<=7;}).sort(byMeetingDate);
 const nextMeeting=dated.filter(m=>daysFromToday(m.scheduled_on)>7).sort(byMeetingDate)[0]||null;
 const mine=state.tasks.filter(isOwner);
 const overdue=mine.filter(t=>taskDue(t)?.kind==="overdue").sort(byDueDate);
 const dueSoon=mine.filter(t=>["today","soon"].includes(taskDue(t)?.kind)).sort(byDueDate);
 const dueToday=dueSoon.filter(t=>taskDue(t).kind==="today");
 const otherOpen=mine.filter(t=>OPEN_TASK_STATUSES.includes(t.status)&&!overdue.includes(t)&&!dueSoon.includes(t));
 const review=state.tasks.filter(t=>t.status==="submitted"&&canReview(t.id));
 const followUp=state.tasks.filter(t=>!isOwner(t)&&canReview(t.id)&&taskDue(t)?.kind==="overdue").sort(byDueDate);
 return {meetingsToday,meetingsWeek,nextMeeting,overdue,dueSoon,dueToday,otherOpen,review,followUp,
  badge:overdue.length+dueToday.length+review.length};
}
function fullName(id){const p=state.profiles.find(p=>p.id===id);return p?.display_name|| (id===state.user?.id?"บัญชีของฉัน":"บัญชีผู้ใช้");}
function displayMeetingTitle(m){return String(m?.title||"").replace(/\s*\(ร่างรายงาน\)\s*$/u,"");}
function statusHelp(status){
 const help={
  doing:"สรุปสิ่งที่ดำเนินการแล้ว และขั้นตอนถัดไป",
  blocked:"ระบุปัญหาที่พบ สิ่งที่ยังรอ และความช่วยเหลือที่ต้องการ",
  submitted:"สรุปผลงานที่ส่งให้ตรวจ และระบุหลักฐานที่ผู้ตรวจควรพิจารณา"
 };
 return help[status]||"อธิบายความคืบหน้าของงาน";
}
function updateTaskStatusHelp(status){
 const node=$("taskStatusHelp");
 if(node)node.textContent=statusHelp(status);
}
function meetingCoverMarkup(m){
 const fileId=String(m?.cover_drive_file_id||"");
 if(!/^[A-Za-z0-9_-]{10,128}$/.test(fileId)){
  return '<div class="meeting-cover meeting-cover-empty"><span aria-hidden="true">▧</span><span>ยังไม่มีภาพปกการประชุม</span></div>';
 }
 const link="https://drive.google.com/file/d/"+encodeURIComponent(fileId)+"/view";
 const thumbnail="https://drive.google.com/thumbnail?id="+encodeURIComponent(fileId)+"&sz=w1200";
 return '<div class="meeting-cover" data-cover-for="'+esc(m.id)+'">'+
   '<div class="meeting-cover-placeholder">ภาพปกอาจต้องได้รับสิทธิ์ใน Google Drive</div>'+
   '<img src="'+esc(thumbnail)+'" alt="ภาพประกอบการประชุม" loading="lazy" referrerpolicy="no-referrer">'+
   '<a class="meeting-cover-drive" href="'+esc(link)+'" target="_blank" rel="noopener noreferrer">เปิดภาพใน Drive</a></div>';
}
function formatHistoryDate(value){
 const d=new Date(value||"");
 return Number.isNaN(d.getTime())?"ไม่ทราบเวลา":new Intl.DateTimeFormat("th-TH",{dateStyle:"medium",timeStyle:"short"}).format(d);
}
function meeting(id){return state.meetings.find(m=>m.id===id);}
function agenda(id){return state.agendas.find(a=>a.id===id);}
function minute(meetingId){return state.minutes.find(m=>m.meeting_id===meetingId);}
function taskLinks(id){return state.links.filter(l=>l.task_id===id);}
function isAdmin(){return state.member?.role==="admin";}
function isEditor(meetingId){return isAdmin()||state.access.some(a=>a.meeting_id===meetingId&&a.user_id===state.user?.id&&a.role==="editor");}
function canReview(taskId){return isAdmin()||taskLinks(taskId).some(l=>isEditor(l.meeting_id));}
function isOwner(t){return t.owner_id===state.user?.id;}
function isStaff(){return ["admin","secretary","member"].includes(state.member?.role);}
function friendlyError(error){
 const raw=String(error?.message||error||"").toLowerCase();
 if(/version conflict|conflict/.test(raw))return "ข้อมูลมีการเปลี่ยนแปลงระหว่างที่เปิดหน้านี้ กรุณาโหลดข้อมูลใหม่ก่อนทำรายการอีกครั้ง";
 if(/access denied|permission|not authorized|forbidden|row.level|jwt|401|403/.test(raw))return "บัญชีนี้ไม่มีสิทธิ์ดำเนินการ โปรดตรวจสอบสิทธิ์กับผู้ดูแล";
 if(/network|fetch|timeout|offline|failed to/.test(raw))return "เชื่อมต่อข้อมูลไม่ได้ โปรดตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง";
 return "ดำเนินการไม่สำเร็จ โปรดลองอีกครั้ง หากยังพบปัญหาให้แจ้งผู้ดูแล";
}
function loadingMarkup(){
 return '<div class="ux04-loading" role="status" aria-live="polite" aria-label="กำลังโหลดข้อมูล">'+
   '<p>กำลังโหลดข้อมูลที่คุณมีสิทธิ์เข้าถึง…</p>'+
   '<div class="ux04-skeleton-grid" aria-hidden="true">'+
     '<div class="ux04-skeleton ux04-skeleton-wide"></div><div class="ux04-skeleton"></div>'+
     '<div class="ux04-skeleton"></div><div class="ux04-skeleton ux04-skeleton-wide"></div>'+
   '</div></div>';
}
function loadErrorMarkup(){
 return '<div class="ux04-load-error" role="alert"><h2>โหลดข้อมูลยังไม่สำเร็จ</h2>'+
   '<p>'+esc(state.loadError||"โปรดตรวจการเชื่อมต่อแล้วลองอีกครั้ง")+'</p>'+
   button("ลองโหลดข้อมูลอีกครั้ง","retryLoad",{},"primary")+'</div>';
}
function statusMessage(message,error=false){
  // Keep the legacy inline status node for source compatibility, but show feedback as a toast.
  const node=$("feedback");node.textContent=message;node.classList.toggle("error",error);node.hidden=true;
  const region=$("toastRegion");
  clearTimeout(toastTimer);
  region.replaceChildren();
  if(!message)return;
  const toast=document.createElement("div");
  toast.className="toast "+(error?"toast-error":"toast-success");
  toast.setAttribute("role",error?"alert":"status");
  const symbol=document.createElement("span");
  symbol.className="toast-symbol";symbol.setAttribute("aria-hidden","true");symbol.textContent=error?"!":"✓";
  const content=document.createElement("span");
  content.className="toast-message";content.textContent=message;
  const dismiss=document.createElement("button");
  dismiss.type="button";dismiss.className="toast-close";dismiss.setAttribute("aria-label","ปิดการแจ้งเตือน");
  dismiss.textContent="×";
  dismiss.addEventListener("click",()=>{clearTimeout(toastTimer);region.replaceChildren();});
  toast.append(symbol,content,dismiss);
  region.append(toast);
  toastTimer=setTimeout(()=>region.replaceChildren(),error?8000:4500);
}
function setVisible(id,visible){$(id).hidden=!visible;}
function clearPrivateView(){
 window.BWDDoc02?.closePrivate?.();
 for(const key of ["meetings","access","agendas","decisions","minutes","tasks","links","updates","evidence","profiles","documents","participations","externalReports"])
  state[key]=[];
 state.activeMeeting=null;state.agendaOpen={};state.taskDetailsOpen={};
 state.loadError="";state.loading=false;state.loadedAt=0;state.loadedDay="";state.dataSignature="";
 updateAppBadge(0);setSyncLabel("");
}
function closeAccountMenu(){
 const menu=$("accountMenu");
 if(menu?.open)menu.open=false;
}
const PAGES=["overview","meetings","tasks"];
const pageHash={overview:"today",meetings:"meetings",tasks:"tasks"};
function pageFromHash(hash){
 const key=String(hash||"").replace(/^#/,"");
 return PAGES.find(p=>pageHash[p]===key)||null;
}
function setPage(page){
  if(!PAGES.includes(page))return;
  closeAccountMenu();
  state.page=page;state.activeMeeting=null;statusMessage("");
  try{history.replaceState(null,"","#"+pageHash[page]);}catch{}
  render();window.scrollTo({top:0,behavior:"auto"});
}
function backToMeetings(){
  closeAccountMenu();state.activeMeeting=null;render();window.scrollTo(0,state.meetingListScroll||0);
}
function section(title,inner,action=""){
  return '<section class="panel"><div class="flex-between" style="margin-bottom:13px"><h2>'+esc(title)+'</h2>'+action+'</div>'+inner+'</section>';
}
function empty(message){return '<div class="empty">'+esc(message)+'</div>';}
function button(label,action,ids={},sty="outline"){
  const attrs=Object.entries(ids).map(([k,v])=>' data-'+k+'="'+esc(v)+'"').join("");
  return '<button class="button small '+sty+'" type="button" data-action="'+action+'"'+attrs+'>'+esc(label)+'</button>';
}
function typesOptions(chosen="teacher"){
 return Object.entries(names).map(([key,label])=>'<option value="'+key+'" '+(key===chosen?"selected":"")+'>'+esc(label)+'</option>').join("");
}
function usersOptions(selected="",includeBlank=true){
 const entries=state.profiles.filter(p=>p.id===state.user.id||isStaff()).slice().sort((a,b)=>String(a.display_name||"").localeCompare(String(b.display_name||""),"th"));
 return (includeBlank?'<option value="">ยังไม่มอบหมาย</option>':'')+
 entries.map(p=>'<option value="'+esc(p.id)+'" '+(selected===p.id?"selected":"")+'>'+
 esc(p.display_name?.trim()||(p.id===state.user.id?(state.user?.email||"บัญชีของฉัน"):"บัญชีผู้ใช้ยังไม่ระบุชื่อ"))+'</option>').join("");
}
function assigneeOptionMarkup(members,selected=""){
 return '<option value="">ยังไม่มอบหมาย</option>'+
 members.map(member=>{
   const label=String(member.display_name||"").trim()||"บัญชีที่ยังไม่ระบุชื่อ";
   const own=member.user_id===state.user?.id;
   const role=member.member_role==="admin"?"ผู้บริหาร":member.member_role==="secretary"?"เลขานุการ":"คุณครู";
   const visible=label+(own?" (บัญชีของฉัน)":"")+" · "+role;
   return '<option value="'+esc(member.user_id)+'" '+(selected===member.user_id?"selected":"")+'>'+esc(visible)+'</option>';
 }).join("");
}
async function loadAssignableMembers(mode,subjectId){
 const select=$("f_ownerId"),help=$("assigneeLookupHelp");
 if(!select||!subjectId)return;
 const ticket=++assigneeLookupRequest;
 assigneeLookupLoading=true;
 select.disabled=true;
 select.innerHTML='<option value="">กำลังตรวจรายชื่อบัญชีที่เปิดใช้งาน…</option>';
 if(help)help.textContent="กำลังอ่านรายชื่อที่มีสิทธิ์รับมอบหมาย…";
 const method=mode==="taskOwner"?"r2_task_assignee_options":"r2_meeting_assignee_options";
 const args=mode==="taskOwner"?{p_task_id:subjectId}:{p_meeting_id:subjectId};
 try{
  const {data,error}=await state.client.rpc(method,args);
  if(error)throw error;
  if(ticket!==assigneeLookupRequest||!modal.open||editMode!==mode)return;
  if(mode==="taskOwner"&&editCtx.taskId!==subjectId)return;
  if(mode==="newTask"&&$("f_meetingId")?.value!==subjectId)return;
  const entries=(data||[]).filter(u=>typeof u.user_id==="string");
  const oldSnapshot=JSON.stringify(Array.from(new FormData(actionForm).entries()));
  const selected=mode==="taskOwner"?state.tasks.find(t=>t.id===subjectId)?.owner_id||"":"";
  select.innerHTML=assigneeOptionMarkup(entries,selected);
  // Never assign an inactive current owner just because an old UUID remains on the task.
  if(selected&&!entries.some(u=>u.user_id===selected)){
    select.innerHTML+='<option value="'+esc(selected)+'" disabled selected>ผู้รับผิดชอบเดิมไม่พร้อมรับงาน โปรดเลือกใหม่</option>';
  }
  select.disabled=false;
  // Asynchronous initial options are not a user edit: avoid false discard warnings.
  if(oldSnapshot===formSnapshot)formSnapshot=JSON.stringify(Array.from(new FormData(actionForm).entries()));
  if(help)help.textContent=entries.length<=1?
   "ขณะนี้มีบัญชีบุคลากรที่เปิดใช้งานเพียงบัญชีเดียว คุณครูในทะเบียนส่วนตัวยังไม่ได้รับคำเชิญ":
   "แสดงเฉพาะผู้ใช้งานที่เปิดบัญชีและมีสิทธิ์รับมอบหมายแล้ว";
 }catch(error){
  if(ticket!==assigneeLookupRequest||!modal.open||editMode!==mode)return;
  select.innerHTML='<option value="">ไม่สามารถโหลดรายชื่อผู้รับผิดชอบ</option>';
  if(help)help.textContent=friendlyError(error);
 }finally{
  if(ticket===assigneeLookupRequest)assigneeLookupLoading=false;
 }
}
async function loadExternalRoster(meetingId){
 const picker=$("f_externalUserId"),help=$("externalRosterHelp");
 if(!picker||!meetingId||!isEditor(meetingId))return;
 const ticket=++externalRosterRequest;
 externalRosterLoading=true;
 picker.disabled=true;
 picker.innerHTML='<option value="">กำลังตรวจรายชื่อผู้ใช้งาน…</option>';
 if(help)help.textContent="กำลังตรวจสอบบัญชีบุคลากรที่เปิดใช้งานแล้ว…";
 try{
  const {data,error}=await state.client.rpc("r2_meeting_assignee_options",{p_meeting_id:meetingId});
  if(error)throw error;
  if(ticket!==externalRosterRequest||!modal.open||editMode!=="extParticipant"||editCtx.meetingId!==meetingId)return;
  const existing=new Set(state.participations.filter(p=>p.meeting_id===meetingId).map(p=>p.user_id));
  const options=(data||[]).filter(u=>typeof u.user_id==="string"&&!existing.has(u.user_id));
  const before=JSON.stringify(Array.from(new FormData(actionForm).entries()));
  picker.innerHTML='<option value="">เลือกบุคลากร…</option>'+
   options.map(u=>'<option value="'+esc(u.user_id)+'">'+esc(u.display_name||"บัญชีที่ยังไม่ระบุชื่อ")+'</option>').join("");
  picker.disabled=!options.length;
  if(before===formSnapshot)formSnapshot=JSON.stringify(Array.from(new FormData(actionForm).entries()));
  if(help)help.textContent=options.length?
   "เพิ่มได้เฉพาะผู้ใช้ที่เปิดบัญชีและได้รับสิทธิ์แล้ว หากมีหลายคนให้เพิ่มทีละคนในรายการประชุมเดียวกัน":
   "ยังไม่มีบัญชีบุคลากรอื่นที่เพิ่มได้ รายชื่อในทะเบียนที่ยังไม่เชิญจะไม่ถูกนำมาแสดง";
 }catch(error){
  if(ticket!==externalRosterRequest||!modal.open||editMode!=="extParticipant")return;
  picker.innerHTML='<option value="">โหลดรายชื่อไม่สำเร็จ</option>';
  if(help)help.textContent=friendlyError(error);
 }finally{
  if(ticket===externalRosterRequest)externalRosterLoading=false;
 }
}

function meetingsOptions(selected="",editorOnly=false){
 return state.meetings.filter(m=>!editorOnly||isEditor(m.id)).map(m=>'<option value="'+esc(m.id)+'" '+(selected===m.id?"selected":"")+'>'+esc(m.title)+'</option>').join("");
}
function field(label,key,content,help=""){
 return '<div class="field"><label for="f_'+key+'">'+esc(label)+'</label>'+content+
  (help?'<div class="mini">'+esc(help)+'</div>':'')+
  '<p class="field-error" id="error_f_'+esc(key)+'" role="alert" hidden></p></div>';
}
function clearFieldErrors(){
 document.querySelectorAll("#modalFields .field-error").forEach(node=>{node.textContent="";node.hidden=true;});
 const summary=$("modalMessage");if(summary){summary.textContent="";summary.hidden=true;}
 document.querySelectorAll("#modalFields [aria-invalid]").forEach(node=>{node.removeAttribute("aria-invalid");node.removeAttribute("aria-describedby");});
}
function showFormError(message,key=""){
 const summary=$("modalMessage");
 if(summary){summary.hidden=false;summary.textContent=message;}
 if(!key)return;
 const fieldNode=$("f_"+key),errorNode=$("error_f_"+key);
 if(fieldNode){fieldNode.setAttribute("aria-invalid","true");fieldNode.setAttribute("aria-describedby","error_f_"+key);fieldNode.focus({preventScroll:true});fieldNode.scrollIntoView({block:"nearest",behavior:"auto"});}
 if(errorNode){errorNode.textContent=message;errorNode.hidden=false;}
}
function isFormDirty(){
 return modal.open && !formSubmitting && JSON.stringify(Array.from(new FormData(actionForm).entries()))!==formSnapshot;
}
function fitModalViewport(){
 if(!modal.open||!window.visualViewport||!window.matchMedia("(max-width: 900px)").matches)return;
 const view=window.visualViewport;
 const available=Math.max(170,Math.floor(view.height-12));
 const bottom=Math.max(0,Math.round(window.innerHeight-view.height-view.offsetTop));
 modal.style.setProperty("--ux04-sheet-height",available+"px");
 modal.style.setProperty("--ux04-sheet-bottom",bottom+"px");
}
function input(key,type="text",value="",required=false,max=200){
 return '<input id="f_'+key+'" name="'+key+'" type="'+type+'" value="'+esc(value??"")+'" '+(required?"required":"")+' maxlength="'+max+'">';
}
function textarea(key,value="",required=false){
 return '<textarea id="f_'+key+'" name="'+key+'" rows="4" maxlength="8000" '+(required?"required":"")+'>'+esc(value)+'</textarea>';
}
function select(key,html){
 return '<select id="f_'+key+'" name="'+key+'">'+html+'</select>';
}
function readStr(fd,key,max=200){const v=fd.get(key);return typeof v==="string"?v.trim().slice(0,max):"";}
function uuid(){return crypto.randomUUID();}
function parseDriveFileId(value){
  try{
    const u=new URL(String(value||"").trim());
    if(u.protocol!=="https:"||!["drive.google.com","docs.google.com"].includes(u.hostname))return null;
    const seg=u.pathname.split("/").filter(Boolean);
    if(seg.length<3||!["file","document","spreadsheets","presentation"].includes(seg[0])||seg[1]!=="d")return null;
    return /^[A-Za-z0-9_-]{10,128}$/.test(seg[2])?seg[2]:null;
  }catch{return null;}
}
// Cover photos must be Drive *files*, never Docs/Sheets/Slides or folders.
function parseDriveCoverFileId(value){
 const fileId=parseDriveFileId(value);
 if(!fileId)return null;
 try{
  const url=new URL(String(value||"").trim());
  if(url.hostname!=="drive.google.com"||!/^\/file\/d\/[A-Za-z0-9_-]{10,128}(?:\/|$)/.test(url.pathname))return null;
  return fileId;
 }catch{return null;}
}
function parseDriveFolderId(value){
 try{
  const u=new URL(String(value||"").trim());
  if(u.protocol!=="https:"||u.hostname!=="drive.google.com")return null;
  const m=u.pathname.match(/^\/drive\/folders\/([A-Za-z0-9_-]{10,128})(?:\/|$)/);
  return m?m[1]:null;
 }catch{return null;}
}
function galleryCard(file){
 const id=String(file.drive_file_id||"");
 if(!/^[A-Za-z0-9_-]{10,128}$/.test(id))return "";
 const name=esc(file.file_name||"ภาพการประชุม");
 return '<button class="cover-gallery-item" type="button" data-cover-select="'+esc(id)+'" aria-pressed="false">'+
   '<span class="cover-gallery-photo"><img alt="" loading="lazy" src="https://drive.google.com/thumbnail?id='+encodeURIComponent(id)+'&sz=w440">'+
   '<span class="cover-gallery-fallback">แตะเพื่อเลือกภาพ</span></span>'+
   '<span class="cover-gallery-name">'+name+'</span></button>';
}
async function loadCoverGallery(meetingId){
 if(editMode!=="coverPhoto"||editCtx.meetingId!==meetingId)return;
 const ticket=++coverGalleryRequest;
 const area=$("coverGalleryItems"),message=$("coverGalleryStatus");
 if(!area||!message)return;
 message.textContent="กำลังอ่านรายการภาพ…";
 area.replaceChildren();
 try{
  const {data,error}=await state.client.from("meeting_photo_catalog")
   .select("drive_file_id,file_name,mime_type").eq("meeting_id",meetingId)
   .order("file_name",{ascending:false}).limit(100);
  if(error)throw error;
  if(ticket!==coverGalleryRequest||!modal.open||editCtx.meetingId!==meetingId)return;
  const photos=(data||[]).filter(row=>["image/jpeg","image/png","image/webp","image/gif"].includes(row.mime_type));
  area.innerHTML=photos.map(galleryCard).join("");
  const current=parseDriveCoverFileId($("f_driveUrl")?.value||"");
  area.querySelectorAll("[data-cover-select]").forEach(item=>{
   item.setAttribute("aria-pressed",String(item.dataset.coverSelect===current));
  });
  message.textContent=photos.length?("เลือกได้ "+photos.length+" ภาพ · แตะรูปที่ต้องการ"):
     "ยังไม่มีภาพในคลัง กรุณาเชื่อมโฟลเดอร์ภาพหรือเพิ่มภาพผ่าน Google Drive";
 }catch(error){
  if(ticket!==coverGalleryRequest||!modal.open)return;
  message.textContent="โหลดคลังภาพไม่ได้: "+friendlyError(error);
 }
}
async function refreshCoverGallery(meetingId){
 if(coverGalleryLoading||editMode!=="coverPhoto")return;
 const button=$("coverGalleryRefresh"),message=$("coverGalleryStatus");
 coverGalleryLoading=true;if(button)button.disabled=true;
 if(message)message.textContent="กำลังตรวจภาพใหม่จาก Google Drive…";
 try{
  const {data,error}=await state.client.functions.invoke("meeting-photo-sync",{body:{meeting_id:meetingId}});
  if(error){
   const status=error.context?.status;
   if(status===503){
    message.textContent="คลังภาพเดิมยังใช้ได้ แต่ยังไม่ได้เชื่อมบัญชี Google สำหรับซิงก์รูปใหม่โดยอัตโนมัติ";
   }else if(status===424){
    message.textContent="Google Drive ยังไม่อนุญาตให้ระบบอ่านโฟลเดอร์ กรุณาตรวจสิทธิ์ของบัญชีที่เชื่อม";
   }else{
    message.textContent="ตรวจภาพใหม่ไม่ได้: "+friendlyError(error);
   }
   return;
  }
  await loadCoverGallery(meetingId);
  if(message)message.textContent="อ่านภาพจาก Google Drive แล้ว "+Number(data?.synced||0)+" ภาพ";
 }finally{
  coverGalleryLoading=false;if(button)button.disabled=false;
 }
}
function chooseGalleryCover(fileId){
 const field=$("f_driveUrl");
 if(!field||!/^[A-Za-z0-9_-]{10,128}$/.test(fileId))return;
 const card=$("coverGalleryItems")?.querySelector('[data-cover-select="'+fileId+'"]');
 if(!card)return;
 field.value="https://drive.google.com/file/d/"+encodeURIComponent(fileId)+"/view";
 updateCoverPreview();
 const confirmed=$("f_coverConfirmed");if(confirmed)confirmed.checked=false;
 $("coverGalleryItems").querySelectorAll("[data-cover-select]").forEach(item=>
   item.setAttribute("aria-pressed",String(item===card)));
 const feedback=$("coverGalleryStatus");
 if(feedback)feedback.textContent="เลือก "+(card.querySelector(".cover-gallery-name")?.textContent||"ภาพนี้")+" แล้ว กรุณายืนยันว่าได้ตรวจสิทธิ์การเข้าถึงและกดบันทึก";
}
async function updatePhotoFolder(){
 const mid=editCtx.meetingId,m=meeting(mid);
 if(!mid||!m||!isEditor(mid))return;
 const raw=$("coverFolderUrl")?.value.trim()||"";
 const folderId=parseDriveFolderId(raw);
 const message=$("coverGalleryStatus");
 if(!folderId){if(message)message.textContent="โปรดใส่ลิงก์โฟลเดอร์ Google Drive เช่น drive.google.com/drive/folders/...";return;}
 try{
  const {error}=await state.client.rpc("r2_set_meeting_photo_folder",{p_meeting_id:mid,p_folder_id:folderId});
  if(error)throw error;
  m.photo_drive_folder_id=folderId;
  await loadCoverGallery(mid);
  if(message)message.textContent="บันทึกโฟลเดอร์แล้ว กด ‘ดึงภาพใหม่จาก Drive’ เพื่อซิงก์";
 }catch(error){if(message)message.textContent=friendlyError(error);}
}
function updateCoverPreview(){
 if(editMode!=="coverPhoto")return;
 const field=$("f_driveUrl"),img=$("coverPreviewImage"),message=$("coverPreviewMessage"),link=$("coverPreviewLink");
 if(!field||!img||!message||!link)return;
 const raw=field.value.trim(),fileId=raw?parseDriveCoverFileId(raw):null;
 img.onload=null;img.onerror=null;img.hidden=true;img.removeAttribute("src");
 link.hidden=true;link.removeAttribute("href");
 if(!raw){message.textContent="ยังไม่ได้เลือกภาพปก";return;}
 if(!fileId){message.textContent="โปรดใช้ลิงก์ไฟล์จาก Google Drive รูปแบบ drive.google.com/file/d/...";return;}
 const url="https://drive.google.com/thumbnail?id="+encodeURIComponent(fileId)+"&sz=w640";
 link.href="https://drive.google.com/file/d/"+encodeURIComponent(fileId)+"/view";
 link.hidden=false;
 message.textContent="กำลังโหลดตัวอย่างภาพ…";
 img.onload=()=>{
  if(img.src!==url)return;
  img.hidden=false;
  message.textContent="ตัวอย่างภาพ (กรุณายืนยันชนิดไฟล์จากต้นฉบับใน Google Drive)";
 };
 img.onerror=()=>{
  if(img.src!==url)return;
  img.hidden=true;
  message.textContent="แสดงตัวอย่างไม่ได้ อาจต้องเข้าถึงผ่าน Google Drive กรุณาเปิดต้นฉบับเพื่อตรวจสอบว่าเป็นรูปภาพ";
 };
 img.src=url;
}
function meetingDocumentMarkup(d){
  if(!/^[A-Za-z0-9_-]{10,128}$/.test(d.drive_file_id||""))return "";
  const labels={agenda_draft:"ร่างระเบียบวาระ",proposed_resolution:"ร่างมติเสนอเพื่อพิจารณา",minutes_draft:"ร่างรายงานการประชุม",other:"เอกสารประกอบ"};
  const href="https://drive.google.com/file/d/"+encodeURIComponent(d.drive_file_id)+"/view";
  return '<div class="item"><h3>'+esc(d.title)+'</h3>'+
    '<p><span class="status gold">'+esc(labels[d.document_type]||"เอกสารประกอบ")+'</span> <span class="mini">ฉบับร่าง — ยังไม่รับรอง</span></p>'+
    '<div class="actions">'+button(d.document_type==="minutes_draft"?"เปิดรายงานการประชุม":"อ่าน PDF ในเว็บ","readMeetingPdf",{"document-id":d.id},"primary")+
    '<a class="button small outline" href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">เปิดใน Google Drive</a></div></div>';
}
async function closeModal({force=false}={}){
 if(!modal.open)return;
 if(formSubmitting&&!force)return;
 if(!force&&isFormDirty()){
   if(discardPromptActive)return;
   discardPromptActive=true;
   let discard=false;
   try{discard=await confirmAction("มีข้อมูลที่ยังไม่ได้บันทึก ต้องการปิดโดยไม่บันทึกหรือไม่?");}
   finally{discardPromptActive=false;}
   if(!discard)return;
 }
 if(modal.open)modal.close();
}
async function confirmAction(message){
  const dialog=$("confirmDialog");
  $("confirmMessage").textContent=message;
  const returnFocus=document.activeElement;
  dialog.returnValue="cancel";
  dialog.showModal();
  return new Promise(resolve=>{
    dialog.addEventListener("close",()=>{
      if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true});
      resolve(dialog.returnValue==="confirm");
    },{once:true});
  });
}
function openModal(mode,ctx={}){
 editMode=mode;editCtx=ctx;
 const m=meeting(ctx.meetingId),a=agenda(ctx.agendaId),t=state.tasks.find(x=>x.id===ctx.taskId);
 let label="",body="";
 if(mode==="meeting"){
  label="สร้างการประชุม";
  body=field("หัวข้อการประชุม *","title",input("title","text","",true,180))+
    field("ประเภท","kind",select("kind",typesOptions("teacher")))+
    field("วันที่ประชุม","scheduled_on",input("scheduled_on","date",""))+
    field("สถานที่","location",input("location","text","",false,180));
 }else if(mode==="externalMeeting"){
  if(!isStaff())return statusMessage("บัญชีนี้ยังไม่ได้รับสิทธิ์บันทึกการประชุมภายนอก",true);
  label="บันทึกการไปร่วมประชุมภายนอก";
  body='<div class="notice-box">สำหรับ ผอ. หรือครูที่ไปร่วมประชุมกับหน่วยงานอื่น ระบบจะสร้างรายการเดียวและลงชื่อคุณเป็นผู้เข้าร่วมเริ่มต้น</div>'+
   field("เรื่องที่ประชุม *","title",input("title","text","",true,180))+
   field("ลักษณะการประชุม","kind",select("kind",typesOptions("other")))+
   field("ประเภทหน่วยงานผู้จัด *","hostType",select("hostType",
    '<option value="area">เขตพื้นที่การศึกษา</option><option value="network">กลุ่มเครือข่าย</option><option value="school">โรงเรียนอื่น</option><option value="other">หน่วยงานอื่น</option>'))+
   field("ชื่อหน่วยงานผู้จัด *","hostOrganization",input("hostOrganization","text","",true,200))+
   field("วันที่ประชุม","scheduled_on",input("scheduled_on","date",""))+
   field("สถานที่ / ประชุมออนไลน์","location",input("location","text","",false,180))+
   '<p class="mini">เวลาเริ่ม–เลิกยังไม่รองรับในแบบฟอร์มนี้ กรุณาใส่ในรายงานผลเมื่อทราบจริง ไม่ต้องเดาเวลา</p>';
 }else if(mode==="extParticipant"&&m&&m.meeting_mode==="externally_hosted"&&isEditor(m.id)){
  label="เพิ่มผู้เข้าร่วมประชุมภายนอก";
  body='<p class="muted">'+esc(m.title)+'</p>'+
   field("เลือกบัญชีบุคลากร *","externalUserId",select("externalUserId",'<option value="">กำลังตรวจบัญชี…</option>'))+
   '<p id="externalRosterHelp" class="assignee-lookup-help" role="status"></p>'+
   field("บทบาทที่เข้าร่วม","participationRole",select("participationRole",
    Object.entries(participationRoleLabels).map(([key,name])=>'<option value="'+esc(key)+'">'+esc(name)+'</option>').join("")))+
   '<div class="notice-box">การเพิ่มผู้เข้าร่วมไม่ใช่การเชิญสร้างบัญชี และยังไม่ได้ยืนยันว่าเข้าร่วมจริง ผู้เข้าร่วมต้องยืนยันสถานะด้วยตนเอง</div>';
 }else if(mode==="extReport"&&m&&m.meeting_mode==="externally_hosted"&&externalParticipation(m)&&isStaff()){
  const own=ownExternalReport(m);
  if(own&&!["draft","returned"].includes(own.status))return statusMessage("รายงานอยู่ระหว่างตรวจทานหรือถูกตรวจทานแล้ว",true);
  label=own?"แก้ไขรายงานผลการเข้าร่วม":"เขียนรายงานผลการเข้าร่วม";
  body='<p class="muted">'+esc(m.title)+' · '+esc(m.host_organization||"")+'</p>'+
   '<div class="notice-box">บันทึกเฉพาะข้อเท็จจริงที่ตรวจสอบได้ ไม่ใช่รายงานการประชุมฉบับรับรองของเจ้าภาพ และยังไม่สร้างมติหรือมอบหมายงานอัตโนมัติ</div>'+
   field("สาระสำคัญที่ได้รับทราบ","summary",textarea("summary",own?.summary||"").replace('maxlength="8000"','maxlength="20000"'))+
   field("ข้อสั่งการ / กำหนดส่งจากเจ้าภาพ","directives",textarea("directives",own?.directives||"").replace('maxlength="8000"','maxlength="10000"'))+
   field("เรื่องที่เกี่ยวข้องกับโรงเรียน","schoolImpact",textarea("schoolImpact",own?.school_impact||"").replace('maxlength="8000"','maxlength="10000"'))+
   field("ข้อเสนอให้โรงเรียนดำเนินการ","proposedActions",textarea("proposedActions",own?.proposed_actions||"").replace('maxlength="8000"','maxlength="10000"'))+
   '<p class="mini">บันทึกเป็นร่างได้ก่อน เมื่อจะส่งตรวจต้องมีสาระสำคัญอย่างน้อยหนึ่งรายการ</p>';
 }else if(mode==="extWithdraw"&&m&&ownExternalReport(m)?.status==="submitted"){
  label="ดึงรายงานกลับมาแก้ไข";
  body='<p class="muted">'+esc(m.title)+'</p>'+
   '<div class="notice-box">ถ้าผู้ตรวจยังไม่ได้ตรวจทาน สามารถดึงกลับเป็นฉบับร่างได้ เหตุผลจะถูกบันทึกไว้ในประวัติ</div>'+
   field("เหตุผลที่ดึงกลับ *","reason",textarea("reason","",true).replace('maxlength="8000"','maxlength="2000"'));
 }else if(mode==="extReview"&&m&&m.meeting_mode==="externally_hosted"&&isEditor(m.id)){
  const r=state.externalReports.find(x=>x.meeting_id===m.id&&x.author_id===ctx.authorId);
  if(!r||r.status!=="submitted"||r.author_id===state.user?.id)return statusMessage("รายงานนี้ไม่พร้อมให้ตรวจทาน",true);
  label=ctx.approve?"ยืนยันตรวจทานรายงาน":"ส่งรายงานกลับไปแก้ไข";
  body='<p class="muted">'+esc(m.title)+' — '+esc(fullName(r.author_id))+'</p>'+
   '<div class="notice-box">การตรวจทานรายงานผลการเข้าร่วมไม่ใช่การรับรองรายงานการประชุมของหน่วยงานเจ้าภาพ</div>'+
   field(ctx.approve?"ความเห็นผู้ตรวจ (ถ้ามี)":"เหตุผลที่ส่งกลับ *","note",
     textarea("note","",!ctx.approve).replace('maxlength="8000"','maxlength="2000"'));
 }else if(mode==="extDocument"&&m&&m.meeting_mode==="externally_hosted"&&externalParticipation(m)){
  const own=ownExternalReport(m);
  if(own&&["submitted","reviewed"].includes(own.status))return statusMessage("รายงานอยู่ระหว่างตรวจทานแล้ว กรุณารอผลก่อนเพิ่มหลักฐาน",true);
  label="แนบเอกสารประกอบจาก Google Drive";
  body='<p class="muted">'+esc(m.title)+'</p>'+
   '<div class="notice-box">ระบบเก็บเฉพาะการอ้างอิงไฟล์ ไม่เปลี่ยนสิทธิ์ใน Google Drive ผู้ที่มีสิทธิ์ดูการประชุมอาจเห็นชื่อเอกสาร แต่จะเปิดไฟล์ต้นฉบับได้เมื่อเจ้าของ Drive อนุญาต</div>'+
   field("ชื่อเอกสาร *","title",input("title","text","",true,200))+
   field("ลิงก์ไฟล์ Google Drive *","driveUrl",input("driveUrl","url","",true,900),
      "รองรับไฟล์จาก Drive, Docs, Sheets หรือ Slides ที่คุณได้รับอนุญาตให้แชร์");
 }else if(mode==="agenda"&&m){
  label="เพิ่มหัวข้อวาระ";
  body='<p class="muted">'+esc(m.title)+'</p>'+
    field("หมวดวาระ","section",select("section",Object.entries(sections).map(([k,v])=>'<option value="'+k+'">'+esc(k+" • "+v)+'</option>').join("")))+
    field("หัวข้อ *","title",input("title","text","",true,200))+
    field("ข้อมูลประกอบ","notes",textarea("notes"));
 }else if(mode==="decision"&&a){
  label="บันทึกข้อสรุปจากที่ประชุม";
  const d=state.decisions.find(x=>x.agenda_id===a.id);
  body='<p class="muted">'+esc(a.title)+'</p>'+
    '<div class="notice-box">เป็นการบันทึกข้อสรุป ยังไม่ใช่มติที่รับรองแล้ว</div>'+
    field("ข้อสรุป *","body",textarea("body",d?.body||"",true));
 }else if(mode==="minutes"&&m){
  label="บันทึกรายงานการประชุม";
  const min=minute(m.id);
  body='<div class="notice-box">เมื่อบันทึกแล้วสามารถเสนอผู้บริหารเพื่อตรวจทานได้ กรณีกรรมการสถานศึกษาต้องรับรองตามกระบวนการของคณะกรรมการอีกครั้ง</div>'+
    field("รายงานการประชุม *","body",textarea("body",min?.body||"",true))+
    '<input type="hidden" name="version" value="'+esc(min?.version||0)+'">';
 }else if(mode==="minutesReview"&&m){
  label=ctx.approve?"ยืนยันตรวจทานรายงาน":"ส่งรายงานกลับให้แก้ไข";
  body='<p class="muted">'+esc(m.title)+'</p>'+
    field(ctx.approve?"หมายเหตุ (ถ้ามี)":"เหตุผลที่ส่งกลับ *","note",textarea("note","",!ctx.approve));
 }else if(mode==="newTask"){
  label="มอบหมายภารกิจ";
  const chosen=m||state.meetings.find(x=>isEditor(x.id));
  if(!chosen)return statusMessage("ต้องได้รับสิทธิ์แก้ไขการประชุมก่อนเพิ่มงาน",true);
  const options=state.agendas.filter(a=>a.meeting_id===chosen.id);
  body=field("การประชุม","meetingId",select("meetingId",meetingsOptions(chosen.id,true)))+
    field("ชื่องาน *","title",input("title","text","",true,200))+
    field("ผู้รับผิดชอบ","ownerId",select("ownerId",'<option value="">กำลังโหลดรายชื่อ…</option>'))+
    '<p id="assigneeLookupHelp" class="assignee-lookup-help" role="status">กำลังตรวจรายชื่อบัญชีที่เปิดใช้งาน…</p>'+
    field("วันครบกำหนด","dueOn",input("dueOn","date",""))+
    field("รายละเอียด","description",textarea("description"))+
    field("วาระต้นทาง","agendaId",select("agendaId",'<option value="">ไม่ระบุวาระ</option>'+options.map(a=>'<option value="'+esc(a.id)+'" '+(ctx.agendaId===a.id?"selected":"")+'>'+esc(a.title)+'</option>').join("")),"เลือกเฉพาะวาระของการประชุมที่ระบุ");
 }else if(mode==="taskState"&&t){
  label="อัปเดตภารกิจ";
  body='<p class="muted">'+esc(t.title)+'</p>'+
    field("สถานะ","status",select("status",["doing","blocked","submitted"].map(k=>'<option value="'+k+'" '+(t.status===k?'selected':'')+'>'+esc(statuses[k])+'</option>').join("")))+
    '<p id="taskStatusHelp" class="task-status-help" role="note">'+esc(statusHelp(["doing","blocked","submitted"].includes(t.status)?t.status:"doing"))+'</p>'+
    field("ความคืบหน้าหรือผลการดำเนินงาน *","note",textarea("note","",true).replace('id="f_note"','id="f_note" aria-describedby="taskStatusHelp"'));
 }else if(mode==="taskReview"&&t){
  label=ctx.approve?"ตรวจรับงาน":"ส่งงานกลับไปแก้ไข";
  body='<p class="muted">'+esc(t.title)+'</p>'+field(ctx.approve?"ความเห็น":"เหตุผลที่ต้องแก้ไข *","note",textarea("note","",!ctx.approve));
 }else if(mode==="taskWithdraw"&&t){
  if(t.status!=="submitted"||!isOwner(t))return statusMessage("ดึงงานกลับได้เฉพาะผู้รับผิดชอบ และเฉพาะงานที่ยังรอตรวจรับ",true);
  label="ดึงงานกลับมาแก้ไข";
  body='<p class="muted">'+esc(t.title)+'</p>'+
    '<div class="notice-box">งานจะกลับเป็น “กำลังดำเนินการ” และบันทึกเหตุผลไว้ในประวัติเดิม ผู้ตรวจจะไม่เห็นงานนี้ในรายการรอตรวจจนกว่าจะส่งใหม่</div>'+
    field("เหตุผลที่ดึงงานกลับ *","reason",textarea("reason","",true));
 }else if(mode==="taskOwner"&&t){
  if(!canReview(t.id)||["submitted","approved","cancelled"].includes(t.status))
    return statusMessage("งานที่ส่งให้ตรวจแล้วต้องดึงกลับหรือส่งกลับให้แก้ไขก่อนเปลี่ยนผู้รับผิดชอบ",true);
  label="เปลี่ยนผู้รับผิดชอบ";
  body='<p class="muted">'+esc(t.title)+'</p>'+
    field("ผู้รับผิดชอบ","ownerId",select("ownerId",'<option value="">กำลังโหลดรายชื่อ…</option>'))+
    '<p id="assigneeLookupHelp" class="assignee-lookup-help" role="status">กำลังตรวจรายชื่อบัญชีที่เปิดใช้งาน…</p>'+
    field("เหตุผลที่เปลี่ยนผู้รับผิดชอบ *","reason",textarea("reason","",true))+
    '<div class="notice-box">การเปลี่ยนผู้รับผิดชอบจะบันทึกชื่อผู้รับผิดชอบเดิม ผู้รับผิดชอบใหม่ และเหตุผลลงในประวัติงาน</div>';
 }else if(mode==="linkTask"&&t){
  label="ติดตามงานในการประชุมอีกครั้ง";
  const targets=state.meetings.filter(m=>isEditor(m.id)&&!taskLinks(t.id).some(l=>l.meeting_id===m.id));
  if(!targets.length)return statusMessage("ยังไม่มีการประชุมอื่นที่สามารถเชื่อมกับงานนี้ได้",true);
  body='<p class="muted">'+esc(t.title)+'</p>'+
    field("เลือกการประชุม","meetingId",select("meetingId",targets.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.title)+'</option>').join("")))+
    '<div class="notice-box">เมื่อเชื่อมแล้ว ผู้เข้าร่วมการประชุมใหม่ที่มีสิทธิ์อ่านงานจะเห็นรายละเอียด ความก้าวหน้า และหลักฐานของงานนี้ด้วย โปรดตรวจความเหมาะสมก่อนดำเนินการ</div>';
 }else if(mode==="coverPhoto"&&m){
  if(!isEditor(m.id))return statusMessage("บัญชีนี้ไม่มีสิทธิ์เปลี่ยนภาพปก",true);
  label="ภาพปกการประชุม";
  const existing=m.cover_drive_file_id?"https://drive.google.com/file/d/"+encodeURIComponent(m.cover_drive_file_id)+"/view":"";
  body='<p class="muted">'+esc(displayMeetingTitle(m))+'</p>'+
    '<div class="notice-box">เลือกภาพจาก Google Drive ที่คุณมีสิทธิ์ใช้งาน ผู้ดูการประชุมต้องได้รับสิทธิ์เข้าถึงภาพใน Google Drive ด้วย ไม่ต้องเปลี่ยนเป็นสาธารณะ</div>'+
    '<section class="cover-gallery-panel" aria-label="เลือกภาพจาก Google Drive">'+
     '<div class="cover-gallery-head"><h3>ภาพจาก Google Drive</h3>'+
      '<button class="button small outline" type="button" id="coverGalleryRefresh">ดึงภาพใหม่จาก Drive</button></div>'+
     '<p class="mini" id="coverGalleryStatus" role="status">กำลังอ่านรายการภาพ…</p>'+
     '<div class="cover-gallery-grid" id="coverGalleryItems"></div>'+
     '<details class="cover-folder-options"><summary>เปลี่ยนโฟลเดอร์ภาพการประชุม</summary>'+
      '<label for="coverFolderUrl">ลิงก์โฟลเดอร์ใน Google Drive</label>'+
      '<input type="url" id="coverFolderUrl" value="'+esc(m.photo_drive_folder_id?"https://drive.google.com/drive/folders/"+m.photo_drive_folder_id:"")+'" placeholder="https://drive.google.com/drive/folders/...">'+
      '<button class="button small outline" type="button" id="coverSaveFolder">บันทึกโฟลเดอร์</button>'+
     '</details></section>'+
    '<details class="cover-paste-alternative"><summary>หรือวางลิงก์ภาพด้วยตนเอง</summary>'+
    field("ลิงก์ภาพจาก Google Drive","driveUrl",input("driveUrl","url",existing,false,900),"ใช้ลิงก์ไฟล์ภาพจาก Google Drive เท่านั้น หรือเว้นว่างเพื่อนำภาพปกออก")+
    '</details>'+
    '<div class="cover-preview" aria-label="ตัวอย่างภาพปกจาก Google Drive">'+
      '<img id="coverPreviewImage" alt="ภาพตัวอย่างปกการประชุม" hidden>'+
      '<p id="coverPreviewMessage" role="status">ยังไม่ได้เลือกภาพปก</p>'+
      '<a id="coverPreviewLink" class="button small outline" target="_blank" rel="noopener noreferrer" hidden>เปิดต้นฉบับใน Google Drive</a>'+
    '</div>'+
    '<div class="cover-confirm"><input type="checkbox" id="f_coverConfirmed" name="coverConfirmed" value="yes">'+
    '<label for="f_coverConfirmed">ยืนยันว่าไฟล์ที่เลือกเป็นรูปภาพ ไม่ใช่ PDF หรือเอกสารอื่น และผู้เข้าประชุมได้รับสิทธิ์ดูไฟล์นี้แล้ว</label></div>';
 }else if(mode==="taskNote"&&t){
  label="บันทึกความคืบหน้า";
  body='<p class="muted">'+esc(t.title)+'</p>'+field("บันทึก *","note",textarea("note","",true));
 }else if(mode==="access"&&m){
  label="เพิ่มผู้เข้าร่วมการประชุม";
  body='<p class="muted">'+esc(m.title)+'</p>'+
    '<div class="notice-box">บัญชีต้องได้รับการสร้างในระบบของโรงเรียนก่อน การเพิ่มชื่อที่นี่ไม่ใช่การส่งคำเชิญทางอีเมล</div>'+
    field("รหัสบัญชีผู้ใช้ (UUID) *","userId",input("userId","text","",true,36))+
    field("สิทธิ์ในการประชุม","role",select("role",'<option value="attendee">ผู้เข้าประชุม</option><option value="editor">เลขานุการ / ผู้จัดการวาระ</option><option value="guest">ผู้เข้าร่วมภายนอก</option>'));
 }else if(mode==="driveDoc"&&m){
  label="แนบเอกสารจาก Google Drive";
  body='<p class="muted">'+esc(m.title)+'</p>'+
    '<div class="notice-box">เอกสารจะแสดงเป็นฉบับร่าง ไม่ใช่มติที่รับรองแล้ว ผู้เปิดต้องได้รับสิทธิ์ใน Google Drive ด้วย</div>'+
    field("ชื่อเอกสาร *","title",input("title","text","",true,200))+
    field("ประเภทเอกสาร","documentType",select("documentType",'<option value="proposed_resolution">ร่างมติเสนอเพื่อพิจารณา</option><option value="agenda_draft">ร่างระเบียบวาระ</option><option value="minutes_draft">ร่างรายงานการประชุม</option><option value="other">เอกสารประกอบอื่น ๆ</option>'))+
    field("ลิงก์ Google Drive *","driveUrl",input("driveUrl","url","",true,900));
 }else if(mode==="profile"){
  label="ชื่อที่แสดงของฉัน";
  body=field("ชื่อแสดง *","displayName",input("displayName","text",state.profile?.display_name||"",true,160));
 }else{return;}
 $("modalTitle").textContent=label;$("modalFields").innerHTML=body;
 if(mode==="coverPhoto")updateCoverPreview();
 clearFieldErrors();
 formSubmitting=false;discardPromptActive=false;
 formSnapshot=JSON.stringify(Array.from(new FormData(actionForm).entries()));
 $("submitModal").disabled=false;$("submitModal").textContent="บันทึก";
 modalReturnFocus=document.activeElement;
 modal.showModal();
 if(mode==="coverPhoto")loadCoverGallery(m.id);
 if(mode==="taskOwner")loadAssignableMembers(mode,t.id);
 if(mode==="extParticipant")loadExternalRoster(m.id);
 if(mode==="newTask")loadAssignableMembers(mode,$("f_meetingId")?.value);
 fitModalViewport();
 if(window.matchMedia("(min-width: 901px)").matches)modal.querySelector("input,select,textarea")?.focus();
 else $("modalTitle").focus({preventScroll:true});
}
async function rpc(method,args){
 const {data,error}=await state.client.rpc(method,args);
 if(error)throw error;
 return data;
}
async function reload({silent=false}={}){
 if(!silent){state.loading=true;state.loadError="";render();}
 else setSyncLabel("กำลังโหลดข้อมูลล่าสุด…");
 let changed=true;
 try{
  const c=state.client;
  const queries=[
   c.from("meetings").select("*").order("created_at",{ascending:false}),
   c.from("meeting_access").select("*"),
   c.from("agendas").select("*").is("retired_at",null).order("section").order("position"),
   c.from("decisions").select("*"),
   c.from("minutes").select("*"),
   c.from("tasks").select("*").order("updated_at",{ascending:false}),
   c.from("task_meeting_links").select("*"),
   c.from("profiles").select("id,display_name"),
   c.from("task_updates").select("*").order("created_at",{ascending:false}).limit(200),
   c.from("task_evidence").select("*").order("created_at",{ascending:false}),
   c.from("meeting_documents").select("*").is("archived_at",null).order("added_at",{ascending:false}),
   c.from("meeting_participations").select("*"),
   c.from("external_attendance_reports").select("*").order("updated_at",{ascending:false})
  ];
  const results=await Promise.all(queries);
  const error=results.find(x=>x.error)?.error;
  if(error)throw error;
  const signature=JSON.stringify(results.map(x=>x.data||[]));
  changed=!silent||!!state.loadError||signature!==state.dataSignature||state.loadedDay!==todayISO();
  state.loadError="";syncLabelError=false;
  state.dataSignature=signature;
  state.loadedAt=Date.now();state.loadedDay=todayISO();
  [state.meetings,state.access,state.agendas,state.decisions,state.minutes,
   state.tasks,state.links,state.profiles,state.updates,state.evidence,state.documents,
   state.participations,state.externalReports]=results.map(x=>x.data||[]);
  if(state.activeMeeting&&!meeting(state.activeMeeting))state.activeMeeting=null;
  return true;
 }catch(error){
  // A background refresh keeps the data already on screen instead of replacing it with an error page.
  if(silent){changed=false;setSyncLabel("โหลดข้อมูลล่าสุดไม่ได้ ข้อมูลที่เห็นอาจไม่ใช่ล่าสุด",true);}
  else state.loadError=friendlyError(error);
  return false;
 }finally{
  state.loading=false;
  if(changed&&silent){const y=window.scrollY;render();window.scrollTo(0,y);}
  else if(changed)render();
  else updateAppChrome();
 }
}
async function bootstrap(){
 if(!state.client)return;
 const previousUserId=state.user?.id||null;
 try{
  const {data:{user},error}=await state.client.auth.getUser();
  if(error&&error.message!=="Auth session missing!")throw error;
  state.user=user||null;
  if(!user){
   window.BWDMeetingPdfReader?.close?.();closeTaskHistory();
   state.member=null;clearPrivateView();setVisible("loginSection",true);
   setVisible("workspace",false);setVisible("blocked",false);$("logout").hidden=true;$("accountMenu").hidden=true;$("accountMenu").open=false;$("accountName").textContent="";return;
  }
  $("logout").hidden=false;$("accountMenu").hidden=false;$("accountName").textContent=user.email||"บัญชีผู้ใช้";
  const {data:membership,error:membershipError}=await state.client.from("workspace_members").select("role,active").eq("user_id",user.id).maybeSingle();
  if(membershipError)throw membershipError;
  if(!membership?.active){
    closeTaskHistory();state.member=null;clearPrivateView();setVisible("workspace",false);setVisible("blocked",true);setVisible("loginSection",false);return;
  }
  state.member=membership;
  const {data:profile}=await state.client.from("profiles").select("id,display_name").eq("id",user.id).maybeSingle();
  state.profile=profile||null;
  $("roleLabel").textContent=roles[membership.role]||membership.role;
  setVisible("workspace",true);setVisible("loginSection",false);setVisible("blocked",false);
  // Same account re-checked (e.g. token refresh after the Mac wakes): refresh quietly instead of flashing the loader.
  await reload({silent:!!state.loadedAt&&previousUserId===user.id});
 }catch(err){
  closeTaskHistory();state.user=null;state.member=null;clearPrivateView();
  setVisible("workspace",false);setVisible("blocked",false);setVisible("loginSection",true);
  $("loginMessage").textContent="ไม่สามารถโหลดข้อมูล: "+friendlyError(err);
 }
}

/* EXT-02: external participation is a distinct workflow from official school minutes. */
const externalReportLabels={draft:"ร่างรายงาน",submitted:"รอตรวจทาน",returned:"ส่งกลับให้แก้ไข",reviewed:"ตรวจทานแล้ว"};
const participationLabels={unknown:"ยังไม่ยืนยันการเข้าร่วม",planned:"มีกำหนดเข้าร่วม",attended:"ยืนยันว่าเข้าร่วมแล้ว",absent:"ไม่ได้เข้าร่วม"};
const participationRoleLabels={attendee:"ผู้เข้าร่วม",representative:"ผู้แทน",observer:"ผู้สังเกตการณ์",committee:"กรรมการ",coordinator:"ผู้ประสานงาน"};
const hostLabels={area:"เขตพื้นที่การศึกษา",network:"กลุ่มเครือข่าย",school:"โรงเรียนอื่น",other:"หน่วยงานอื่น"};
let externalRosterRequest=0,externalRosterLoading=false;
function externalParticipation(m){return state.participations.find(p=>p.meeting_id===m.id&&p.user_id===state.user?.id);}
function ownExternalReport(m){return state.externalReports.find(r=>r.meeting_id===m.id&&r.author_id===state.user?.id);}
function externalReportDetails(r){
 const labels=[["สาระสำคัญที่ได้รับทราบ",r.summary],["ข้อสั่งการหรือกำหนดส่งจากหน่วยงานผู้จัด",r.directives],
               ["เรื่องที่เกี่ยวข้องกับโรงเรียน",r.school_impact],["ข้อเสนอเพื่อดำเนินการ",r.proposed_actions]];
 return labels.map(([title,value])=>'<div class="ext-report-section"><h4>'+esc(title)+'</h4>'+
  (String(value||"").trim()?'<p class="note">'+esc(value)+'</p>':'<p class="muted">ยังไม่ได้บันทึก</p>')+'</div>').join("");
}
function renderExternalReport(r,m){
 const mine=r.author_id===state.user?.id,reviewer=isEditor(m.id)&&!mine,locked=m.status==="archived";
 const status=externalReportLabels[r.status]||"รอตรวจสถานะ";
 return '<article class="ext-report-card"><div class="ext-report-head"><h3>รายงานของ '+esc(fullName(r.author_id))+'</h3>'+
   '<span class="status '+(r.status==="reviewed"?"green":r.status==="returned"?"gold":"")+'">'+esc(status)+'</span></div>'+
   '<p class="mini">ฉบับที่ '+esc(r.version)+' — รายงานผลการเข้าร่วม ไม่ใช่รายงานการประชุมฉบับรับรองของเจ้าภาพ</p>'+
   externalReportDetails(r)+
   (r.review_note?'<p class="ext-review-note"><strong>ความเห็นผู้ตรวจ:</strong> '+esc(r.review_note)+'</p>':"")+
   '<div class="actions">'+
    (mine&&!locked&&["draft","returned"].includes(r.status)?button("แก้ไขรายงาน","extReport",{"meeting-id":m.id},"primary"):"")+
    (mine&&!locked&&r.status==="draft"&&String(r.summary||"").trim()?button("ส่งรายงานให้ตรวจ","extSubmit",{"meeting-id":m.id},"outline"):"")+
    (mine&&!locked&&r.status==="submitted"?button("ดึงรายงานกลับมาแก้ไข","extWithdraw",{"meeting-id":m.id}):"")+
    (reviewer&&!locked&&r.status==="submitted"?button("ตรวจทานผ่าน","extApprove",{"meeting-id":m.id,"author-id":r.author_id},"primary")+
      button("ส่งกลับให้แก้ไข","extReject",{"meeting-id":m.id,"author-id":r.author_id},"outline"):"")+
   '</div></article>';
}
function externalDocumentMarkup(d){
 const fileId=String(d.drive_file_id||"");
 if(!/^[A-Za-z0-9_-]{10,128}$/.test(fileId))return "";
 const href="https://drive.google.com/file/d/"+encodeURIComponent(fileId)+"/view";
 return '<div class="item"><h3>'+esc(d.title||"เอกสารประกอบ")+'</h3>'+
  '<p class="mini">เอกสารอ้างอิงที่ผู้เข้าร่วมแนบ โปรดตรวจสอบต้นฉบับและสิทธิ์การเปิดใน Google Drive</p>'+
  '<div class="actions">'+button("อ่าน PDF ในเว็บ","readMeetingPdf",{"document-id":d.id},"primary")+
   '<a class="button small outline" href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">เปิดใน Google Drive</a></div></div>';
}
function externalMeetingCard(m){
 const count=state.externalReports.filter(r=>r.meeting_id===m.id).length;
 const docs=state.documents.filter(d=>d.meeting_id===m.id).length;
 return '<article class="card meeting-card ext-meeting-card">'+
  '<div class="meeting-card-head"><span class="meeting-type">ไปร่วมประชุมภายนอก</span>'+
  '<span class="status">บันทึกผลการเข้าร่วม</span></div>'+
  '<h3>'+esc(displayMeetingTitle(m))+'</h3>'+
  '<p class="meeting-date">'+esc(formatDate(m.scheduled_on))+(m.location?' · '+esc(m.location):'')+'</p>'+
  '<p class="ext-host">หน่วยงานผู้จัด: '+esc(m.host_organization||"ยังไม่ระบุ")+'</p>'+
  '<p class="meeting-counts">'+count+' รายงาน · '+docs+' เอกสาร</p>'+
  '<div class="actions">'+button("เปิดรายละเอียด","openMeeting",{"meeting-id":m.id},"primary")+'</div></article>';
}
function renderExternalMeeting(m){
 const editable=isEditor(m.id),self=externalParticipation(m),own=ownExternalReport(m);
 const allowedSelf=isStaff()&&!!self&&self.attendance_status!=="absent"&&m.status!=="archived";
 const parts=state.participations.filter(p=>p.meeting_id===m.id);
 const reports=state.externalReports.filter(r=>r.meeting_id===m.id);
 const docs=state.documents.filter(d=>d.meeting_id===m.id);
 const pRows=parts.length?parts.map(p=>'<div class="ext-person"><strong>'+esc(fullName(p.user_id))+'</strong>'+
    '<span class="mini">'+esc(participationRoleLabels[p.participation_role]||"ผู้เข้าร่วม")+' · '+
    esc(participationLabels[p.attendance_status]||"รอตรวจสถานะ")+'</span></div>').join(""):empty("ยังไม่ได้บันทึกผู้เข้าร่วมจริง");
 const ownActions=self&&m.status!=="archived"?
   '<div class="actions">'+
     (["unknown","planned","absent"].includes(self.attendance_status)?button(self.attendance_status==="absent"?"แก้ไข: ฉันเข้าร่วมจริง":"ยืนยันว่าเข้าร่วมแล้ว","extMarkAttendance",{"meeting-id":m.id,"attendance-status":"attended"},"outline"):"")+
     (["unknown","planned"].includes(self.attendance_status)&&!own?button("แจ้งว่าไม่ได้เข้าร่วม","extMarkAttendance",{"meeting-id":m.id,"attendance-status":"absent"},"subtle"):"")+
   '</div>':"";
 const reportActions=allowedSelf&&!own?button("＋ เขียนรายงานผลของฉัน","extReport",{"meeting-id":m.id},"primary"):"";
 const canAttach=allowedSelf&&(!own||["draft","returned"].includes(own.status));
 return '<div class="meeting-detail ext-meeting-detail">'+
  '<div class="meeting-back">'+button("← กลับรายการประชุม","backMeetings")+'</div>'+
  '<header class="meeting-detail-head"><div><p class="eyebrow">ไปร่วมประชุมภายนอก · '+esc(names[m.kind]||"การประชุม")+'</p>'+
   '<h2>'+esc(displayMeetingTitle(m))+'</h2><p class="meeting-date">'+esc(formatDate(m.scheduled_on))+
   ' · '+esc(m.location||"ยังไม่ระบุสถานที่")+'</p></div>'+
   '<div class="meeting-badges"><span class="status">รายงานผลการเข้าร่วม</span></div></header>'+
  '<div class="notice-box">นี่เป็นบันทึกของบุคลากรโรงเรียน ไม่ใช่รายงานการประชุมที่เจ้าภาพรับรองแล้ว และยังไม่มีการส่งข้อสั่งการไปเป็นมติของโรงเรียนอัตโนมัติ</div>'+
  section("ข้อมูลผู้จัดประชุม",'<p><strong>หน่วยงานผู้จัด:</strong> '+esc(m.host_organization||"ยังไม่ระบุ")+
   '</p><p class="mini">ประเภทหน่วยงาน: '+esc(hostLabels[m.host_type]||"ยังไม่ระบุ")+
   ' · วัน/เวลา: '+esc(formatDate(m.scheduled_on))+' (ยังไม่บันทึกเวลาเริ่ม–เลิก)</p>')+
  section("รายชื่อและสถานะการเข้าร่วม",pRows+ownActions+
   (editable&&m.status!=="archived"?'<div class="actions">'+button("＋ เพิ่มผู้เข้าร่วมที่มีบัญชีแล้ว","extParticipant",{"meeting-id":m.id})+'</div>':""))+
  section("รายงานผลการเข้าร่วม",'<div class="notice-box">สรุปสาระสำคัญและข้อสั่งการจากแหล่งที่ตรวจสอบได้ ผู้เข้าร่วมแต่ละคนบันทึกรายงานของตนเอง</div>'+
    (reports.length?reports.map(r=>renderExternalReport(r,m)).join(""):empty("ยังไม่มีรายงานผลการเข้าร่วมที่คุณมีสิทธิ์อ่าน"))+
    '<div class="actions">'+reportActions+'</div>')+
  section("เอกสารและหลักฐาน",docs.length?docs.map(externalDocumentMarkup).join(""):empty("ยังไม่ได้แนบเอกสารจาก Google Drive"),
   canAttach?button("＋ แนบลิงก์หลักฐานจาก Drive","extDocument",{"meeting-id":m.id},"primary"):"")+
  section("เรื่องที่ต้องดำเนินการ",'<div class="notice-box">การส่งเรื่องเข้าวาระประชุมครูหรือเชื่อมงานมอบหมายจะดำเนินการใน EXT-03 หลังตรวจสอบเนื้อหาและผู้รับผิดชอบแล้ว ไม่สร้างงานหรือมติจากรายงานนี้อัตโนมัติ</div>')+
  '</div>';
}

function meetingCard(m){
 if(m.meeting_mode==="externally_hosted")return externalMeetingCard(m);
 const agendaCount=state.agendas.filter(a=>a.meeting_id===m.id).length;
 const taskCount=state.links.filter(l=>l.meeting_id===m.id).length;
 const docCount=state.documents.filter(d=>d.meeting_id===m.id).length;
 return '<article class="card meeting-card">'+
   '<div class="meeting-card-head"><span class="meeting-type">'+esc(names[m.kind]||"การประชุม")+'</span>'+meetingStatusLabel(m.status)+'</div>'+
   meetingCoverMarkup(m)+
   '<h3>'+esc(displayMeetingTitle(m))+'</h3>'+
   '<p class="meeting-date">'+esc(formatDate(m.scheduled_on))+(m.location?' · '+esc(m.location):'')+'</p>'+
   '<p class="meeting-counts">'+agendaCount+' วาระย่อย · '+docCount+' เอกสาร · '+taskCount+' ภารกิจ</p>'+
   '<div class="actions">'+button("เปิดรายละเอียด","openMeeting",{"meeting-id":m.id},"primary")+'</div></article>';
}
function taskCard(t,full=true){
 const links=taskLinks(t.id);
 const origin=[...new Set(links.map(l=>{const m=meeting(l.meeting_id);return m?displayMeetingTitle(m):null;}).filter(Boolean))].join(" • ");
 const mine=isOwner(t),reviewer=canReview(t.id);
 const updates=state.updates.filter(u=>u.task_id===t.id);
 const upd=updates.slice(0,2);
 const attachments=state.evidence.filter(e=>e.task_id===t.id);
 const canUpdate=(mine||reviewer)&&!["approved","cancelled","submitted"].includes(t.status);
 const canApprove=reviewer&&!mine&&t.status==="submitted";
 const canWithdraw=mine&&t.status==="submitted";
 const canUpload=mine||reviewer;
 const primary=canApprove?button("ตรวจรับ","taskApprove",{"task-id":t.id},"primary"):
   canUpdate?button("อัปเดตงาน","taskState",{"task-id":t.id},"primary"):
   canWithdraw?button("ดึงงานกลับมาแก้ไข","taskWithdraw",{"task-id":t.id}):"";
 const moreActions=
   (canApprove?button("ส่งกลับให้แก้ไข","taskReject",{"task-id":t.id},"danger"):"")+
   (reviewer&&!["submitted","approved","cancelled"].includes(t.status)?button("เปลี่ยนผู้รับผิดชอบ","taskOwner",{"task-id":t.id}):"")+
   (canUpload?button("เพิ่มบันทึก","taskNote",{"task-id":t.id}):"")+
   (reviewer?button("ติดตามในการประชุมอื่น","linkTask",{"task-id":t.id}):"");
 const fileInputId="evidence-"+t.id;
 const evidenceInput=canUpload?
   '<div class="field task-evidence-upload"><label for="'+esc(fileInputId)+'">แนบหลักฐาน (PDF/รูปภาพ สูงสุด 10 MB)</label>'+
   '<input id="'+esc(fileInputId)+'" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" data-evidence-upload="'+esc(t.id)+'"></div>':"";
 const evidenceList=attachments.length?
   '<div class="task-evidence-list"><h4>ไฟล์หลักฐาน ('+attachments.length+')</h4>'+
   attachments.map(e=>'<div class="evidence-file"><div class="evidence-file-name">'+esc(e.original_name||"ไฟล์หลักฐาน")+'</div>'+
     '<div class="actions">'+button("ดูตัวอย่าง","previewEvidence",{"object-path":e.object_path},"primary")+
       button("ดาวน์โหลด","downloadEvidence",{"object-path":e.object_path})+'</div></div>').join("")+'</div>':"";
 const history=upd.length?
   '<div class="task-history"><h4>ประวัติงานล่าสุด</h4>'+
   upd.map(u=>'<div class="feed">'+esc(formatDate((u.created_at||"").slice(0,10)))+' • '+esc(fullName(u.author_id))+
     ' • '+esc(statuses[u.new_status]||u.new_status)+(u.note?'<p>'+esc(u.note)+'</p>':'')+'</div>').join("")+
   (updates.length>upd.length?'<p class="mini">มีรายการเพิ่มเติม โปรดเปิดดูประวัติทั้งหมด</p>':"")+'</div>':"";
 const countLabel=attachments.length+" ไฟล์ · ดูประวัติ";
 if(!full)return '<article class="card task-card task-card-overview">'+
   '<div class="task-card-head"><h3>'+esc(t.title)+'</h3>'+statusLabel(t.status)+'</div>'+
   '<div class="task-meta"><p><span>ผู้รับผิดชอบ</span><strong>'+esc(t.owner_id?fullName(t.owner_id):"ยังไม่มอบหมาย")+'</strong></p>'+
   '<p><span>กำหนดส่ง</span><strong>'+esc(formatDate(t.due_on))+'</strong>'+dueBadge(t)+'</p></div>'+
   (primary?'<div class="task-primary">'+primary+'</div>':"")+
   '<div class="actions">'+button("ดูรายละเอียดและประวัติ","goTasks")+'</div></article>';
 return '<article class="card task-card" data-task-card="'+esc(t.id)+'">'+
   '<div class="task-card-head"><h3>'+esc(t.title)+'</h3>'+statusLabel(t.status)+'</div>'+
   '<div class="task-meta"><p><span>ผู้รับผิดชอบ</span><strong>'+esc(t.owner_id?fullName(t.owner_id):"ยังไม่มอบหมาย")+'</strong></p>'+
   '<p><span>กำหนดส่ง</span><strong>'+esc(formatDate(t.due_on))+'</strong>'+dueBadge(t)+'</p></div>'+
   (primary?'<div class="task-primary">'+primary+'</div>':"")+
   '<details class="task-details" data-task-details="'+esc(t.id)+'" '+(state.taskDetailsOpen[t.id]?'open':"")+'>'+
     '<summary><span>รายละเอียดและหลักฐาน</span><span class="task-detail-count">'+countLabel+'</span>'+
       '<span class="task-detail-chevron" aria-hidden="true">⌄</span></summary>'+
     '<div class="task-detail-body">'+
       (origin?'<p class="task-origin">จากการประชุม: '+esc(origin)+'</p>':"")+
       (t.description?'<div class="task-description"><h4>รายละเอียดงาน</h4><p>'+esc(t.description)+'</p></div>':"")+
       (moreActions?'<div class="actions task-more-actions">'+moreActions+'</div>':"")+
       (canUpload||attachments.length?'<details class="task-subdetails"><summary>หลักฐานและไฟล์ ('+attachments.length+')</summary><div class="task-subdetails-body">'+evidenceInput+evidenceList+'</div></details>':"")+
       '<details class="task-subdetails"><summary>ประวัติความคืบหน้า</summary><div class="task-subdetails-body">'+history+button("ดูประวัติทั้งหมด","viewTaskHistory",{"task-id":t.id})+'</div></details>'+
       (!t.description&&!origin&&!moreActions&&!canUpload&&!attachments.length&&!history?'<p class="mini">ยังไม่มีรายละเอียดเพิ่มเติม</p>':"")+
     '</div></details>'+
   '</article>';
}
function todayMeetingRow(m){
 const external=m.meeting_mode==="externally_hosted";
 const kind=external?"ไปร่วมประชุมภายนอก":(names[m.kind]||"การประชุม");
 const where=external?(m.host_organization||m.location||""):(m.location||"");
 return '<li class="today-row"><span class="today-when">'+esc(dayLabel(m.scheduled_on))+'</span>'+
  '<span class="today-what"><strong>'+esc(displayMeetingTitle(m))+'</strong><small>'+esc(kind)+(where?' · '+esc(where):'')+'</small></span>'+
  button("เปิด","openMeeting",{"meeting-id":m.id})+'</li>';
}
function todayTaskGroup(id,title,tasks,limit=6,tone=""){
 if(!tasks.length)return "";
 const shown=tasks.slice(0,limit);
 return '<div class="today-group" id="'+esc(id)+'"><h3 class="today-group-title'+(tone?' '+tone:'')+'">'+esc(title)+' <span>'+tasks.length+'</span></h3>'+
  '<div class="cards">'+shown.map(t=>taskCard(t,false)).join("")+'</div>'+
  (tasks.length>shown.length?'<p class="mini">และอีก '+(tasks.length-shown.length)+' งาน ดูได้ที่หน้าภารกิจ</p>':"")+'</div>';
}
function todayMetric(value,label,target,tone=""){
 return '<a class="metric today-metric'+(tone&&value?' '+tone:'')+'" href="#'+esc(target)+'"><strong>'+value+'</strong><small>'+esc(label)+'</small></a>';
}
function todaySummary(d){
 const parts=[];
 if(d.overdue.length)parts.push("งานเลยกำหนด "+d.overdue.length+" งาน");
 if(d.dueToday.length)parts.push("งานครบกำหนดวันนี้ "+d.dueToday.length+" งาน");
 if(d.meetingsToday.length)parts.push("ประชุมวันนี้ "+d.meetingsToday.length+" รายการ");
 if(d.review.length)parts.push("งานรอคุณตรวจรับ "+d.review.length+" งาน");
 return parts.length?"วันนี้มี"+parts.join(" "):"วันนี้ไม่มีงานเลยกำหนดหรือประชุมที่ต้องเข้า";
}
/* TODAY-01: the first tab answers "what needs me today?" instead of listing the newest records. */
function renderOverview(){
 const d=todayData();
 const weekCount=d.meetingsToday.length+d.meetingsWeek.length;
 const meetingsInner=d.meetingsToday.length?'<ul class="today-list">'+d.meetingsToday.map(todayMeetingRow).join("")+'</ul>':
  empty("วันนี้ไม่มีประชุม")+(!d.meetingsWeek.length&&d.nextMeeting?'<ul class="today-list today-next">'+todayMeetingRow(d.nextMeeting)+'</ul>':"");
 const taskInner=(d.overdue.length||d.dueSoon.length)?
   todayTaskGroup("today-overdue","เลยกำหนด",d.overdue,6,"danger")+
   todayTaskGroup("today-due","ครบกำหนดภายใน 7 วัน",d.dueSoon,6):
   empty(state.tasks.some(isOwner)?"ไม่มีงานที่เลยกำหนดหรือครบกำหนดใน 7 วันนี้":"ยังไม่มีงานที่มอบหมายให้บัญชีนี้");
 return '<div class="today-hero"><p class="today-date">'+esc(todayHeading())+'</p><p class="today-summary">'+esc(todaySummary(d))+'</p></div>'+
  '<div class="row-grid today-metrics">'+
   todayMetric(d.overdue.length,"งานเลยกำหนด","today-tasks","danger")+
   todayMetric(d.dueSoon.length,"ครบกำหนดใน 7 วัน","today-tasks","warn")+
   todayMetric(d.review.length,"รอฉันตรวจรับ",d.review.length?"today-review":"today-tasks")+
   todayMetric(weekCount,"ประชุม 7 วันนี้","today-meetings")+'</div>'+
  '<div id="today-meetings">'+section("ประชุมวันนี้",meetingsInner,button("ดูการประชุมทั้งหมด","goMeetings"))+'</div>'+
  (d.meetingsWeek.length?section("ประชุม 7 วันข้างหน้า",'<ul class="today-list">'+d.meetingsWeek.map(todayMeetingRow).join("")+'</ul>'):"")+
  '<div id="today-tasks">'+section("งานที่ต้องติดตาม",taskInner+
    (d.otherOpen.length?'<p class="mini today-more">งานอื่นที่ยังไม่ปิดอีก '+d.otherOpen.length+' งาน (ยังไม่ถึงกำหนดหรือไม่มีกำหนดส่ง)</p>':""),
    button("ดูภารกิจทั้งหมด","goTasks"))+'</div>'+
  (d.review.length?'<div id="today-review">'+section("รอให้ฉันตรวจรับ",'<div class="cards">'+d.review.slice(0,6).map(t=>taskCard(t,false)).join("")+'</div>')+'</div>':"")+
  (d.followUp.length?section("งานในการประชุมที่ฉันดูแลซึ่งเลยกำหนด",'<div class="cards">'+d.followUp.slice(0,6).map(t=>taskCard(t,false)).join("")+'</div>'):"")+
  '<div class="notice-box">ระบบยังไม่ส่งแจ้งเตือนให้ผู้รับผิดชอบโดยอัตโนมัติ กรุณาเข้ามาตรวจงานและติดตามงานที่ส่งตรวจในระบบ</div>'+
  '<div class="actions">'+button("แก้ไขชื่อที่แสดง","profile")+'</div>';
}
function renderMeetings(){
 if(state.activeMeeting){
  const m=meeting(state.activeMeeting);
  if(m)return renderMeeting(m);
  state.activeMeeting=null;
 }
 const create=isAdmin()||state.member?.role==="secretary";
 const sorted=state.meetings.slice().sort((a,b)=>(b.scheduled_on||"").localeCompare(a.scheduled_on||"")||(b.created_at||"").localeCompare(a.created_at||""));
 const modes={all:()=>true,school:m=>!["externally_hosted","co_hosted"].includes(m.meeting_mode),
   external:m=>m.meeting_mode==="externally_hosted",joint:m=>m.meeting_mode==="co_hosted"};
 const filtered=sorted.filter(m=>(modes[state.meetingFilter]||modes.all)(m));
 return '<div class="flex-between meeting-list-head"><h2>รายการประชุมที่เข้าถึงได้</h2>'+
  '<div class="actions">'+(create?button("＋ โรงเรียนจัดประชุม","newMeeting",{},"outline"):"")+
  (isStaff()?button("＋ ไปร่วมประชุมภายนอก","newExternalMeeting",{},"primary"):"")+'</div></div>'+
  '<label class="ext-filter-label" for="meetingFilter">แสดงการประชุมตามประเภท</label>'+
  '<select id="meetingFilter" class="ext-meeting-filter" aria-label="กรองตามประเภทการประชุม">'+
   [['all','ทั้งหมด'],['school','โรงเรียนจัด'],['external','ไปร่วมภายนอก'],['joint','ร่วมจัดประชุม']].map(([key,label])=>
     '<option value="'+key+'" '+(state.meetingFilter===key?"selected":"")+'>'+label+'</option>').join("")+'</select>'+
  (filtered.length?'<div class="cards meeting-cards">'+filtered.map(meetingCard).join("")+'</div>':
   empty("ยังไม่มีรายการประชุมตามประเภทที่เลือก"));
}
function renderMeeting(m){
 if(m.meeting_mode==="externally_hosted")return renderExternalMeeting(m);
 const editable=isEditor(m.id),min=minute(m.id);
 const ag=state.agendas.filter(a=>a.meeting_id===m.id).slice().sort((a,b)=>Number(a.section)-Number(b.section)||Number(a.position||0)-Number(b.position||0)||(a.title||"").localeCompare(b.title||"","th"));
 const linked=state.links.filter(l=>l.meeting_id===m.id);
 const attendees=state.access.filter(a=>a.meeting_id===m.id);
 const docs=state.documents.filter(d=>d.meeting_id===m.id);
 const latestDoc=docs.find(d=>/^[A-Za-z0-9_-]{10,128}$/.test(d.drive_file_id||""));
 const numbers=[...new Set(ag.map(a=>String(a.section)))].sort((a,b)=>Number(a)-Number(b));
 const agendas=ag.length?'<div class="agenda-groups">'+
   numbers.map(n=>renderAgendaGroup(m,n,ag.filter(a=>String(a.section)===n),numbers[0],editable)).join("")+
   '</div>':empty("ยังไม่มีหัวข้อวาระ");
 const agendaControls=ag.length?'<div class="agenda-controls">'+
   button("เปิดทุกหมวด","expandAgendas",{"meeting-id":m.id})+
   button("ย่อทุกหมวด","collapseAgendas",{"meeting-id":m.id})+'</div>':'';
 const jump='<nav class="meeting-jump" aria-label="ไปยังส่วนต่าง ๆ ของการประชุม">'+
   '<a href="#bwd-agenda">'+ag.length+' หัวข้อย่อย</a>'+
   '<a href="#bwd-documents">เอกสาร ('+docs.length+')</a>'+
   '<a href="#bwd-minutes">รายงาน</a>'+
   '<a href="#bwd-tasks">ภารกิจ ('+linked.length+')</a>'+
   '<a href="#bwd-participants">ผู้เข้าร่วม</a></nav>';
 return '<div class="meeting-detail">'+
   '<div class="meeting-back">'+button("← กลับรายการประชุม","backMeetings")+'</div>'+
   '<header class="meeting-detail-head"><div><p class="eyebrow">'+esc(names[m.kind]||"การประชุม")+'</p>'+
   '<h2>'+esc(displayMeetingTitle(m))+'</h2>'+
   '<p class="meeting-date">'+esc(formatDate(m.scheduled_on))+' · '+esc(m.location||"ยังไม่กำหนดสถานที่")+'</p></div>'+
   '<div class="meeting-badges">'+meetingStatusLabel(m.status)+'<span class="role-pill">'+(editable?"แก้ไขได้":"อ่านอย่างเดียว")+'</span></div></header>'+
   '<div class="meeting-cover-detail">'+meetingCoverMarkup(m)+
   (editable?'<div class="meeting-cover-tools">'+button(m.cover_drive_file_id?"เปลี่ยนภาพปก":"เลือกภาพปกจาก Google Drive","coverPhoto",{"meeting-id":m.id})+'</div>':"")+'</div>'+
   jump+
   (latestDoc?'<div class="actions meeting-current-document">'+button(latestDoc.document_type==="minutes_draft"?"เปิดรายงานการประชุม":"อ่านเอกสารล่าสุด","readMeetingPdf",{"document-id":latestDoc.id},"primary")+"</div>":"")+
   '<div id="bwd-agenda" class="meeting-target">'+
   section("ระเบียบวาระ",agendaControls+agendas+
     (m.meeting_mode!=="co_hosted"?'<div class="actions doc02-entry">'+button("จัดทำร่างและพรีวิววาระ A4","doc02Preview",{"meeting-id":m.id,"doc-type":"agenda"},"outline")+"</div>":""),
     editable&&m.status!=="ratified"?button("＋ เพิ่มวาระ","newAgenda",{"meeting-id":m.id},"primary"):"")+'</div>'+
   '<div id="bwd-documents" class="meeting-target">'+
   section("เอกสารประกอบการประชุม",docs.length?docs.map(meetingDocumentMarkup).join(""):empty("ยังไม่มีเอกสารประกอบ"),
    editable&&m.status!=="archived"&&m.status!=="ratified"?button("＋ แนบลิงก์ Google Drive","attachDriveDoc",{"meeting-id":m.id},"primary"):"")+'</div>'+
  '<div id="bwd-minutes" class="meeting-target">'+section("รายงานการประชุม",'<div class="flex-between"><span class="status">'+esc(min?.status==="approved"?"ตรวจทานแล้ว":min?.status==="submitted"?"รอตรวจทาน":"ฉบับร่าง")+'</span>'+
    (min?.version?'<span class="mini">ฉบับแก้ไข '+min.version+'</span>':'')+'</div>'+
    (min?.body?'<p class="note">'+esc(min.body)+'</p>':empty("ยังไม่มีรายงานการประชุม"))+
    '<div class="notice-box">การอนุมัติในระบบเป็นการตรวจทานของผู้บริหาร ไม่แทนการรับรองรายงานตามระเบียบของคณะกรรมการสถานศึกษา</div>'+
    '<div class="actions">'+
    (m.meeting_mode!=="co_hosted"?button("จัดทำร่างรายงานแบบที่ 11 และพรีวิว A4","doc02Preview",{"meeting-id":m.id,"doc-type":"minutes"},"outline"):"")+
    (editable&&(!min||min.status==="draft")?button("เขียน / แก้ไขรายงาน","minutes",{"meeting-id":m.id}):"")+
    (editable&&min?.status==="draft"&&min.body?button("ส่งให้ตรวจทาน","submitMinutes",{"meeting-id":m.id},"primary"):"")+
    (isAdmin()&&min?.status==="submitted"&&min.updated_by!==state.user?.id?button("ยืนยันตรวจทาน","approveMinutes",{"meeting-id":m.id},"primary")+button("ส่งกลับให้แก้ไข","rejectMinutes",{"meeting-id":m.id},"danger"):"")+
    (min?.status==="approved"?button("พิมพ์ / บันทึกเป็น PDF","printMinutes",{"meeting-id":m.id}):"")+'</div>')+
  '</div><div id="bwd-tasks" class="meeting-target">'+section("งานที่เชื่อมกับการประชุม",linked.length?'<div class="cards">'+[...new Map(linked.map(l=>state.tasks.find(t=>t.id===l.task_id)).filter(Boolean).map(t=>[t.id,t])).values()].map(t=>taskCard(t)).join("")+'</div>':empty("ยังไม่มีภารกิจที่เชื่อมกับการประชุม"),
    editable?button("＋ เพิ่มงาน","newTask",{"meeting-id":m.id},"primary"):"")+
  '</div><div id="bwd-participants" class="meeting-target">'+section("ผู้มีสิทธิ์เข้าถึง",attendees.length?attendees.map(a=>'<div class="item">'+esc(fullName(a.user_id))+' <span class="status">'+esc(a.role==="editor"?"ผู้จัดการ":a.role==="guest"?"ผู้เข้าร่วมภายนอก":"ผู้เข้าประชุม")+'</span></div>').join(""):empty("ไม่มีผู้เข้าร่วมในรายชื่อ"),
    editable?button("เพิ่มผู้เข้าร่วม","addAccess",{"meeting-id":m.id}):"")+'</div></div>';
}


function historyEntryMarkup(item){
 const label=statuses[item.new_status]||item.new_status||"บันทึกเพิ่มเติม";
 return '<article class="task-history-entry"><span class="task-history-dot" aria-hidden="true"></span>'+
   '<div class="task-history-entry-content"><p class="task-history-heading">'+esc(label)+'</p>'+
   '<p class="task-history-meta">'+esc(formatHistoryDate(item.created_at))+' · '+esc(fullName(item.author_id))+'</p>'+
   (item.note?'<p class="task-history-note">'+esc(item.note)+'</p>':"")+'</div></article>';
}
function closeTaskHistory(){
 const dialog=$("taskHistoryDialog");
 if(dialog.open)dialog.close();
}
async function openTaskHistory(taskId){
 const task=state.tasks.find(t=>t.id===taskId);
 if(!task)return statusMessage("ไม่พบภารกิจที่คุณมีสิทธิ์ดู",true);
 const dialog=$("taskHistoryDialog");
 if(dialog.open)dialog.close();
 historyTaskId=task.id;historyOffset=0;historyTotal=null;historySeen.clear();
 ++historyRequest;historyReturnFocus=document.activeElement;
 $("taskHistoryTaskName").textContent=task.title;
 $("taskHistoryBody").replaceChildren();
 $("taskHistoryCount").textContent="";
 $("taskHistoryMore").hidden=true;
 dialog.showModal();
 $("taskHistoryClose").focus({preventScroll:true});
 await loadMoreTaskHistory();
}
async function loadMoreTaskHistory(){
 if(historyLoading||!historyTaskId||!$("taskHistoryDialog").open)return;
 historyLoading=true;
 const ticket=historyRequest,taskId=historyTaskId;
 const more=$("taskHistoryMore");
 more.disabled=true;more.hidden=false;more.textContent="กำลังโหลด…";
 try{
  // The existing SELECT RLS policy restricts updates to tasks visible to this user.
  const {data,error,count}=await state.client.from("task_updates")
    .select("id,task_id,author_id,new_status,note,created_at",{count:"exact"})
    .eq("task_id",taskId).order("created_at",{ascending:false}).order("id",{ascending:false})
    .range(historyOffset,historyOffset+HISTORY_PAGE_SIZE-1);
  if(error)throw error;
  if(ticket!==historyRequest||!$("taskHistoryDialog").open||taskId!==historyTaskId)return;
  const rows=data||[];
  for(const item of rows){
   if(historySeen.has(item.id))continue;
   historySeen.add(item.id);
   const holder=document.createElement("div");
   holder.innerHTML=historyEntryMarkup(item);
   $("taskHistoryBody").append(...holder.childNodes);
  }
  historyOffset+=rows.length;
  if(Number.isFinite(count))historyTotal=count;
  $("taskHistoryCount").textContent=historyTotal===null?
    "แสดง "+historySeen.size+" บันทึก":"แสดง "+historySeen.size+" จาก "+historyTotal+" บันทึก";
  if(historySeen.size===0)$("taskHistoryBody").innerHTML='<p class="empty">ยังไม่มีประวัติที่บันทึกไว้</p>';
  more.hidden=rows.length<HISTORY_PAGE_SIZE||(historyTotal!==null&&historyOffset>=historyTotal);
  more.textContent="โหลดเพิ่มเติม 20 รายการ";
 }catch(error){
  if(ticket===historyRequest&&$("taskHistoryDialog").open){
   $("taskHistoryCount").textContent=friendlyError(error);
   more.hidden=false;more.textContent="ลองโหลดอีกครั้ง";
  }
 }finally{
  if(ticket===historyRequest){historyLoading=false;more.disabled=false;}
 }
}

function renderTasks(){
 const filtered=state.tasks.filter(t=>state.taskFilter==="all"||state.taskFilter==="mine"&&isOwner(t)||state.taskFilter==="review"&&t.status==="submitted"&&canReview(t.id));
 return '<div class="flex-between task-list-head"><h2>ภารกิจที่เกี่ยวข้อง</h2>'+
  '<select class="filter" id="taskFilter" aria-label="กรองภารกิจ"><option value="all">งานที่มองเห็นทั้งหมด</option><option value="mine" '+(state.taskFilter==="mine"?"selected":"")+'>งานของฉัน</option><option value="review" '+(state.taskFilter==="review"?"selected":"")+'>งานรอให้ฉันตรวจรับ</option></select></div>'+
  (filtered.length?'<div class="cards task-cards">'+filtered.map(t=>taskCard(t,true)).join("")+'</div>':empty("ไม่พบงานในหมวดนี้"));
}
function render(){
 const pageTitle=state.page==="overview"?"วันนี้":state.page==="meetings"?(state.activeMeeting?"รายละเอียดการประชุม":"การประชุม"):"ภารกิจ";
 const title=$("workspaceTitle");
 if(title&&title.textContent!==pageTitle)title.textContent=pageTitle;
 document.querySelectorAll("[data-page]").forEach(n=>{n.classList.toggle("current",n.dataset.page===state.page);if(n.dataset.page===state.page)n.setAttribute("aria-current","page");else n.removeAttribute("aria-current");});
 $("portalBody").setAttribute("aria-busy",String(state.loading));
 $("portalBody").innerHTML=state.loading?loadingMarkup():state.loadError?loadErrorMarkup():
  state.page==="overview"?renderOverview():state.page==="meetings"?renderMeetings():renderTasks();
 document.title=pageTitle+" · Meeting Hub";
 updateAppChrome();
}
/* APP-01: small touches that make the installed web app (Dock / Home Screen) behave like an app. */
const AUTO_REFRESH_MIN_MS=2*60*1000; // refresh at most every 2 minutes when the window comes back; never polls in the background
let autoRefreshRunning=false,syncLabelError=false;
function setSyncLabel(text,error=false){
 const label=$("syncLabel");
 if(!label)return;
 syncLabelError=error;
 label.textContent=text;
 label.classList?.toggle("error",error);
}
function syncTimeText(){
 if(!state.loadedAt)return "";
 return "อัปเดตล่าสุด "+new Intl.DateTimeFormat("th-TH",{hour:"2-digit",minute:"2-digit"}).format(new Date(state.loadedAt))+" น.";
}
function updateAppBadge(count){
 try{
  if(typeof navigator==="undefined"||!("setAppBadge" in navigator))return;
  if(count>0)navigator.setAppBadge(count).catch(()=>{});
  else navigator.clearAppBadge?.().catch(()=>{});
 }catch{}
}
function updateAppChrome(){
 if(!state.member){updateAppBadge(0);return;}
 if(!state.loading&&!state.loadError)updateAppBadge(todayData().badge);
 if(!autoRefreshRunning&&state.loadedAt&&!syncLabelError)setSyncLabel(syncTimeText());
}
function anyDialogOpen(){return !!document.querySelector("dialog[open]");}
function isTyping(target=document.activeElement){
 return !!target?.matches?.("input,select,textarea,[contenteditable='true']");
}
async function refreshNow(){
 if(!state.member||state.loading||autoRefreshRunning)return;
 autoRefreshRunning=true;syncLabelError=false;
 try{await reload({silent:true});}finally{autoRefreshRunning=false;updateAppChrome();}
}
function refreshOnReturn(){
 if(!state.member||document.visibilityState==="hidden")return;
 const dayChanged=!!state.loadedDay&&state.loadedDay!==todayISO();
 if(!dayChanged&&Date.now()-(state.loadedAt||0)<AUTO_REFRESH_MIN_MS)return;
 // Don't redraw under an open form/dialog or while someone is typing; the next return will refresh.
 if(anyDialogOpen()||formSubmitting||isTyping())return;
 refreshNow();
}
function handleShortcut(event){
 if(event.defaultPrevented||event.altKey||event.shiftKey||$("workspace").hidden)return;
 const mod=event.metaKey||event.ctrlKey;
 if(mod&&["1","2","3"].includes(event.key)){
  if(anyDialogOpen())return;
  event.preventDefault();
  setPage(PAGES[Number(event.key)-1]);
  document.querySelector('.tab[data-page="'+state.page+'"]')?.focus({preventScroll:true});
  return;
 }
 if(!mod&&event.key==="Escape"&&state.page==="meetings"&&state.activeMeeting&&!anyDialogOpen()&&!$("accountMenu").open&&!isTyping()){
  event.preventDefault();
  backToMeetings();
 }
}
async function runMutation(method,args,success="บันทึกเรียบร้อย"){
 try{
  statusMessage("");
  await rpc(method,args);
 }catch(error){
  const message=friendlyError(error);
  if(modal.open)showFormError(message);
  statusMessage(message,true);
  return false;
 }
 await closeModal({force:true});
 const updated=await reload();
 statusMessage(updated?success:"บันทึกข้อมูลแล้ว แต่ยังแสดงรายการล่าสุดไม่ได้ กรุณากดลองโหลดข้อมูลอีกครั้ง",!updated);
 return true;
}
async function submitForm(ev){
 ev.preventDefault();
 if(formSubmitting||!actionForm.reportValidity())return;
 formSubmitting=true;
 clearFieldErrors();
 const fd=new FormData(actionForm);const g=(key,max=200)=>readStr(fd,key,max);
 const mid=editCtx.meetingId,tid=editCtx.taskId;
 const t=state.tasks.find(t=>t.id===tid);
 const mode=editMode;
 $("submitModal").disabled=true;
 $("submitModal").textContent="กำลังบันทึก…";
 $("submitModal").setAttribute("aria-busy","true");
 let method=null,args=null,msg="บันทึกเรียบร้อย";
 try{
 switch(mode){
  case "meeting":method="r2_create_meeting";args={p_title:g("title",180),p_kind:g("kind",20),p_scheduled_on:g("scheduled_on",10)||null,p_location:g("location",180)};msg="สร้างการประชุมแล้ว";break;
  case "externalMeeting":
    if(!isStaff()){showFormError("บัญชีนี้ไม่มีสิทธิ์บันทึกการประชุมภายนอก");return;}
    method="r2_ext_create_meeting";
    args={p_title:g("title",180),p_kind:g("kind",20),
      p_host_organization:g("hostOrganization",200),p_host_type:g("hostType",30),
      p_scheduled_on:g("scheduled_on",10)||null,p_location:g("location",180)};
    if(!args.p_host_organization){showFormError("กรุณาระบุชื่อหน่วยงานผู้จัด","hostOrganization");return;}
    msg="สร้างร่างการประชุมภายนอกแล้ว";break;
  case "extParticipant":
    if(externalRosterLoading||$("f_externalUserId")?.disabled||!g("externalUserId",36)){
      showFormError("ยังไม่สามารถเลือกรายชื่อบัญชีที่เปิดใช้งานได้","externalUserId");return;
    }
    method="r2_ext_add_participant";
    args={p_meeting_id:mid,p_user_id:g("externalUserId",36),p_participation_role:g("participationRole",30)};
    msg="เพิ่มผู้เข้าร่วมในรายการประชุมเดียวกันแล้ว (ยังไม่ยืนยันการเข้าร่วมจริง)";break;
  case "extReport":{
    const current=ownExternalReport(meeting(mid));
    method="r2_ext_save_report";
    args={p_meeting_id:mid,p_summary:g("summary",20000),p_directives:g("directives",10000),
      p_school_impact:g("schoolImpact",10000),p_proposed_actions:g("proposedActions",10000),
      p_expected_version:current?.version||0};
    msg="บันทึกฉบับร่างรายงานผลการเข้าร่วมแล้ว";break;
  }
  case "extWithdraw":{
    const current=ownExternalReport(meeting(mid));
    if(!current){showFormError("ไม่พบรายงานของคุณ");return;}
    method="r2_ext_withdraw_report";
    args={p_meeting_id:mid,p_reason:g("reason",2000),p_expected_version:current.version};
    msg="ดึงรายงานกลับเป็นฉบับร่างและบันทึกเหตุผลแล้ว";break;
  }
  case "extReview":{
    const current=state.externalReports.find(r=>r.meeting_id===mid&&r.author_id===editCtx.authorId);
    if(!current){showFormError("ไม่พบรายงานที่ต้องตรวจ");return;}
    method="r2_ext_review_report";
    args={p_meeting_id:mid,p_author_id:current.author_id,p_approve:!!editCtx.approve,
      p_note:g("note",2000),p_expected_version:current.version};
    msg=editCtx.approve?"ตรวจทานรายงานผลการเข้าร่วมแล้ว":"ส่งรายงานกลับให้แก้ไขแล้ว";break;
  }
  case "extDocument":{
    const fileId=parseDriveFileId(g("driveUrl",900));
    if(!fileId){showFormError("โปรดใช้ลิงก์ไฟล์จาก Google Drive ที่ถูกต้อง","driveUrl");return;}
    method="r2_ext_attach_document";
    args={p_meeting_id:mid,p_drive_file_id:fileId,p_title:g("title",200)};
    msg="แนบลิงก์หลักฐานแล้ว โปรดตรวจสิทธิ์เปิดไฟล์ใน Google Drive ด้วย";break;
  }

  case "agenda":method="r2_add_agenda";args={p_meeting_id:mid,p_section:Number(g("section")),p_title:g("title",200),p_notes:g("notes",8000)};break;
  case "decision":method="r2_record_decision";args={p_agenda_id:editCtx.agendaId,p_body:g("body",8000)};msg="บันทึกข้อสรุปไว้เพื่อรอรับรอง";break;
  case "minutes":method="r2_save_minutes";args={p_meeting_id:mid,p_body:g("body",8000),p_expected_version:Number(g("version"))};msg="บันทึกรายงานฉบับร่างแล้ว";break;
  case "minutesReview":method="r2_review_minutes";args={p_meeting_id:mid,p_approve:editCtx.approve,p_note:g("note",2000)};break;
  case "newTask":
    if(assigneeLookupLoading||$("f_ownerId")?.disabled){
      showFormError("โปรดรอรายชื่อบัญชีที่เปิดใช้งานก่อนมอบหมายงาน","ownerId");return;
    }
    method="r2_create_task";args={p_meeting_id:g("meetingId",36),p_title:g("title",200),p_owner_id:g("ownerId",36)||null,p_due_on:g("dueOn",10)||null,p_description:g("description",8000),p_agenda_id:g("agendaId",36)||null};
    if(args.p_agenda_id&&agenda(args.p_agenda_id)?.meeting_id!==args.p_meeting_id){
      showFormError("วาระต้องอยู่ในการประชุมที่เลือก","agendaId");return;
    }break;
  case "taskState":method="r2_change_task";args={p_task_id:tid,p_new_status:g("status"),p_note:g("note",4000),p_expected_version:t.version};break;
  case "taskReview":method="r2_review_task";args={p_task_id:tid,p_approve:editCtx.approve,p_note:g("note",4000),p_expected_version:t.version};break;
  case "taskWithdraw":
    method="r2_withdraw_task_submission";
    args={p_task_id:tid,p_reason:g("reason",2000),p_expected_version:t.version};
    msg="ดึงงานกลับมาแก้ไขและบันทึกเหตุผลแล้ว";
    break;
  case "taskOwner":
    if(assigneeLookupLoading||$("f_ownerId")?.disabled){
      showFormError("กำลังตรวจรายชื่อหรือโหลดรายชื่อไม่สำเร็จ โปรดลองใหม่","ownerId");return;
    }
    if((t.owner_id||"")===g("ownerId",36)){
      showFormError("โปรดเลือกผู้รับผิดชอบใหม่ที่ต่างจากเดิม","ownerId");return;
    }
    method="r2_set_task_owner";
    args={p_task_id:tid,p_owner_id:g("ownerId",36)||null,p_expected_version:t.version,p_reason:g("reason",2000)};
    msg="เปลี่ยนผู้รับผิดชอบและบันทึกเหตุผลแล้ว";
    break;
  case "taskNote":method="r2_add_task_note";args={p_task_id:tid,p_note:g("note",4000)};break;
  case "coverPhoto":{
    const raw=g("driveUrl",900),fileId=raw?parseDriveCoverFileId(raw):null;
    if(raw&&!fileId){showFormError("โปรดใช้ลิงก์ไฟล์ภาพ Google Drive รูปแบบ drive.google.com/file/d/...","driveUrl");return;}
    if(fileId&&!$("f_coverConfirmed")?.checked){
      showFormError("กรุณาเปิดต้นฉบับใน Google Drive และยืนยันว่าไฟล์นี้เป็นรูปภาพ ไม่ใช่ PDF หรือเอกสาร","driveUrl");
      return;
    }
    method="r2_set_meeting_cover";args={p_meeting_id:mid,p_drive_file_id:fileId};
    msg=fileId?"บันทึกภาพปกการประชุมแล้ว":"นำภาพปกออกแล้ว";
    break;
  }
  case "linkTask":method="r2_link_task";args={p_task_id:tid,p_meeting_id:g("meetingId",36),p_agenda_id:null};msg="เชื่อมงานเดิมกับการประชุมใหม่แล้ว";break;
  case "access":method="r2_add_access";args={p_meeting_id:mid,p_user_id:g("userId",36),p_role:g("role",20)};break;
  case "driveDoc":{
    const fileId=parseDriveFileId(g("driveUrl",900));
    if(!fileId){showFormError("โปรดใส่ลิงก์ไฟล์ Google Drive ที่ถูกต้อง ไม่ใช่ลิงก์โฟลเดอร์","driveUrl");return;}
    method="r2_attach_drive_document";
    args={p_meeting_id:mid,p_drive_file_id:fileId,p_title:g("title",200),p_document_type:g("documentType",40)};
    msg="ผูกเอกสารเข้ากับการประชุมแล้ว";
    break;
  }
  case "profile":method="r2_save_profile";args={p_display_name:g("displayName",160)};break;
  default:return;
 }
 if(!method)return;
 if(mode==="externalMeeting"){
   const created=await rpc(method,args);
   await closeModal({force:true});
   state.page="meetings";state.activeMeeting=created;
   const refreshed=await reload();
   statusMessage(refreshed?msg:"บันทึกแล้วแต่ยังเปิดรายการไม่ได้ โปรดลองโหลดข้อมูลใหม่",!refreshed);
 }else{
   await runMutation(method,args,msg);
 }
 }catch(error){
  showFormError(friendlyError(error));
 }finally{
  formSubmitting=false;
  $("submitModal").disabled=false;
  $("submitModal").textContent="บันทึก";
  $("submitModal").removeAttribute("aria-busy");
 }
}
async function uploadEvidence(file,taskId,input){
 const types={"application/pdf":"pdf","image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
 if(!file||!types[file.type]||file.size>10485760){statusMessage("ใช้ไฟล์ PDF, JPG, PNG หรือ WebP ขนาดไม่เกิน 10 MB",true);input.value="";return;}
 const path=taskId+"/"+uuid()+"."+types[file.type];
 input.disabled=true;
 try{
  const {error:uploadError}=await state.client.storage.from("meeting-evidence").upload(path,file,{contentType:file.type,upsert:false});
  if(uploadError)throw uploadError;
  await rpc("r2_register_evidence",{p_task_id:taskId,p_object_path:path,p_original_name:file.name.slice(0,200)});
  const refreshed=await reload();
  statusMessage(refreshed?"แนบหลักฐานในพื้นที่ส่วนตัวแล้ว":"แนบหลักฐานสำเร็จแล้ว แต่ยังโหลดรายการล่าสุดไม่ได้ กรุณาลองโหลดข้อมูลอีกครั้ง",!refreshed);
 }catch(e){statusMessage("แนบหลักฐานไม่สำเร็จ: "+friendlyError(e),true);}
 finally{input.disabled=false;input.value="";}
}
function fileKind(path){
 const ext=String(path||"").split(".").pop()?.toLowerCase();
 return ({pdf:"application/pdf",jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp"})[ext]||null;
}
function authorizedEvidence(path){
 return state.evidence.find(e=>e.object_path===path);
}
function downloadBlob(blob,filename){
 const url=URL.createObjectURL(blob);
 const link=document.createElement("a");
 link.href=url;link.download=filename;document.body.appendChild(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),30000);
}
async function downloadEvidence(path){
 const entry=authorizedEvidence(path);
 if(!entry)return statusMessage("ไม่พบไฟล์ที่บัญชีนี้มีสิทธิ์เปิด",true);
 try{
  const blob=(previewFile?.path===path?previewFile.blob:null)||
    await (async()=>{
      const {data,error}=await state.client.storage.from("meeting-evidence").download(path);
      if(error)throw error;
      return data;
    })();
  downloadBlob(blob,entry.original_name||path.split("/").pop()||"evidence");
 }catch(e){statusMessage("ดาวน์โหลดไม่สำเร็จ: "+(e.message||"ไม่มีสิทธิ์"),true);}
}
function clearEvidencePreview(){
 previewRequestId++;
 if(previewObjectUrl){URL.revokeObjectURL(previewObjectUrl);previewObjectUrl=null;}
 previewFile=null;
 $("previewDownload").disabled=true;
 $("evidencePreviewBody").replaceChildren();
 if(previewReturnFocus?.isConnected)previewReturnFocus.focus({preventScroll:true});
 previewReturnFocus=null;
}
async function previewEvidence(path){
 const entry=authorizedEvidence(path),mime=fileKind(path);
 if(!entry||!mime)return statusMessage("ไฟล์นี้ไม่รองรับการดูตัวอย่างหรือคุณไม่มีสิทธิ์เข้าถึง",true);
 const dialog=$("evidencePreview");
 const viewer=$("evidencePreviewBody");
 if(dialog.open)dialog.close();
 const requestId=++previewRequestId;
 previewReturnFocus=document.activeElement;
 $("evidencePreviewTitle").textContent=entry.original_name||"ไฟล์หลักฐาน";
 $("previewDownload").disabled=true;
 viewer.replaceChildren();
 const loading=document.createElement("p");
 loading.className="preview-message";loading.textContent="กำลังเปิดไฟล์จากพื้นที่ส่วนตัว…";
 viewer.append(loading);
 dialog.showModal();
 $("closeEvidencePreview").focus({preventScroll:true});
 try{
  // Storage's private download policy remains the authorization boundary.
  const {data,error}=await state.client.storage.from("meeting-evidence").download(path);
  if(error)throw error;
  if(requestId!==previewRequestId||!dialog.open)return;
  const typedBlob=new Blob([data],{type:mime});
  previewFile={path,blob:typedBlob};
  previewObjectUrl=URL.createObjectURL(typedBlob);
  viewer.replaceChildren();
  if(mime==="application/pdf"){
   const frame=document.createElement("iframe");
   frame.className="preview-pdf";
   frame.title="ตัวอย่าง PDF: "+(entry.original_name||"ไฟล์หลักฐาน");
   frame.src=previewObjectUrl;
   viewer.append(frame);
   const help=document.createElement("p");
   help.className="preview-help";
   help.textContent="หากอุปกรณ์ไม่แสดง PDF ในหน้าต่างนี้ ให้เลือกดาวน์โหลดเพื่อเปิดอ่าน";
   viewer.append(help);
  }else{
   const img=document.createElement("img");
   img.className="preview-image";
   img.alt="ภาพหลักฐาน: "+(entry.original_name||"ไฟล์แนบ");
   img.src=previewObjectUrl;
   viewer.append(img);
  }
  $("previewDownload").disabled=false;
 }catch(e){
  if(requestId!==previewRequestId||!dialog.open)return;
  viewer.textContent="ไม่สามารถเปิดตัวอย่างได้ โปรดตรวจสิทธิ์หรือทดลองอีกครั้ง";
  statusMessage("เปิดตัวอย่างไม่สำเร็จ: "+(e.message||"ไม่สามารถอ่านไฟล์"),true);
 }
}
function printMinutes(mid){
 const m=meeting(mid),min=minute(mid);
 if(!m||min?.status!=="approved")return statusMessage("ยังไม่มีรายงานที่ผ่านการตรวจทาน",true);
 const text='<html lang="th"><head><meta charset="utf-8"><title>รายงานการประชุม</title><style>body{font-family:Tahoma,sans-serif;padding:36px;line-height:1.8}pre{white-space:pre-wrap;font-family:inherit}</style></head><body><h1>'+esc(m.title)+'</h1><p>'+esc(formatDate(m.scheduled_on))+' • '+esc(m.location||"")+'</p><p>ฉบับตรวจทานโดยผู้บริหาร — โปรดตรวจขั้นตอนรับรองตามประเภทการประชุม</p><pre>'+esc(min.body)+'</pre></body></html>';
 const w=window.open("","_blank");
 if(!w)return statusMessage("เบราว์เซอร์ป้องกันหน้าต่างสำหรับพิมพ์ กรุณาอนุญาต popup",true);
 w.document.write(text);w.document.close();w.focus();w.print();
}
async function actionClick(ev){
 const tab=ev.target.closest("[data-page]");if(tab){setPage(tab.dataset.page);return;}
 const b=ev.target.closest("[data-action]");if(!b)return;
 const act=b.dataset.action,mid=b.dataset.meetingId,tid=b.dataset.taskId,aid=b.dataset.agendaId;
 switch(act){
  case "retryLoad":await reload();break;
  case "goMeetings":setPage("meetings");break;
  case "goTasks":setPage("tasks");break;
  case "openMeeting":closeAccountMenu();state.meetingListScroll=window.scrollY;state.page="meetings";state.activeMeeting=mid;render();window.scrollTo(0,0);break;
  case "backMeetings":backToMeetings();break;
  case "expandAgendas":
  case "collapseAgendas":{
    if(state.activeMeeting!==mid)return;
    const expanded=act==="expandAgendas";
    document.querySelectorAll("details[data-agenda-group]").forEach(detail=>{
      if(detail.dataset.meetingId!==mid)return;
      state.agendaOpen[agendaKey(mid,detail.dataset.agendaGroup)]=expanded;
      detail.open=expanded;
    });
    break;
  }
  case "newMeeting":openModal("meeting");break;
  case "newExternalMeeting":openModal("externalMeeting");break;
  case "extParticipant":openModal("extParticipant",{meetingId:mid});break;
  case "extReport":openModal("extReport",{meetingId:mid});break;
  case "extWithdraw":openModal("extWithdraw",{meetingId:mid});break;
  case "extDocument":openModal("extDocument",{meetingId:mid});break;
  case "extApprove":
  case "extReject":
    openModal("extReview",{meetingId:mid,authorId:b.dataset.authorId,approve:act==="extApprove"});break;
  case "extSubmit":{
    const m=meeting(mid),r=m&&ownExternalReport(m);
    if(!r||r.status!=="draft"||!String(r.summary||"").trim())return statusMessage("กรุณาบันทึกสาระสำคัญก่อนส่งตรวจ",true);
    if(await confirmAction("ส่งรายงานผลการเข้าร่วมให้ผู้มีสิทธิ์ตรวจทาน?"))
      await runMutation("r2_ext_submit_report",{p_meeting_id:mid,p_expected_version:r.version},"ส่งรายงานให้ตรวจทานแล้ว");
    break;
  }
  case "extMarkAttendance":{
    const m=meeting(mid),own=m&&externalParticipation(m);
    const target=b.dataset.attendanceStatus;
    if(!own||own.user_id!==state.user?.id||!["attended","absent"].includes(target))return;
    if(await confirmAction(target==="attended"?"ยืนยันว่าคุณเข้าร่วมประชุมนี้จริง?":"ยืนยันว่าคุณไม่ได้เข้าร่วมประชุมนี้?"))
      await runMutation("r2_ext_set_attendance",
        {p_meeting_id:mid,p_attendance_status:target,p_expected_status:own.attendance_status},
        "บันทึกสถานะการเข้าร่วมของคุณแล้ว");
    break;
  }

  case "newAgenda":openModal("agenda",{meetingId:mid});break;
  case "decision":openModal("decision",{agendaId:aid});break;
  case "doc02Preview":{
    const current=meeting(mid);
    if(!current||["externally_hosted","co_hosted"].includes(current.meeting_mode))
      return statusMessage("ยังไม่รองรับการจัดทำเอกสารแบบที่ 11 สำหรับการประชุมประเภทนี้",true);
    if(!window.BWDDoc02?.open)return statusMessage("เครื่องมือพรีวิวเอกสารยังโหลดไม่สำเร็จ โปรดรีเฟรชหน้าเว็บ",true);
    await window.BWDDoc02.open({
      meeting:current,agendas:state.agendas.filter(a=>a.meeting_id===mid),
      documents:state.documents.filter(d=>d.meeting_id===mid),
      oldMinutes:minute(mid),client:state.client,user:state.user,
      editable:isEditor(mid)&&!["ratified","archived"].includes(current.status),
      isAdmin:isAdmin(),type:b.dataset.docType==="minutes"?"minutes":"agenda"
    });
    break;
  }
  case "minutes":openModal("minutes",{meetingId:mid});break;
  case "newTask":openModal("newTask",{meetingId:mid,agendaId:aid});break;
  case "coverPhoto":openModal("coverPhoto",{meetingId:mid});break;
  case "viewTaskHistory":await openTaskHistory(tid);break;
  case "taskState":openModal("taskState",{taskId:tid});break;
  case "taskApprove":openModal("taskReview",{taskId:tid,approve:true});break;
  case "taskReject":openModal("taskReview",{taskId:tid,approve:false});break;
  case "taskOwner":openModal("taskOwner",{taskId:tid});break;
  case "taskWithdraw":openModal("taskWithdraw",{taskId:tid});break;
  case "linkTask":openModal("linkTask",{taskId:tid});break;
  case "taskNote":openModal("taskNote",{taskId:tid});break;
  case "addAccess":openModal("access",{meetingId:mid});break;
  case "approveMinutes":openModal("minutesReview",{meetingId:mid,approve:true});break;
  case "rejectMinutes":openModal("minutesReview",{meetingId:mid,approve:false});break;
  case "profile":openModal("profile");break;
  case "attachDriveDoc":openModal("driveDoc",{meetingId:mid});break;
  case "readMeetingPdf":{
    const d=state.documents.find(x=>x.id===b.dataset.documentId && state.meetings.some(m=>m.id===x.meeting_id));
    if(!d)return statusMessage("ไม่พบเอกสารที่คุณมีสิทธิ์เปิดอ่าน",true);
    if(!window.BWDMeetingPdfReader)return statusMessage("ตัวอ่าน PDF ยังโหลดไม่สำเร็จ โปรดลองรีเฟรชเว็บ",true);
    window.BWDMeetingPdfReader.open({
      driveFileId:d.drive_file_id,title:d.title,documentType:d.document_type,
      loadPdf:async(signal)=>{
        const {data,error}=await state.client.auth.getSession();
        const token=data?.session?.access_token;
        if(error||!token)throw Error("Authentication required");
        const endpoint=(cfg.url.endsWith("/")?cfg.url.slice(0,-1):cfg.url)+"/functions/v1/meeting-pdf?document_id="+encodeURIComponent(d.id);
        const resp=await fetch(endpoint,{
          method:"GET",
          headers:{Authorization:"Bearer "+token,apikey:cfg.publishableKey,Accept:"application/pdf"},
          cache:"no-store",signal
        });
        if(!resp.ok)throw Error("PDF reader unavailable");
        const size=Number(resp.headers.get("content-length")||0);
        if(size>40*1024*1024)throw Error("PDF too large");
        const bytes=await resp.arrayBuffer();
        if(bytes.byteLength>40*1024*1024)throw Error("PDF too large");
        return bytes;
      }
    });
    break;
  }
  case "printMinutes":printMinutes(mid);break;
  case "previewEvidence":await previewEvidence(b.dataset.objectPath);break;
  case "downloadEvidence":await downloadEvidence(b.dataset.objectPath);break;
  case "submitMinutes":if(await confirmAction("ส่งรายงานฉบับร่างให้ผู้บริหารตรวจทาน?"))await runMutation("r2_submit_minutes",{p_meeting_id:mid},"ส่งรายงานให้ตรวจทานแล้ว");break;
 }
}
function main(){
 if(!/^https:\/\/[a-zA-Z0-9-]+\.supabase\.co\/?$/.test(cfg.url||"")||!(cfg.publishableKey||"").trim()||!window.supabase?.createClient){
  setVisible("setup",true);
  return;
 }
 state.client=window.supabase.createClient(cfg.url,cfg.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
 $("loginForm").addEventListener("submit",async ev=>{
  ev.preventDefault();$("loginMessage").textContent="กำลังตรวจสอบบัญชี";
  const form=new FormData(ev.currentTarget);
  const {error}=await state.client.auth.signInWithPassword({email:String(form.get("email")||""),password:String(form.get("password")||"")});
  if(error){$("loginMessage").textContent="เข้าสู่ระบบไม่ได้ โปรดตรวจสอบอีเมลหรือรหัสผ่าน";return;}
  ev.currentTarget.reset();$("loginMessage").textContent="";await bootstrap();
 });
 const accountMenu=$("accountMenu");
 document.addEventListener("pointerdown",event=>{
   if(accountMenu.open&&!accountMenu.contains(event.target))closeAccountMenu();
 });
 document.addEventListener("keydown",event=>{
   if(event.key==="Escape"&&accountMenu.open){
     closeAccountMenu();
     accountMenu.querySelector("summary")?.focus({preventScroll:true});
   }
 });
 $("logout").addEventListener("click",async()=>{closeAccountMenu();await state.client.auth.signOut();await bootstrap();});
 state.client.auth.onAuthStateChange((event)=>{
  if(["SIGNED_IN","SIGNED_OUT","TOKEN_REFRESHED"].includes(event)){
    clearTimeout(authChangeTimer);authChangeTimer=setTimeout(()=>bootstrap(),250);
  }
 });
 const evidencePreview=$("evidencePreview");
 evidencePreview.addEventListener("click",ev=>{if(ev.target===evidencePreview)evidencePreview.close();});
 evidencePreview.addEventListener("close",clearEvidencePreview);
 $("closeEvidencePreview").addEventListener("click",()=>evidencePreview.close());
 $("previewCloseFooter").addEventListener("click",()=>evidencePreview.close());
 $("previewDownload").addEventListener("click",()=>{
  if(!previewFile)return;
  const entry=authorizedEvidence(previewFile.path);
  if(entry)downloadBlob(previewFile.blob,entry.original_name||"evidence");
 });
 $("workspace").addEventListener("click",actionClick);
 state.page=pageFromHash(location.hash)||state.page;
 window.addEventListener("hashchange",()=>{const page=pageFromHash(location.hash);if(page&&(page!==state.page||state.activeMeeting))setPage(page);});
 document.addEventListener("keydown",handleShortcut);
 window.addEventListener("focus",refreshOnReturn);
 document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")refreshOnReturn();});
 window.addEventListener("online",refreshOnReturn);
 $("refreshData").addEventListener("click",()=>refreshNow());
 window.BWDDoc02?.init?.();
 const taskHistoryDialog=$("taskHistoryDialog");
 $("taskHistoryClose").addEventListener("click",closeTaskHistory);
 $("taskHistoryMore").addEventListener("click",()=>loadMoreTaskHistory());
 taskHistoryDialog.addEventListener("close",()=>{
   ++historyRequest;historyTaskId=null;historyLoading=false;
   if(historyReturnFocus?.isConnected)historyReturnFocus.focus({preventScroll:true});
   historyReturnFocus=null;
 });
 $("workspace").addEventListener("error",event=>{
   const image=event.target;
   if(image?.matches?.(".meeting-cover img"))image.hidden=true;
 },true);
 $("workspace").addEventListener("toggle",ev=>{
   const detail=ev.target;
   if(detail?.matches?.("details[data-task-details]")){
     state.taskDetailsOpen[detail.dataset.taskDetails]=detail.open;
   }
   if(detail?.matches?.("details[data-agenda-group]")&&detail.dataset.meetingId===state.activeMeeting){
     state.agendaOpen[agendaKey(detail.dataset.meetingId,detail.dataset.agendaGroup)]=detail.open;
   }
 },true);
 $("workspace").addEventListener("change",ev=>{
  if(ev.target.id==="taskFilter"){state.taskFilter=ev.target.value;render();return;}
  if(ev.target.id==="meetingFilter"){state.meetingFilter=ev.target.value;render();return;}
  if(ev.target.dataset.evidenceUpload){const file=ev.target.files?.[0];if(file)uploadEvidence(file,ev.target.dataset.evidenceUpload,ev.target);}
 });
 modal.addEventListener("error",event=>{
   if(event.target?.matches?.(".cover-gallery-photo img"))event.target.hidden=true;
 },true);
 modal.addEventListener("click",event=>{
   if(event.target===modal){closeModal();return;}
   if(editMode!=="coverPhoto")return;
   const select=event.target.closest("[data-cover-select]");
   if(select){chooseGalleryCover(select.dataset.coverSelect);return;}
   if(event.target.closest("#coverGalleryRefresh")){refreshCoverGallery(editCtx.meetingId);return;}
   if(event.target.closest("#coverSaveFolder")){updatePhotoFolder();return;}
 });
 modal.addEventListener("cancel",event=>{event.preventDefault();closeModal();});
 modal.addEventListener("close",()=>{
   ++assigneeLookupRequest;assigneeLookupLoading=false;
   ++externalRosterRequest;externalRosterLoading=false;
   ++coverGalleryRequest;coverGalleryLoading=false;
   modal.style.removeProperty("--ux04-sheet-height");
   modal.style.removeProperty("--ux04-sheet-bottom");
   formSubmitting=false;discardPromptActive=false;
   if(modalReturnFocus?.isConnected)modalReturnFocus.focus({preventScroll:true});
   modalReturnFocus=null;
 });
 const viewport=window.visualViewport;
 if(viewport){
   viewport.addEventListener("resize",fitModalViewport,{passive:true});
   viewport.addEventListener("scroll",fitModalViewport,{passive:true});
 }
 modal.addEventListener("focusin",event=>{
   if(!event.target?.matches?.("input,select,textarea"))return;
   window.setTimeout(()=>{
     if(!modal.open)return;
     fitModalViewport();
     event.target.scrollIntoView({block:"nearest",behavior:"auto"});
   },100);
 });
 $("closeModal").addEventListener("click",()=>closeModal());
 $("cancelModal").addEventListener("click",()=>closeModal());
 actionForm.addEventListener("input",event=>{
   if(event.target?.matches?.("input,select,textarea"))clearFieldErrors();
   if(editMode==="coverPhoto"&&event.target?.id==="f_driveUrl"){
     const confirm=$("f_coverConfirmed");
     if(confirm)confirm.checked=false;
     updateCoverPreview();
   }
 });
 actionForm.addEventListener("change",event=>{
   if(editMode==="taskState"&&event.target?.id==="f_status")updateTaskStatusHelp(event.target.value);
   if(editMode==="newTask"&&event.target?.id==="f_meetingId")
     loadAssignableMembers("newTask",event.target.value);
 });
 actionForm.addEventListener("submit",submitForm);
 bootstrap();
}
main();
})();
