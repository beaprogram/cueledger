import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {setTimeout as wait} from "node:timers/promises";
import {LAB_TOKENS} from "../src/protocol.ts";
import type {Board,Commit,Envelope} from "../src/protocol.ts";

const root="http://127.0.0.1:"+(process.env.CUELEDGER_PORT ?? "8771");
const headers={authorization:"Bearer "+LAB_TOKENS.planner,"content-type":"application/json"};
const read=async () => {
  const response=await fetch(root+"/v1/state",{headers});
  assert.equal(response.status,200);
  return await response.json() as Board;
};
const before=await read();
const cue=before.cues.find(x=>x.status==="queued");
assert(cue,"Use a rehearsal board with a queued cue");
const envelope:Envelope={
  key:crypto.randomUUID(),replica:"container-smoke",
  command:{kind:"note",cue:cue.id,text:"Verified after container restart",base:cue.version},
};
const send=async () => {
  const response=await fetch(root+"/v1/commands",{method:"POST",headers,body:JSON.stringify(envelope)});
  assert.equal(response.status,200);
  return await response.json() as Commit;
};
const first=await send();
assert(first.decision.ok&&!first.duplicate);
execFileSync("docker",["compose","restart","control"],{stdio:"inherit"});
let ready=false;
for(let attempt=0;attempt<30;attempt++){
  if (await fetch(root+"/healthz").then(r=>r.ok).catch(()=>false)) {ready=true;break;}
  await wait(500);
}
assert(ready,"Container did not recover");
assert.deepEqual(await read(),first.snapshot);
const retry=await send();
assert(retry.duplicate);
assert.deepEqual(retry.decision,first.decision);
const history=await fetch(root+"/v1/events?after="+before.revision,{headers});
assert.equal(history.status,200);
assert.equal((await history.json() as unknown[]).length,1);
execFileSync("docker",["compose","exec","-T","control","npm","run","verify-replay"],{stdio:"inherit"});
console.log("HTTP snapshot, decision, and event survived container restart.");
