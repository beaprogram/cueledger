import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {initialBoard,parseEnvelope,replay,transition} from "../src/protocol.ts";
import type {Actor,Command,Envelope} from "../src/protocol.ts";
import {SqliteLedger} from "../server/store.ts";

const envelope=(command:Command,key="valid-key"):Envelope=>({command,key,replica:"test-station"});
const note=(cue="doors",base=0,text="Ready."):Command=>({kind:"note",cue,base,text});
const apply=(c:Command,actor:Actor="director")=>transition(initialBoard(),actor,envelope(c));

test("strict protocol rejects client actors, extra fields, invalid lanes, and oversized notes",()=>{
  assert.deepEqual(parseEnvelope(envelope(note())),envelope(note()));
  assert.equal(parseEnvelope({...envelope(note()),actor:"director"}),null);
  assert.equal(parseEnvelope(envelope({...note(),base:-1})),null);
  assert.equal(parseEnvelope(envelope(note("doors",0,"x".repeat(221)))),null);
  assert.equal(parseEnvelope({...envelope(note()),replica:"abc"}),null);
  assert.equal(parseEnvelope({replica:"replica-1",key:"command-1",command:{kind:"add",title:"Demo",lane:"FX",follows:null,base:0}}),null);
});

test("different-cue edits commute even after the board changes",()=>{
  const a=apply(note("doors",0,"House ready.")).board;
  const b=transition(a,"planner",envelope(note("walkin",0,"Track queued.")));
  assert.equal(b.decision.ok,true);
  assert.equal(b.board.revision,2);
  assert.equal(b.board.cues[0]?.note,"House ready.");
  assert.equal(b.board.cues[1]?.note,"Track queued.");
  assert.equal(transition(b.board,"planner",envelope(note("doors"))).decision.code,"STALE_CUE");
});

test("role, dependencies, stale captures, and active cue limit constrain controls",()=>{
  assert.equal(apply({kind:"take",cue:"doors",base:0},"planner").decision.code,"FORBIDDEN");
  assert.equal(apply({kind:"take",cue:"welcome",base:0}).decision.code,"DEPENDENCY");
  let board=apply({kind:"take",cue:"doors",base:0}).board;
  assert.equal(transition(board,"director",envelope({kind:"take",cue:"walkin",base:0})).decision.code,"STALE_BOARD");
  assert.equal(transition(board,"director",envelope({kind:"take",cue:"walkin",base:1})).decision.code,"LIVE_EXISTS");
  assert.equal(transition(board,"planner",envelope(note("doors",1))).decision.code,"BAD_STATUS");
  board=transition(board,"director",envelope({kind:"complete",cue:"doors",base:1})).board;
  assert.equal(transition(board,"director",envelope({kind:"take",cue:"welcome",base:2})).decision.ok,true);
});

test("adjacent moves preserve prerequisites and use layout compare-and-set",()=>{
  const first=apply({kind:"move",cue:"welcome",direction:-1,base:0});
  assert.equal(first.decision.ok,true);
  assert.equal(first.board.cues[1]?.id,"welcome");
  assert.equal(transition(first.board,"planner",envelope({kind:"move",cue:"welcome",direction:-1,base:1})).decision.code,"DEPENDENCY");
  assert.equal(transition(first.board,"planner",envelope({kind:"move",cue:"walkin",direction:1,base:0})).decision.code,"STALE_LAYOUT");
  assert.equal(apply({kind:"move",cue:"doors",direction:-1,base:0}).decision.code,"BAD_MOVE");
});

test("a skipped prerequisite blocks dependent cues",()=>{
  const board=apply({kind:"skip",cue:"doors",base:0}).board;
  assert.equal(transition(board,"director",envelope({kind:"take",cue:"welcome",base:1})).decision.code,"DEPENDENCY");
});

test("addition uses layout and deterministic event IDs",()=>{
  const result=apply({kind:"add",title:"Raise scrim",lane:"Stage",follows:"host",base:0});
  assert.equal(result.board.cues.at(-1)?.id,"c-valid-key");
  assert.equal(result.board.layout,1);
  assert.equal(apply({kind:"add",title:"Raise scrim",lane:"Stage",follows:"missing",base:0}).decision.code,"DEPENDENCY");
});

test("accepted and rejected decisions survive reconnect and restart",()=>{
  const root=mkdtempSync(join(tmpdir(),"cueledger-test-"));
  const path=join(root,"test.db");
  try {
    const a=new SqliteLedger(path);
    assert.equal(a.submit("planner",envelope(note())).decision.ok,true);
    const expired=envelope(note(),"later-key");
    assert.equal(a.submit("planner",expired).decision.code,"STALE_CUE");
    assert.equal(a.events(0,10).length,1);
    a.close();
    const b=new SqliteLedger(path);
    assert.deepEqual(b.submit("planner",envelope(note())).decision,{ok:true,code:"APPLIED",revision:1});
    assert.equal(b.submit("planner",expired).duplicate,true);
    assert.equal(b.submit("planner",envelope(note("walkin"))).decision.code,"KEY_REUSED");
    assert.equal(b.verify(),true);
    assert.deepEqual(b.board(),replay(b.events(0,10)));
    b.close();
  } finally {rmSync(root,{recursive:true,force:true});}
});

test("snapshot, event, and receipt roll back together on failure",()=>{
  const root=mkdtempSync(join(tmpdir(),"cueledger-rollback-"));
  const file=join(root,"board.db");
  const store=new SqliteLedger(file);
  const sql=new DatabaseSync(file);
  try {
    sql.exec("CREATE TRIGGER simulate_failure BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'fixture'); END");
    assert.throws(()=>store.submit("planner",envelope(note())));
    assert.equal(store.board().revision,0);
    assert.deepEqual(store.events(0,10),[]);
    sql.exec("DROP TRIGGER simulate_failure");
    assert.equal(store.submit("planner",envelope(note())).duplicate,false);
    assert.equal(store.verify(),true);
  } finally {sql.close();store.close();rmSync(root,{recursive:true,force:true});}
});
