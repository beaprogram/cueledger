import {randomBytes} from "node:crypto";
import {createServer,type ServerResponse} from "node:http";
import {pathToFileURL} from "node:url";
import type {Actor} from "../src/protocol.ts";
import {api} from "./http.ts";
import {SqliteLedger} from "./store.ts";

export const PAGE_ORIGIN="https://beaprogram.github.io";
const SESSION_MS=20*60*1000;
const MAX_SESSIONS=24;
const REAP_GRACE_MS=20_000;

function send(response:ServerResponse,status:number,value:unknown) {
  response.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});
  response.end(JSON.stringify(value));
}

export function demoServer(now:()=>number=Date.now) {
  const sessions=new Map<string,{
    expires:number; commands:number; ledger:SqliteLedger; server:ReturnType<typeof api>;
  }>();
  const newToken=()=>randomBytes(24).toString("base64url");
  let windowEnd=0;
  let requests=0;
  const server=createServer({requestTimeout:10_000,headersTimeout:5_000,maxHeaderSize:8192},(request,response)=>{
    const origin=request.headers.origin;
    const route=request.url?.split("?",1)[0] ?? "";
    response.setHeader("Cache-Control","no-store");
    response.setHeader("X-Content-Type-Options","nosniff");
    response.setHeader("Vary","Origin");
    if (origin && origin!==PAGE_ORIGIN) return send(response,403,{error:"ORIGIN_DENIED"});
    if (origin===PAGE_ORIGIN) response.setHeader("Access-Control-Allow-Origin",PAGE_ORIGIN);
    if (request.method==="GET" && route==="/healthz") return send(response,200,{status:"ready",mode:"hosted-rehearsal"});
    if (request.method==="OPTIONS") {
      if (origin!==PAGE_ORIGIN) return send(response,403,{error:"ORIGIN_REQUIRED"});
      response.writeHead(204,{"Access-Control-Allow-Methods":"GET, POST, OPTIONS",
        "Access-Control-Allow-Headers":"authorization, content-type","Access-Control-Max-Age":"300"});
      return response.end();
    }
    // A browser origin is a CORS boundary. Random board capabilities authorize actual reads and writes.
    if (origin!==PAGE_ORIGIN) return send(response,403,{error:"ORIGIN_REQUIRED"});
    const time=now();
    if (time>=windowEnd) {windowEnd=time+60_000;requests=0;}
    if (++requests>720) {
      response.setHeader("Retry-After","10");
      return send(response,429,{error:"DEMO_BUSY"});
    }
    for (const [id,session] of sessions) if (session.expires+REAP_GRACE_MS<=time) {
      session.ledger.close();
      sessions.delete(id);
    }
    if (request.method==="POST" && route==="/v1/rehearsals") {
      if (request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0)!==0) {
        response.setHeader("Connection","close");
        return send(response,400,{error:"BODY_NOT_ALLOWED"});
      }
      if (sessions.size>=MAX_SESSIONS) return send(response,429,{error:"REHEARSAL_CAPACITY"});
      const id=newToken();
      const tokens:Record<Actor,string>={director:newToken(),planner:newToken()};
      const ledger=new SqliteLedger(":memory:");
      const expires=time+SESSION_MS;
      sessions.set(id,{expires,commands:0,ledger,server:api(ledger,{tokens,maxWaiters:4,waitMs:6500})});
      return send(response,201,{id,expires,...tokens});
    }
    const match=/^\/v1\/rehearsals\/([\w-]{32})\/(state|commands|updates|events|metrics)$/.exec(route);
    const session=match ? sessions.get(match[1]!) : undefined;
    if (!match || !session || session.expires<=time) return send(response,404,{error:"REHEARSAL_UNAVAILABLE"});
    if (match[2]==="commands" && request.method==="POST" && ++session.commands>200) {
      return send(response,429,{error:"COMMAND_CAPACITY"});
    }
    request.url="/v1/"+match[2]+(request.url?.includes("?") ? "?"+request.url.split("?").slice(1).join("?") : "");
    session.server.emit("request",request,response);
  });
  server.maxConnections=96;
  server.on("close",()=>{for(const session of sessions.values())session.ledger.close();sessions.clear();});
  return server;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.PORT ?? "10000");
  const server=demoServer();
  server.listen(port,"0.0.0.0",()=>console.log("CueLedger hosted rehearsal ready on port "+port));
}
