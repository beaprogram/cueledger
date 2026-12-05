import {initialBoard,transition} from "../src/protocol.ts";
import type {Actor,Board,Commit,Decision,Envelope} from "../src/protocol.ts";
import type {ReplicaData,Storage,Transport} from "../src/client.ts";

const name="cueledger-v1";
interface Prior {input:string; decision:Decision}
let database:Promise<IDBDatabase>|undefined;
function open() {
  return database ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open(name,1);
    request.onupgradeneeded=()=>{
      for (const store of ["board","receipts","replicas"]) request.result.createObjectStore(store);
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}

async function read<T>(store:string,key:string):Promise<T|null> {
  const db=await open();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,"readonly");
    const request=tx.objectStore(store).get(key);
    request.onsuccess=()=>resolve(request.result ?? null);
    request.onerror=()=>reject(request.error);
  });
}

export function replicaCache(key:string):Storage {
  return {
    read:()=>read<ReplicaData>("replicas",key),
    async write(data) {
      const db=await open();
      return new Promise<void>((resolve,reject)=>{
        const tx=db.transaction("replicas","readwrite");
        tx.objectStore("replicas").put(data,key);
        tx.oncomplete=()=>resolve();
        tx.onerror=()=>reject(tx.error);
        tx.onabort=()=>reject(tx.error ?? new Error("Local write cancelled"));
      });
    },
  };
}

export function browserTransport(actor:Actor):Transport {
  const readBoard=async()=>await read<Board>("board","rehearsal") ?? initialBoard();
  return {
    read:readBoard,
    async wait(after,signal) {
      return new Promise((resolve,reject)=>{
        if (signal.aborted) { resolve(null); return; }
        const channel=typeof BroadcastChannel!=="undefined" ? new BroadcastChannel(name) : null;
        let done=false;
        const clean = ()=>{
          if (done) return false;
          done=true;
          clearTimeout(timer);
          channel?.close();
          signal.removeEventListener("abort",abort);
          return true;
        };
        const abort=()=>{if(clean())resolve(null);};
        const settle=async(force=false)=>{
          try {
            const state=await readBoard();
            if ((force || state.revision>after) && clean()) resolve(state.revision>after ? state : null);
          } catch(error) { if(clean())reject(error); }
        };
        // Subscribe before reading, closing the gap between revision comparison and wait registration.
        if (channel) channel.onmessage=()=>{void settle()};
        const timer=setTimeout(()=>{void settle(true)},1200);
        signal.addEventListener("abort",abort,{once:true});
        void settle();
      });
    },
    async post(envelope:Envelope):Promise<Commit> {
      const db=await open();
      return new Promise((resolve,reject)=>{
        const tx=db.transaction(["board","receipts"],"readwrite");
        const states=tx.objectStore("board");
        const receipts=tx.objectStore("receipts");
        const key=[actor,envelope.replica,envelope.key].join(":");
        const input=JSON.stringify(envelope.command);
        let commit:Commit;
        const previous=receipts.get(key);
        previous.onsuccess=()=>{
          const existing=previous.result as Prior|undefined;
          const load=states.get("rehearsal");
          load.onsuccess=()=>{
            const snapshot=(load.result as Board|undefined) ?? initialBoard();
            if (existing) {
              const same=existing.input===input;
              commit={snapshot,decision:same ? existing.decision : {ok:false,code:"KEY_REUSED",revision:snapshot.revision},
                duplicate:same};
              return;
            }
            const next=transition(snapshot,actor,envelope);
            if (next.decision.ok) states.put(next.board,"rehearsal");
            receipts.put({input,decision:next.decision},key);
            commit={snapshot:next.board,decision:next.decision,duplicate:false};
          };
        };
        tx.oncomplete=()=>{
          resolve(commit);
          if (commit.decision.ok && !commit.duplicate && typeof BroadcastChannel!=="undefined") {
            const channel=new BroadcastChannel(name);
            channel.postMessage(commit.snapshot.revision);
            channel.close();
          }
        };
        tx.onerror=()=>reject(tx.error);
        tx.onabort=()=>reject(tx.error ?? new Error("Browser transaction cancelled"));
      });
    },
  };
}
