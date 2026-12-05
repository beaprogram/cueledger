import {useEffect,useRef,useState} from "react";
import type {FormEvent} from "react";
import {createRoot} from "react-dom/client";
import {httpTransport,Replica} from "../src/client.ts";
import type {Actor,Board,Command,Cue,Lane} from "../src/protocol.ts";
import {initialBoard,LANES,messages} from "../src/protocol.ts";
import {browserTransport,replicaCache} from "./storage.ts";
import {cloudAvailable,cloudOrigin,forgetShared,loadShared,startShared} from "./shared.ts";
import type {Shared} from "./shared.ts";
import "./style.css";

const params=new URLSearchParams(location.search);
const serverMode=params.get("mode")==="server";
const second = params.get("station")==="second";
const labels={queued:"Queued",live:"Live",complete:"Complete",skipped:"Skipped"};
let tab = sessionStorage.getItem("cueledger-station");
if (!tab) {
  tab=crypto.randomUUID();
  sessionStorage.setItem("cueledger-station",tab);
}
const stationId = tab+(second ? "-second" : "");

function App() {
  const [shared,setShared]=useState(()=>serverMode ? null : loadShared());
  const [starting,setStarting]=useState(false);
  const [cloudError,setCloudError]=useState("");
  async function connectShared() {
    setCloudError("");
    setStarting(true);
    try {setShared(await startShared());setConnected(true);}
    catch {setCloudError("The hosted rehearsal is unavailable. Browser rehearsal is still ready.");}
    finally {setStarting(false);}
  }
  const [role,setRole]=useState<Actor>(()=> {
    const saved=sessionStorage.getItem(`cueledger-role:${stationId}`);
    return saved==="planner" || saved==="director" ? saved : second ? "planner" : "director";
  });
  const [connected,setConnected]=useState(()=>sessionStorage.getItem(`cueledger-online:${stationId}`)!=="false");
  useEffect(()=>{sessionStorage.setItem(`cueledger-role:${stationId}`,role)},[role]);
  useEffect(()=>{sessionStorage.setItem(`cueledger-online:${stationId}`,String(connected))},[connected]);
  function returnToBrowser() {
    forgetShared();setShared(null);setCloudError("");setConnected(true);
  }
  return <Station key={shared?.id ?? role} role={shared?.role ?? role} setRole={setRole}
    connected={connected} setConnected={setConnected} shared={shared}
    start={connectShared} leave={returnToBrowser} starting={starting} cloudError={cloudError}/>;
}

