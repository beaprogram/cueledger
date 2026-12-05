import assert from "node:assert/strict";
const origin="https://beaprogram.github.io";
const root=process.env.CLOUD_API_URL ?? "https://cueledger-demo-api.onrender.com";
const call=(path,{method="GET",token,body,caller=origin}={})=>fetch(root+path,{
  method,signal:AbortSignal.timeout(95_000),headers:{Origin:caller,
    ...(token && {Authorization:"Bearer "+token}),...(body && {"Content-Type":"application/json"})},
  body:body ? JSON.stringify(body) : undefined,
});
const health=await call("/healthz");
assert.equal(health.status,200);
assert.equal((await health.json()).mode,"hosted-rehearsal");
const route="/v1/rehearsals";
const options=await call(route,{method:"OPTIONS"});
assert.equal(options.status,204);
assert.equal(options.headers.get("access-control-allow-origin"),origin);
const foreign=await call(route,{method:"POST",caller:"https://example.org"});
assert.equal(foreign.status,403);
assert.equal(foreign.headers.get("access-control-allow-origin"),null);
const create=async()=>{
  const response=await call(route,{method:"POST"});
  assert.equal(response.status,201);
  return response.json();
};
const a=await create();
const b=await create();
const first=route+"/"+a.id;
const out=await call(first+"/commands",{method:"POST",token:a.planner,body:{
  replica:"remote-smoke",key:crypto.randomUUID(),command:{kind:"note",cue:"doors",text:"Synthetic hosted smoke",base:0}
}});
assert.equal(out.status,200);
assert.equal((await out.json()).decision.ok,true);
const observed=await (await call(first+"/state",{token:a.director})).json();
assert.equal(observed.cues[0].note,"Synthetic hosted smoke");
assert.equal((await call(first+"/state",{token:b.director})).status,401);
assert.equal((await (await call(route+"/"+b.id+"/state",{token:b.director})).json()).revision,0);
console.log("Hosted CueLedger smoke passed: verified strict CORS, shared state, and tenant isolation.");
