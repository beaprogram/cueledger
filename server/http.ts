import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname,join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { LAB_TOKENS, parseEnvelope } from "../src/protocol.ts";
import type { Actor } from "../src/protocol.ts";
import type { Ledger } from "./store.ts";

function send(response:ServerResponse,status:number,data?:unknown) {
  response.statusCode = status;
  if (data === undefined) { response.end(); return; }
  response.setHeader("Content-Type","application/json; charset=utf-8");
  response.end(JSON.stringify(data));
}

async function json(request:IncomingMessage):Promise<unknown> {
  let size = 0;
  const chunks:Buffer[] = [];
  for await (const buffer of request.iterator({destroyOnReturn:false})) {
    size += buffer.length;
    if (size > 8192) throw new RangeError("body");
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function api(ledger:Ledger, options:{maxWaiters?:number; waitMs?:number; tokens?:Record<Actor,string>; files?:string}={}) {
  const maxWaiters = options.maxWaiters ?? 32;
  const waitMs = options.waitMs ?? 9000;
  const allowed = options.tokens ?? LAB_TOKENS;
  const waiters = new Set<() => void>();
  const metrics = {reads:0,writes:0,accepted:0,rejected:0,duplicates:0,overloaded:0,waitTimeouts:0};

  function actor(authorization:string|undefined):Actor|null {
    if (!authorization?.startsWith("Bearer ")) return null;
    const token = Buffer.from(authorization.slice(7));
    for (const role of ["director","planner"] as const) {
      const known = Buffer.from(allowed[role]);
      if (known.length === token.length && timingSafeEqual(known,token)) return role;
    }
    return null;
  }

  const server = createServer({requestTimeout:15000,headersTimeout:5000,maxHeaderSize:8192},async (request,response)=>{
    response.setHeader("Cache-Control","no-store");
    response.setHeader("X-Content-Type-Options","nosniff");
    try {
      const url = new URL(request.url ?? "/","http://local");
      if (request.method === "GET" && url.pathname === "/healthz") return send(response,200,{status:"ready"});
      if (request.method === "GET" && options.files &&
          /^(?:\/|\/index\.html|\/mark\.svg|\/manifest\.webmanifest|\/sw\.js|\/assets\/[\w.-]+)$/.test(url.pathname)) {
        const file=join(options.files,url.pathname === "/" ? "index.html" : url.pathname.slice(1));
        const stat=statSync(file,{throwIfNoEntry:false});
        if (!stat?.isFile()) return send(response,404,{error:"NOT_FOUND"});
        const mime:Record<string,string>={".js":"text/javascript",".css":"text/css",".html":"text/html",
          ".svg":"image/svg+xml",".webmanifest":"application/manifest+json"};
        response.setHeader("Content-Type",(mime[extname(file)] ?? "application/octet-stream")+"; charset=utf-8");
        response.setHeader("Content-Length",String(stat.size));
        response.setHeader("Content-Security-Policy","default-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
        const stream=createReadStream(file);
        stream.on("error",()=>response.destroy());
        response.once("close",()=>stream.destroy());
        stream.pipe(response);
        return;
      }
      const role = actor(request.headers.authorization);
      if (!role) return send(response,401,{error:"UNAUTHORIZED"});
      if (request.method === "GET" && url.pathname === "/v1/state") {
        metrics.reads++;
        return send(response,200,ledger.board());
      }
      if (request.method === "GET" && url.pathname === "/v1/metrics") {
        return send(response,200,{...metrics,waiters:waiters.size,revision:ledger.board().revision});
      }
      if (request.method === "GET" && (url.pathname === "/v1/updates" || url.pathname === "/v1/events")) {
        const raw = url.searchParams.get("after") ?? "0";
        if (!/^\d{1,15}$/.test(raw)) return send(response,400,{error:"INVALID_CURSOR"});
        const after = Number(raw);
        const current = ledger.board();
        if (after > current.revision) return send(response,409,{error:"CURSOR_AHEAD"});
        metrics.reads++;
        if (url.pathname === "/v1/events") return send(response,200,ledger.events(after,64));
        if (current.revision > after) return send(response,200,current);
        if (waiters.size >= maxWaiters) {
          metrics.overloaded++;
          response.setHeader("Retry-After","1");
          return send(response,503,{error:"WATCH_CAPACITY"});
        }
        const finish = () => {
          clearTimeout(timer);
          waiters.delete(wake);
        };
        const wake = () => {
          finish();
          if (!response.destroyed) send(response,200,ledger.board());
        };
        const timer = setTimeout(()=>{
          finish();
          metrics.waitTimeouts++;
          if (!response.destroyed) send(response,204);
        },waitMs);
        waiters.add(wake);
        response.once("close",finish);
        return;
      }
      if (request.method === "POST" && url.pathname === "/v1/commands") {
        if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
          return send(response,415,{error:"JSON_REQUIRED"});
        }
        let input:unknown;
        try { input = await json(request); }
        catch(error) {
          response.setHeader("Connection","close");
          return send(response,error instanceof RangeError ? 413 : 400,{error:"INVALID_BODY"});
        }
        const envelope = parseEnvelope(input);
        if (!envelope) return send(response,400,{error:"INVALID_COMMAND"});
        metrics.writes++;
        const result = ledger.submit(role,envelope);
        if (result.duplicate) metrics.duplicates++;
        else if (result.decision.ok) {
          metrics.accepted++;
          for (const waiter of waiters) waiter();
        } else metrics.rejected++;
        return send(response,result.decision.ok ? 200 : result.decision.code === "FORBIDDEN" ? 403 : 409,result);
      }
      return send(response,404,{error:"NOT_FOUND"});
    } catch {
      return send(response,503,{error:"UNAVAILABLE"});
    }
  });
  server.maxConnections = 128;
  return server;
}
