import {test} from "node:test";
import assert from "node:assert/strict";
import {setTimeout as pause} from "node:timers/promises";
import {Replica} from "../src/client.ts";
import type {ReplicaData,Storage,Transport} from "../src/client.ts";
import {initialBoard} from "../src/protocol.ts";

const wait=async (predicate:()=>boolean)=>{
  for(let i=0;i<90;i++){if(predicate())return;await pause(10);}
  assert.fail("Condition did not settle");
};

test("durable draft retains its key across replica reload and rejection",async()=>{
  let saved:ReplicaData|null=null;
  const storage:Storage={read:async()=>saved,write:async data=>{saved=structuredClone(data)}};
  const called:string[]=[];
  const board=initialBoard();
  const transport:Transport={
    read:async()=>board,
    wait:async(_,signal)=>{await pause(25,undefined,{signal});return null},
    async post(envelope){called.push(envelope.key);return {snapshot:board,decision:{ok:false,code:"STALE_CUE",revision:0},duplicate:false}},
  };
  const first=new Replica(transport,storage,"offline-tab",()=>{} ,()=>"planned-key");
  await first.load();
  await first.submit({kind:"note",cue:"doors",base:0,text:"Keep this draft"});
  assert.deepEqual(called,[]);
  await assert.rejects(first.submit({kind:"take",cue:"doors",base:0}),/Reconnect/);
  assert.equal(first.data.pending.length,1);
  const second=new Replica(transport,storage,"offline-tab",()=>{});
  try {
    await second.load();
    second.setConnection(true);
    await wait(()=>second.data.conflicts.length===1);
    assert.deepEqual(called,["planned-key"]);
    assert.equal(second.data.pending.length,0);
    assert.equal(second.data.conflicts[0]?.envelope.command.kind,"note");
  } finally {second.setConnection(false);}
});

test("a failed local write prevents dispatch of a planning change",async()=>{
  const storage:Storage={read:async()=>null,write:async()=>{throw new Error("quota")}};
  const transport:Transport={read:async()=>initialBoard(),wait:async()=>null,
    post:async()=>{assert.fail("must persist prior to dispatch")}};
  const replica=new Replica(transport,storage,"offline-tab",()=>{});
  await assert.rejects(replica.submit({kind:"note",cue:"doors",base:0,text:"Draft"}),/quota/);
  assert.equal(replica.data.pending.length,0);
});
