import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const js=readFileSync("portal.js","utf8");
const css=readFileSync("portal.css","utf8");
const html=readFileSync("workspace.html","utf8");
const manifest=JSON.parse(readFileSync("manifest.webmanifest","utf8"));
const testable=js.replace(/\nmain\(\);\n\}\)\(\);\s*$/,'\nglobalThis.__today={state,renderOverview,taskCard,taskDue,dueText,todayData,daysFromToday,pageFromHash};\n})();');
assert.notEqual(testable,js,"Cannot isolate the today view");
const ctx={document:{getElementById:()=>({})},window:{BWD_SUPABASE_CONFIG:{}}};
vm.runInNewContext(testable,ctx,{timeout:2500,filename:"portal.js"});
const {state,renderOverview,taskCard,taskDue,dueText,todayData,daysFromToday,pageFromHash}=ctx.__today;

function seed(role="member"){
 state.nowOverride="2026-12-14T09:00:00";
 state.user={id:"me"};state.member={role};
 state.profiles=[{id:"me",display_name:"นายนพรุจ"},{id:"other",display_name:"ครูอีกคน"}];
 state.meetings=[
  {id:"m-today",title:"ประชุมครูประจำเดือน",kind:"teacher",status:"scheduled",scheduled_on:"2026-12-14",location:"ห้องประชุม 1"},
  {id:"m-tomorrow",title:"ประชุมฝ่ายบริหาร",kind:"management",status:"scheduled",scheduled_on:"2026-12-15"},
  {id:"m-later",title:"ประชุมกรรมการสถานศึกษา",kind:"board",status:"scheduled",scheduled_on:"2026-12-30"},
  {id:"m-past",title:"ประชุมเก่า",kind:"teacher",status:"held",scheduled_on:"2026-11-10"},
  {id:"m-archived",title:"ประชุมที่จัดเก็บแล้ว",kind:"teacher",status:"archived",scheduled_on:"2026-12-14"}
 ];
 state.tasks=[
  {id:"t-late",title:"หนังสือขอบคุณผู้สนับสนุน",owner_id:"me",status:"doing",due_on:"2026-11-23"},
  {id:"t-today",title:"ส่งรายงานโครงการ",owner_id:"me",status:"todo",due_on:"2026-12-14"},
  {id:"t-soon",title:"เตรียมเอกสารประชุม",owner_id:"me",status:"blocked",due_on:"2026-12-18"},
  {id:"t-far",title:"สรุปผลภาคเรียน",owner_id:"me",status:"todo",due_on:"2027-01-20"},
  {id:"t-nodate",title:"งานไม่มีกำหนด",owner_id:"me",status:"todo",due_on:null},
  {id:"t-sent",title:"งานที่ส่งตรวจแล้ว",owner_id:"me",status:"submitted",due_on:"2026-11-01"},
  {id:"t-done",title:"งานที่ตรวจรับแล้ว",owner_id:"me",status:"approved",due_on:"2026-11-01"},
  {id:"t-other-late",title:"งานของครูอีกคน",owner_id:"other",status:"doing",due_on:"2026-12-01"}
 ];
 state.access=[];state.agendas=[];state.decisions=[];state.minutes=[];state.documents=[];
 state.links=[{task_id:"t-other-late",meeting_id:"m-today"}];
 state.updates=[];state.evidence=[];state.taskDetailsOpen={};state.participations=[];state.externalReports=[];
}

test("TODAY-01 counts whole calendar days in the local day",()=>{
 seed();
 assert.equal(daysFromToday("2026-12-14"),0);
 assert.equal(daysFromToday("2026-11-23"),-21);
 assert.equal(daysFromToday("2027-01-01"),18);
 assert.equal(daysFromToday(null),null);
});

