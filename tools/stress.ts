import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {platform,arch} from "node:os";
import {setTimeout as pause} from "node:timers/promises";
import {parseArgs} from "node:util";
import {api} from "../server/http.ts";
import {SqliteLedger} from "../server/store.ts";
import {LAB_TOKENS} from "../src/protocol.ts";
import type {Board,Commit,Envelope} from "../src/protocol.ts";

const args=parseArgs({options:{rounds:{type:"string"},output:{type:"string"}}}).values;
const rounds=Number(args.rounds ?? 160);
assert(Number.isInteger(rounds)&&rounds>=4&&rounds<=400);
mkdirSync(".local",{recursive:true});
const folder=mkdtempSync(".local/stress-");
const store=new SqliteLedger(join(folder,"board.db"));
const server=api(store,{maxWaiters:8,waitMs:2500});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const address=server.address();
assert(address&&typeof address==="object");
const root="http://127.0.0.1:"+address.port;
const headers={authorization:"Bearer "+LAB_TOKENS.planner, "content-type":"application/json"};
const cursor=async ()=>(await (await fetch(root+"/v1/state",{headers})).json()) as Board;
const metric=async ()=>(await (await fetch(root+"/v1/metrics",{headers})).json()) as {waiters:number};
const samples:number[]=[];
const syncTimes:number[]=[];
let accepted=0,stale=0,retries=0;
let durationMs=0;

try {
  const started=performance.now();
  for(let wave=0;wave<rounds;wave++){
    const base=await cursor();
    const count=wave%2===0 ? 1 : 6;
    const proposals:Envelope[]=Array.from({length:10},(_,index)=>{
      const cue=base.cues[index%count]!;
      return {replica:"bench-station-"+index,key:`bench-${wave}-${index}`,command:{
        kind:"note",cue:cue.id,text:`Wave ${wave}, editor ${index}`,base:cue.version,
      }};
    });
    const writes=[...proposals,proposals[0]!,proposals[8]!];
    const before=performance.now();
    const watcher=fetch(root+"/v1/updates?after="+base.revision,{headers}).then(async response=>{
      assert.equal(response.status,200);
      const board=await response.json() as Board;
      assert(board.revision>base.revision);
      syncTimes.push(performance.now()-before);
    });
    const results=await Promise.all(writes.map(async envelope=>{
      const start=performance.now();
      const response=await fetch(root+"/v1/commands",{method:"POST",headers,body:JSON.stringify(envelope)});
      assert([200,409].includes(response.status), `Unexpected HTTP ${response.status} for ${envelope.key}`);
      const result=await response.json() as Commit;
      samples.push(performance.now()-start);
      return result;
    }));
    await watcher;
    const winner=results.filter(x=>x.decision.ok&&!x.duplicate).length;
    assert.equal(winner,count);
    assert.equal(results.filter(x=>x.duplicate).length,2);
    assert.equal(results.filter(x=>!x.duplicate&&!x.decision.ok&&x.decision.code==="STALE_CUE").length,10-count);
    accepted+=winner;
    stale+=10-count;
    retries+=2;
  }
  durationMs=performance.now()-started;
  const snapshots=await Promise.all(Array.from({length:6},cursor));
  assert(snapshots.every(x=>JSON.stringify(x)===JSON.stringify(store.board())));
  assert(store.verify());
  const revision=snapshots[0]!.revision;
  const controller=new AbortController();
  const ready=Array.from({length:8},()=>fetch(root+"/v1/updates?after="+revision,{headers,signal:controller.signal}).catch(()=>null));
  for(let attempt=0;attempt<30&&(await metric()).waiters!==8;attempt++) await pause(10);
  assert.equal((await metric()).waiters,8);
  const overflow=await Promise.all(Array.from({length:12},()=>fetch(root+"/v1/updates?after="+revision,{headers})));
  assert(overflow.every(x=>x.status===503&&x.headers.get("Retry-After")==="1"));
  await Promise.all(overflow.map(x=>x.arrayBuffer()));
  controller.abort();
  await Promise.all(ready);
  for(let attempt=0;attempt<30&&(await metric()).waiters!==0;attempt++) await pause(10);
  assert.equal((await metric()).waiters,0);
  const rank=(array:number[],percent:number)=>Number(array.sort((a,b)=>a-b)[Math.ceil(array.length*percent)-1]!.toFixed(3));
  const result={
    environment:{platform:platform(),architecture:arch(),node:process.version},
    workload:"Loopback HTTP and file-backed SQLite WAL, synchronous FULL, twelve-request bursts with competing versions",
    rounds,requests:samples.length,accepted,staleConflicts:stale,idempotentRetries:retries,
    verifiedRevision:revision,convergedSnapshots:6,watcherOverflows:overflow.length,
    watchSlotsRecovered:true,deterministicReplay:true,
    p95WriteMs:rank(samples,.95),p99WriteMs:rank(samples,.99),
    p95ObservedUpdateMs:rank(syncTimes,.95),
    writesPerSecond:Number((samples.length*1000/durationMs).toFixed(1)),
  };
  if(args.output)writeFileSync(args.output,JSON.stringify(result,null,2)+"\n");
  console.log(JSON.stringify(result,null,2));
} finally {
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  store.close();
  rmSync(folder,{recursive:true,force:true});
}
