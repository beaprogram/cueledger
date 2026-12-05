import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {setTimeout as pause} from "node:timers/promises";
import {api} from "../server/http.ts";
import {SqliteLedger} from "../server/store.ts";
import {LAB_TOKENS} from "../src/protocol.ts";
import type {Actor,Command} from "../src/protocol.ts";

async function network(maxWaiters=2,waitMs=1300) {
  const ledger=new SqliteLedger(":memory:");
  const server=api(ledger,{maxWaiters,waitMs});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  assert(address&&typeof address==="object");
  const root="http://127.0.0.1:"+address.port;
  return {ledger,root,stop:async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));ledger.close();}};
}
const header=(role:Actor="director")=>({authorization:"Bearer "+LAB_TOKENS[role]});
function post(root:string,key:string,command:Command,role:Actor="director") {
  return fetch(root+"/v1/commands",{method:"POST",headers:{...header(role),"content-type":"application/json"},
    body:JSON.stringify({replica:"http-station",key,command})});
}

test("real concurrent takes commit once and preserve the duplicate receipt",async()=>{
  const n=await network();
  try {
    const results=await Promise.all([
      post(n.root,"take-doors",{kind:"take",cue:"doors",base:0}),
      post(n.root,"take-walkin",{kind:"take",cue:"walkin",base:0}),
    ]);
    assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
    const id=n.ledger.board().cues.find(c=>c.status==="live")!.id;
    const retry=await post(n.root,"take-"+id,{kind:"take",cue:id,base:0});
    assert.equal((await retry.json()).duplicate,true);
    assert.equal(n.ledger.events(0,10).length,1);
  } finally {await n.stop();}
});

test("protocol errors use explicit status codes and reject oversized data",async()=>{
  const n=await network();
  try {
    assert.equal((await fetch(n.root+"/v1/state")).status,401);
    assert.equal((await fetch(n.root+"/v1/updates?after=10",{headers:header()})).status,409);
    assert.equal((await fetch(n.root+"/v1/updates?after=wrong",{headers:header()})).status,400);
    assert.equal((await post(n.root,"only-planner",{kind:"take",cue:"doors",base:0},"planner")).status,403);
    assert.equal((await fetch(n.root+"/v1/commands",{method:"POST",headers:{...header(),"content-type":"application/json"},
      body:"x".repeat(9000)})).status,413);
  } finally {await n.stop();}
});

test("watchers receive a snapshot, overload returns retry guidance, and abort releases capacity",async()=>{
  const n=await network(1);
  async function metrics(){return (await fetch(n.root+"/v1/metrics",{headers:header()})).json()}
  async function waiters(expected:number){
    for (let i=0;i<40;i++){if ((await metrics()).waiters===expected) return;await pause(15);}
    assert.fail("waiter did not reach expected state");
  }
  try {
    const controller=new AbortController();
    const first=fetch(n.root+"/v1/updates?after=0",{headers:header(),signal:controller.signal}).catch(error=>error);
    await waiters(1);
    const overloaded=await fetch(n.root+"/v1/updates?after=0",{headers:header()});
    assert.equal(overloaded.status,503);
    assert.equal(overloaded.headers.get("Retry-After"),"1");
    controller.abort();
    assert(await first instanceof Error);
    await waiters(0);
    const update=fetch(n.root+"/v1/updates?after=0",{headers:header()});
    await waiters(1);
    await post(n.root,"note-key",{kind:"note",cue:"doors",text:"New update.",base:0});
    assert.equal((await (await update).json()).revision,1);
    assert.equal((await fetch(n.root+"/v1/updates?after=1",{headers:header()})).status,204);
    assert.equal((await metrics()).waiters,0);
  } finally {await n.stop();}
});
