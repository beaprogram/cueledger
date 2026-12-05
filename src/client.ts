import { initialBoard, isControl, LAB_TOKENS } from "./protocol.ts";
import type { Actor, Board, Command, Commit, Envelope, Failure } from "./protocol.ts";

export interface Transport {
  read(signal?:AbortSignal):Promise<Board>;
  wait(after:number,signal:AbortSignal):Promise<Board | null>;
  post(envelope:Envelope,signal?:AbortSignal):Promise<Commit>;
}

export interface Conflict {
  envelope:Envelope;
  code:Failure;
}

export interface ReplicaData {
  snapshot:Board;
  pending:Envelope[];
  conflicts:Conflict[];
}

export interface Storage {
  read():Promise<ReplicaData | null>;
  write(data:ReplicaData):Promise<void>;
}

export class TransportError extends Error {
  seconds:number;
  constructor(message:string,seconds=0) { super(message); this.seconds=seconds; }
}

export function httpTransport(actor:Actor,root="",token=LAB_TOKENS[actor],prefix="/v1"):Transport {
  async function fetchApi(path:string,opts:RequestInit={}) {
    const response = await fetch(root+path,{...opts,headers:{
      authorization:"Bearer "+token,...opts.headers,
    },cache:"no-store"});
    if (response.status === 503) {
      throw new TransportError("The service is busy.",Math.min(10,Number(response.headers.get("Retry-After")) || 1));
    }
    return response;
  }
  return {
    async read(signal) {
      const response = await fetchApi(prefix+"/state",{signal});
      if (!response.ok) throw new TransportError("Could not load the board.");
      return await response.json() as Board;
    },
    async wait(after,signal) {
      const response = await fetchApi(prefix+"/updates?after="+after,{signal});
      if (response.status === 204) return null;
      if (!response.ok) throw new TransportError("Could not follow the board.");
      return await response.json() as Board;
    },
    async post(envelope,signal) {
      const response = await fetchApi(prefix+"/commands",{method:"POST",signal,
        headers:{"content-type":"application/json"},body:JSON.stringify(envelope)});
      if (![200,403,409].includes(response.status)) throw new TransportError("The command could not be delivered.");
      return await response.json() as Commit;
    },
  };
}

function pause(ms:number,signal:AbortSignal) {
  return new Promise<void>(resolve=>{
    if (signal.aborted) { resolve(); return; }
    const stop = () => { clearTimeout(timer); signal.removeEventListener("abort",stop); resolve(); };
    const timer = setTimeout(stop,ms);
    signal.addEventListener("abort",stop,{once:true});
  });
}

export class Replica {
  data:ReplicaData = {snapshot:initialBoard(),pending:[],conflicts:[]};
  online = false;
  notice = "";
  private serial:Promise<unknown> = Promise.resolve();
  private abort:AbortController|null = null;
  private draining:Promise<void>|null = null;
  private notify:()=>void;
  private transport:Transport;
  private storage:Storage;
  private replica:string;
  private id:()=>string;

  constructor(transport:Transport,storage:Storage,replica:string,notify:()=>void,id:()=>string=()=>crypto.randomUUID()) {
    this.transport=transport; this.storage=storage; this.replica=replica; this.notify=notify; this.id=id;
  }

  async load() {
    this.data = await this.storage.read() ?? this.data;
    this.notify();
  }

  private mutate(change:(state:ReplicaData)=>ReplicaData):Promise<void> {
    const work = this.serial.catch(()=>{}).then(async()=>{
      const replacement = change(this.data);
      if (replacement === this.data) return;
      await this.storage.write(replacement);
      this.data = replacement;
      this.notify();
    });
    this.serial = work;
    return work;
  }

  setConnection(enabled:boolean) {
    if (!enabled) {
      this.abort?.abort();
      this.abort=null;
      this.online=false;
      this.notice="Offline mode. Planning changes are kept on this device.";
      this.notify();
    } else if (!this.abort) {
      const abort = new AbortController();
      this.abort=abort;
      void this.follow(abort.signal);
    }
  }

  private async follow(signal:AbortSignal) {
    let delay = 250;
    while (!signal.aborted) {
      try {
        const current = await this.transport.read(signal);
        if (signal.aborted) return;
        if (current.revision < this.data.snapshot.revision) {
          this.online=false;
          this.notice="The server is behind this device. Switch to a fresh replica after confirming a restore.";
          this.notify();
          await pause(3000,signal);
          continue;
        }
        await this.remember(current);
        if (signal.aborted) return;
        this.online=true;
        this.notice="";
        this.notify();
        delay=250;
        await this.drain(signal);
        while (!signal.aborted) {
          const board=await this.transport.wait(this.data.snapshot.revision,signal);
          if (signal.aborted) return;
          if (board) await this.remember(board);
          await this.drain(signal);
        }
      } catch(error) {
        if (signal.aborted) return;
        this.online=false;
        this.notice="Connection interrupted. Saved planning changes will retry.";
        this.notify();
        const retry = error instanceof TransportError ? error.seconds*1000 : 0;
        await pause(Math.max(retry,delay)+Math.random()*100,signal);
        delay=Math.min(delay*2,4000);
      }
    }
  }

  private remember(board:Board) {
    return this.mutate(state=>board.revision > state.snapshot.revision ? {...state,snapshot:board} : state);
  }

  private async acknowledge(envelope:Envelope,result:Commit) {
    await this.mutate(state=>({
      snapshot:result.snapshot.revision>=state.snapshot.revision ? result.snapshot : state.snapshot,
      pending:state.pending.filter(item=>item.key!==envelope.key),
      conflicts:result.decision.ok ? state.conflicts : [
        ...state.conflicts,{envelope,code:result.decision.code},
      ].slice(-30),
    }));
  }

  async submit(command:Command) {
    const envelope:Envelope = {replica:this.replica,key:this.id(),command};
    if (isControl(command)) {
      if (!this.online || !this.abort) throw new Error("Reconnect before sending a live action.");
      // Live actions are never added to the replayable local outbox.
      await this.acknowledge(envelope,await this.transport.post(envelope,this.abort.signal));
      return;
    }
    await this.mutate(state=>{
      if (state.pending.length>=50) throw new Error("Send or resolve existing changes before adding more.");
      return {...state,pending:[...state.pending,envelope]};
    });
    if (this.online && this.abort) {
      // The watcher owns reconnects; a failed send leaves its durable envelope intact.
      void this.drain(this.abort.signal).catch(()=>{});
    }
  }

  private drain(signal:AbortSignal):Promise<void> {
    if (this.draining) return this.draining;
    const work = (async()=>{
      while (!signal.aborted && this.data.pending.length) {
        const envelope=this.data.pending[0]!;
        await this.acknowledge(envelope,await this.transport.post(envelope,signal));
      }
    })();
    this.draining=work;
    void work.finally(()=>{ if (this.draining===work) this.draining=null; }).catch(()=>{});
    return work;
  }

  dismiss(key:string) {
    return this.mutate(state=>({...state,conflicts:state.conflicts.filter(x=>x.envelope.key!==key)}));
  }
}