function Station({role,setRole,connected,setConnected,shared,start,leave,starting,cloudError}:{
  role:Actor;setRole:(r:Actor)=>void;connected:boolean;setConnected:(v:boolean)=>void;shared:Shared|null;
  start:()=>Promise<void>;leave:()=>void;starting:boolean;cloudError:string;
}) {
  const [,refresh]=useState(0);
  const notify=useRef(()=>{});
  const [replica]=useState(()=>new Replica(
    shared ? httpTransport(role,cloudOrigin,shared.token,"/v1/rehearsals/"+shared.id)
      : serverMode ? httpTransport(role) : browserTransport(role),
    replicaCache(`${shared?.id ?? (serverMode ? "server" : "browser")}:${stationId}:${role}`),stationId,
    ()=>notify.current(),
  ));
  const [ready,setReady]=useState(false);
  const [error,setError]=useState("");
  const [selected,setSelected]=useState("doors");
  const [adding,setAdding]=useState(false);
  const [sending,setSending]=useState(false);
  useEffect(()=>{
    notify.current=()=>refresh(v=>v+1);
    let active=true;
    replica.load().then(()=>{if(active)setReady(true)}).catch(()=>{if(active)setError("Local storage is unavailable.")});
    return ()=>{active=false;notify.current=()=>{};replica.setConnection(false);};
  },[replica]);
  useEffect(()=>{if(ready)replica.setConnection(connected)},[connected,ready,replica]);

  const data=replica.data;
  const board=ready ? data.snapshot : initialBoard();
  const active=board.cues.find(x=>x.status==="live");
  const cue=board.cues.find(x=>x.id===selected) ?? board.cues[0]!;
  const laneTotals=board.cues.length;
  const finished=board.cues.filter(x=>x.status==="complete"||x.status==="skipped").length;
  const offline=!replica.online;

  async function send(command:Command) {
    if (!ready || sending) return false;
    setSending(true);setError("");
    try { await replica.submit(command); return true; }
    catch (e) {setError(e instanceof Error ? e.message : "Could not save the action."); return false;}
    finally {setSending(false);}
  }

  async function rebase(key:string,command:Command) {
    if (await send(command)) await replica.dismiss(key);
  }

  return <>
    <header className="nav">
      <a className="logo" href="./" aria-label="CueLedger home"><img src="./mark.svg" alt=""/>CueLedger</a>
      <div className="station-settings">
        {shared ? <span className="role">{role==="director" ? "Director" : "Planner"}</span> :
        <label className="role">Role <select aria-label="Role" value={role} onChange={e=>setRole(e.target.value as Actor)}>
          <option value="director">Director</option><option value="planner">Planner</option>
        </select></label>}
        <button className="ghost" disabled={!ready} onClick={()=>setConnected(!connected)}>{connected ? "Go offline" : "Reconnect"}</button>
      </div>
    </header>
    <main>
      <div className="headline">
        <div><h1>Control room</h1><p>{shared ? "Hosted rehearsal" : serverMode ? "Connected rehearsal server" : "Browser rehearsal"} · {second ? "Second station" : "Primary station"}</p></div>
        {shared ? <div className="actions">
          {shared.invite && <a className="text-link" href={shared.invite} target="_blank" rel="noreferrer">Open planner invite ↗</a>}
          <button className="ghost" onClick={leave}>Return to browser rehearsal</button>
        </div> : <div className="actions">
          <a className="text-link" href={`?station=${second ? "first" : "second"}${serverMode?"&mode=server":""}`} target="_blank" rel="noreferrer">Open another station ↗</a>
          {cloudAvailable && !serverMode && <button className="ghost" disabled={starting} onClick={()=>void start()}>
            {starting ? "Connecting to hosted rehearsal…" : "Start shared rehearsal"}
          </button>}
        </div>}
      </div>
      {cloudError && <p role="status">{cloudError}</p>}
      {shared && <p className="notice">Rehearsal expires after 20 minutes. Use fictional cue notes.</p>}
      <section className="live-strip" aria-label="Current cue">
        <div className={active?"on-air":"clear"}><span className="indicator" aria-hidden="true"/>{active ? "ON AIR" : "STANDING BY"}</div>
        <div className="active-title"><strong>{active?.title ?? "No live cue"}</strong>{active && <span>{active.lane}</span>}</div>
        <div className="sync"><span className={offline?"sync-off":"sync-on"}>{offline ? "Offline" : "Synced"}</span><span>Revision {board.revision}</span></div>
      </section>
      <p className="notice" role="status">{error || replica.notice}</p>
      <div className="columns">
        <section className="panel running" aria-labelledby="order">
          <header className="panel-head"><div><h2 id="order">Running order</h2><p>{finished} of {laneTotals} finished</p></div>
            <button className="ghost" onClick={()=>setAdding(!adding)} disabled={!ready}>{adding ? "Close form" : "Add cue"}</button>
          </header>
          {adding && <NewCue board={board} send={async command=>{const saved=await send(command);if(saved)setAdding(false);return saved}}/>}
          <ol className="board">
            {board.cues.map((item,index)=><li key={item.id}>
              <button type="button" className={item.id===cue.id?"cue selected":"cue"} aria-pressed={item.id===cue.id}
                onClick={()=>setSelected(item.id)}>
                <span className="sequence">{String(index+1).padStart(2,"0")}</span>
                <span className="cue-title"><strong>{item.title}</strong><small>{item.lane}</small></span>
                <span className={"badge "+item.status}>{labels[item.status]}</span>
              </button>
            </li>)}
          </ol>
        </section>
        <section className="panel inspector" aria-labelledby="detail">
          <header className="panel-head"><div><h2 id="detail">{cue.title}</h2><p>{cue.lane} · Cue version {cue.version}</p></div></header>
          <div className="inspector-body">
            <dl className="facts"><div><dt>Prerequisite</dt><dd>{board.cues.find(x=>x.id===cue.follows)?.title ?? "None"}</dd></div>
              <div><dt>State</dt><dd>{labels[cue.status]}</dd></div></dl>
            <EditCue key={cue.id} cue={cue} send={send} disabled={sending||!ready}/>
            {cue.status==="queued" && <div className="actions" aria-label="Reorder">
              <button className="ghost" disabled={sending||!ready} onClick={()=>void send({kind:"move",cue:cue.id,direction:-1,base:board.layout})}>Move up</button>
              <button className="ghost" disabled={sending||!ready} onClick={()=>void send({kind:"move",cue:cue.id,direction:1,base:board.layout})}>Move down</button>
            </div>}
            {role==="director" && (cue.status==="queued" || cue.status==="live") && <div className="actions controls">
              {cue.status==="queued" && <>
                <button className="primary take" disabled={offline||!!active||sending}
                  onClick={()=>void send({kind:"take",cue:cue.id,base:board.revision})}>Take live</button>
                <button className="ghost" disabled={offline||sending} onClick={()=>void send({kind:"skip",cue:cue.id,base:board.revision})}>Skip cue</button>
              </>}
              {cue.status==="live" && <button className="primary" disabled={offline||sending}
                onClick={()=>void send({kind:"complete",cue:cue.id,base:board.revision})}>Complete cue</button>}
            </div>}
          </div>
        </section>
      </div>
      <section className="panel outbox" aria-labelledby="delivery">
        <header className="panel-head"><div><h2 id="delivery">Delivery</h2>
          <p>{data.pending.length} queued · {data.conflicts.length} to review</p></div></header>
        {!data.pending.length && !data.conflicts.length && <p className="delivery-empty">No pending planning changes.</p>}
        {data.pending.length>0 && <ul>{data.pending.map(item=><li key={item.key}>{summary(item.command,board)} · Waiting to send</li>)}</ul>}
        {data.conflicts.length>0 && <ul>{data.conflicts.map(item=>{
          const command=item.envelope.command;
          const latest="cue" in command ? board.cues.find(x=>x.id===command.cue) : undefined;
          return <li key={item.envelope.key}>
            <strong>{summary(command,board)}</strong><p>{messages[item.code]}</p>
            {command.kind==="note" && <><p>Saved draft · {command.text || "(empty)"}</p>
              <p>Current note · {latest?.note || "(empty)"}</p></>}
            <div className="actions">
              {command.kind==="note" && latest?.status==="queued" && <button className="ghost" disabled={sending}
                onClick={()=>void rebase(item.envelope.key,{...command,base:latest.version})}>Reapply draft</button>}
              <button className="ghost" onClick={()=>void replica.dismiss(item.envelope.key)}>Dismiss</button>
            </div>
          </li>;
        })}</ul>}
      </section>
    </main>
    <footer><a href="https://github.com/beaprogram/cueledger">Source &amp; run instructions ↗</a></footer>
  </>;
}

