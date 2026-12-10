import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, symlink, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

async function eventually(fn, description, output) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await sleep(100);
  }
  assert.fail(description + "\n" + output());
}

test("watch rebuilds copied assets when edited, added or removed", {timeout: 65000}, async t => {
  const root = resolve(".");
  const fixture = await mkdtemp(join(tmpdir(),"blacklist-watch-"));
  let child;
  let output = "";
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child,"exit");
      child.kill();
      await exited;
    }
    await rm(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  for (const name of ["src","icons","build.mjs","package.json"]) {
    await cp(join(root,name),join(fixture,name),{recursive:true});
  }
  await symlink(join(root,"node_modules"),join(fixture,"node_modules"),"junction");
  child = spawn(process.execPath,[join(fixture,"build.mjs"),"--watch"],{
    cwd:fixture,stdio:["ignore","pipe","pipe"],
  });
  child.stdout.on("data",chunk => { output += chunk; });
  child.stderr.on("data",chunk => { output += chunk; });
  const built = name => join(fixture,"build",name);
  const wait = (fn,description) => eventually(fn,description,()=>output);
  await wait(async()=> (await readFile(built("popup.html"),"utf8")).includes("Blacklist"),"initial build");
  const html = join(fixture,"src/popup/popup.html");
  await writeFile(html,(await readFile(html,"utf8"))+"\n<!-- Watch fixture -->\n");
  await wait(async()=> (await readFile(built("popup.html"),"utf8")).includes("Watch fixture"),"HTML edit");
  const css = join(fixture,"src/popup/popup.css");
  await writeFile(css,(await readFile(css,"utf8"))+"\nbody { outline: 1px solid red; }\n");
  await wait(async()=> (await readFile(built("popup.css"),"utf8")).includes("outline: 1px solid red"),"CSS edit");
  const icon = join(fixture,"icons/watch-fixture.txt");
  await writeFile(icon,"new asset");
  await wait(async()=> (await readFile(built("icons/watch-fixture.txt"),"utf8"))==="new asset","new static file");
  await writeFile(icon,"changed asset");
  await wait(async()=> (await readFile(built("icons/watch-fixture.txt"),"utf8"))==="changed asset","changed static file");
  await rm(icon);
  await wait(async()=> {
    await access(built("icons/icon.48.png"));
    try { await access(built("icons/watch-fixture.txt")); return false; }
    catch (error) { if (error.code === "ENOENT") return true; throw error; }
  },"deleted static file removed from build");
});
