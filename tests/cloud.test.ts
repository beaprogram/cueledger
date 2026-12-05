import assert from "node:assert/strict";
import {once} from "node:events";
import test from "node:test";
import {demoServer,PAGE_ORIGIN} from "../server/cloud.ts";

test("hosted rehearsals share one board and isolate independent role capabilities",async()=>{
  let now=1;
  const server=demoServer(()=>now);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  assert(address && typeof address==="object");
  const base="http://127.0.0.1:"+address.port;
  const request=(path:string,method="GET",token?:string,data?:unknown,origin=PAGE_ORIGIN)=>fetch(base+path,{
    method,headers:{Origin:origin,...(token ? {Authorization:"Bearer "+token} : {}),
      ...(data ? {"Content-Type":"application/json"} : {})},body:data ? JSON.stringify(data) : undefined,
  });
  try {
    const preflight=await request("/v1/rehearsals","OPTIONS");
    assert.equal(preflight.headers.get("access-control-allow-origin"),PAGE_ORIGIN);
    const rejected=await request("/v1/rehearsals","POST",undefined,undefined,"https://example.org");
    assert.equal(rejected.status,403);
    assert.equal(rejected.headers.get("access-control-allow-origin"),null);
    const create=async()=>{
      const response=await request("/v1/rehearsals","POST");
      assert.equal(response.status,201);
      return await response.json() as {id:string;director:string;planner:string;expires:number};
    };
    const first=await create();
    const other=await create();
    const path="/v1/rehearsals/"+first.id;
    assert.equal((await request(path+"/state","GET",other.director)).status,401);
    const write=(token:string,kind:string,key:string)=>request(path+"/commands","POST",token,{
      key,replica:"test-station",command:{kind,cue:"doors",base:0,...(kind==="note" ? {text:"Hosted only"} : {})},
    });
    assert.equal((await write(first.planner,"take","test-forbidden")).status,403);
    assert.equal((await write(first.planner,"note","test-note")).status,200);
    const board=await (await request(path+"/state","GET",first.director)).json();
    assert.equal(board.cues[0].note,"Hosted only");
    const isolated=await (await request("/v1/rehearsals/"+other.id+"/state","GET",other.director)).json();
    assert.equal(isolated.revision,0);
    now=first.expires;
    assert.equal((await request(path+"/state","GET",first.director)).status,404);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});