test("TODAY-01 marks only open tasks as overdue, with days late",()=>{
 seed();
 const byId=id=>state.tasks.find(t=>t.id===id);
 assert.deepEqual({...taskDue(byId("t-late"))},{days:-21,kind:"overdue"});
 assert.equal(dueText(byId("t-late")),"เลยกำหนด 21 วัน");
 assert.equal(dueText(byId("t-today")),"ครบกำหนดวันนี้");
 assert.equal(dueText(byId("t-soon")),"อีก 4 วันครบกำหนด");
 assert.equal(dueText(byId("t-far")),"");
 assert.equal(taskDue(byId("t-sent")),null,"submitted work waits on the reviewer, not the owner");
 assert.equal(taskDue(byId("t-done")),null);
 assert.equal(taskDue(byId("t-nodate")),null);
 assert.match(taskCard(byId("t-late"),false),/due-badge due-overdue">เลยกำหนด 21 วัน/);
 assert.match(taskCard(byId("t-late"),true),/เลยกำหนด 21 วัน/);
});

test("TODAY-01 shows today's and this week's meetings, never archived ones",()=>{
 seed();
 const d=todayData();
 assert.deepEqual(d.meetingsToday.map(m=>m.id),["m-today"]);
 assert.deepEqual(d.meetingsWeek.map(m=>m.id),["m-tomorrow"]);
 const htmlOut=renderOverview();
 assert.match(htmlOut,/ประชุมวันนี้/);
 assert.match(htmlOut,/ประชุมครูประจำเดือน/);
 assert.match(htmlOut,/ประชุม 7 วันข้างหน้า/);
 assert.match(htmlOut,/พรุ่งนี้/);
 assert.doesNotMatch(htmlOut,/ประชุมที่จัดเก็บแล้ว|ประชุมเก่า|ประชุมกรรมการสถานศึกษา/);
 assert.doesNotMatch(htmlOut,/การประชุมล่าสุด/);
});

test("TODAY-01 lists overdue first, then due within 7 days, and counts the rest",()=>{
 seed();
 const d=todayData();
 assert.deepEqual(d.overdue.map(t=>t.id),["t-late"]);
 assert.deepEqual(d.dueSoon.map(t=>t.id),["t-today","t-soon"]);
 assert.deepEqual(d.otherOpen.map(t=>t.id).sort(),["t-far","t-nodate"]);
 const out=renderOverview();
 assert.ok(out.indexOf('id="today-overdue"')<out.indexOf('id="today-due"'));
 assert.match(out,/งานอื่นที่ยังไม่ปิดอีก 2 งาน/);
 assert.match(out,/วันนี้มีงานเลยกำหนด 1 งาน งานครบกำหนดวันนี้ 1 งาน ประชุมวันนี้ 1 รายการ/);
 assert.equal(d.badge,2,"Dock badge = overdue + due today + waiting for my review");
});

test("TODAY-01 respects permissions: other people's late work shows only to their reviewer",()=>{
 seed("member");
 assert.deepEqual(todayData().followUp.map(t=>t.id),[]);
 assert.doesNotMatch(renderOverview(),/งานของครูอีกคน/);
 seed("admin");
 assert.deepEqual(todayData().followUp.map(t=>t.id),["t-other-late"]);
 assert.match(renderOverview(),/งานในการประชุมที่ฉันดูแลซึ่งเลยกำหนด/);
});

test("TODAY-01 empty day reads calmly",()=>{
 seed();
 state.tasks=[];state.meetings=[];
 const out=renderOverview();
 assert.match(out,/วันนี้ไม่มีประชุม/);
 assert.match(out,/ยังไม่มีงานที่มอบหมายให้บัญชีนี้/);
 assert.match(out,/วันนี้ไม่มีงานเลยกำหนดหรือประชุมที่ต้องเข้า/);
 assert.equal(todayData().badge,0);
});

test("APP-01 tab is labelled วันนี้ and has ⌘1–⌘3 shortcuts",()=>{
 assert.match(html,/data-page="overview"[^>]*aria-label="วันนี้"/);
 assert.match(html,/<span class="tab-label">วันนี้<\/span>/);
 for(const n of [1,2,3])assert.match(html,new RegExp('aria-keyshortcuts="Meta\\+'+n+' Control\\+'+n+'"'));
 assert.match(js,/document\.addEventListener\("keydown",handleShortcut\)/);
 assert.match(js,/state\.page==="overview"\?"วันนี้"/);
});

test("APP-01 refreshes when the window comes back, throttled and never polling",()=>{
 assert.match(js,/window\.addEventListener\("focus",refreshOnReturn\)/);
 assert.match(js,/visibilitychange/);
 assert.match(js,/AUTO_REFRESH_MIN_MS=2\*60\*1000/);
 assert.doesNotMatch(js,/setInterval\(/,"no background polling (Supabase Free guardrails)");
 assert.match(js,/if\(anyDialogOpen\(\)\|\|formSubmitting\|\|isTyping\(\)\)return;/);
 assert.match(html,/id="refreshData"/);
 assert.match(html,/id="syncLabel"/);
});

test("APP-01 Dock badge is feature-detected and cleared on sign-out",()=>{
 assert.match(js,/"setAppBadge" in navigator/);
 assert.match(js,/updateAppBadge\(0\);setSyncLabel\(""\);/);
});

test("APP-01 deep links and manifest shortcuts land on the right tab",()=>{
 seed();
 assert.equal(pageFromHash("#today"),"overview");
 assert.equal(pageFromHash("#tasks"),"tasks");
 assert.equal(pageFromHash("#meetings"),"meetings");
 assert.equal(pageFromHash("#evil"),null);
 const urls=manifest.shortcuts.map(s=>s.url);
 assert.deepEqual(urls,["./workspace.html#today","./workspace.html#meetings","./workspace.html#tasks"]);
});

test("APP-01 installed window keeps header and tabs in view on desktop",()=>{
 assert.match(css,/@media \(display-mode: standalone\) and \(min-width:901px\)\{[\s\S]*?\.tabs\{position:sticky/);
 assert.match(css,/\.due-badge\.due-overdue/);
});
