import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {dirname,join} from "node:path";

const root=join(dirname(fileURLToPath(import.meta.url)),"..");
const read=name=>readFileSync(join(root,name),"utf8");

test("PWA manifest opens the authenticated workspace as a standalone app",()=>{
  const manifest=JSON.parse(read("manifest.webmanifest"));
  assert.equal(manifest.start_url,"./workspace.html");
  assert.equal(manifest.scope,"./");
  assert.equal(manifest.display,"standalone");
  assert.equal(manifest.lang,"th");
  const sizes=manifest.icons.map(icon=>icon.sizes);
  assert.ok(sizes.includes("192x192")&&sizes.includes("512x512"));
  assert.ok(manifest.icons.some(icon=>icon.purpose==="maskable"));
  for(const icon of manifest.icons)assert.ok(existsSync(join(root,icon.src)),"missing "+icon.src);
});

test("workspace links the manifest, Apple icon and service worker registration",()=>{
  const html=read("workspace.html");
  assert.match(html,/<link rel="manifest" href="\.\/manifest\.webmanifest">/);
  assert.match(html,/<link rel="apple-touch-icon" href="\.\/icons\/apple-touch-icon\.png">/);
  assert.match(html,/<script src="\.\/pwa\.js" defer><\/script>/);
  assert.ok(existsSync(join(root,"icons/apple-touch-icon.png")));
  assert.match(read("pwa.js"),/serviceWorker\.register\("\.\/sw\.js"/);
});

test("service worker caches only public shell files, never meeting data",()=>{
  const sw=read("sw.js");
  const shell=sw.match(/const SHELL = \[([\s\S]*?)\];/)[1];
  for(const forbidden of ["workspace.html","portal.js","config.public.js","supabase","drive","pdf"])
    assert.doesNotMatch(shell,new RegExp(forbidden,"i"),"shell must not cache "+forbidden);
  assert.match(sw,/url\.origin !== self\.location\.origin\) return;/);
  assert.match(sw,/request\.method !== "GET"\) return;/);
  assert.match(sw,/headers\.has\("authorization"\)\) return;/);
  assert.doesNotMatch(sw,/cache\.put|\.put\(/,"no runtime caching of responses");
  assert.doesNotMatch(sw,/service_role|sb_publishable/);
  assert.ok(existsSync(join(root,"offline.html")));
});