function summary(command:Command,board:Board) {
  if(command.kind==="add") return "Add "+command.title;
  const name=board.cues.find(x=>x.id===command.cue)?.title ?? command.cue;
  return (command.kind==="note" ? "Note · " : command.kind+" · ")+name;
}

function EditCue({cue,send,disabled}:{cue:Cue;send:(x:Command)=>Promise<boolean>;disabled:boolean}) {
  const [draft,setDraft]=useState({text:cue.note,base:cue.version,dirty:false});
  const liveText=draft.dirty ? draft.text : cue.note;
  return <form onSubmit={async(event:FormEvent)=>{
    event.preventDefault();
    if (await send({kind:"note",cue:cue.id,text:liveText,base:draft.dirty ? draft.base : cue.version})){
      setDraft({text:cue.note,base:cue.version,dirty:false});
    }
  }}>
    <label className="field" htmlFor="cue-note">Cue note</label>
    <textarea id="cue-note" value={liveText} maxLength={220} rows={3} readOnly={cue.status!=="queued"}
      onChange={event=>setDraft({text:event.target.value,base:draft.dirty ? draft.base : cue.version,dirty:true})}/>
    {cue.status==="queued" && <button className="primary" disabled={disabled||!draft.dirty}>Save note</button>}
  </form>;
}

function NewCue({board,send}:{board:Board,send:(c:Command)=>Promise<boolean>}) {
  return <form className="new-cue" onSubmit={event=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    void send({kind:"add",title:String(data.get("title")),lane:data.get("lane") as Lane,
      follows:String(data.get("follows")) || null,base:board.layout});
  }}>
    <label className="field">Cue name<input name="title" required maxLength={60}/></label>
    <label className="field">Lane<select name="lane">{LANES.map(lane=><option key={lane}>{lane}</option>)}</select></label>
    <label className="field">Prerequisite<select name="follows"><option value="">None</option>
      {board.cues.map(cue=><option value={cue.id} key={cue.id}>{cue.title}</option>)}</select></label>
    <button className="primary">Add to running order</button>
  </form>;
}

createRoot(document.getElementById("root")!).render(<App/>);
if (import.meta.env.PROD && !serverMode && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("./sw.js").catch(()=>{});
}
