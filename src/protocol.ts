export type Actor = "director" | "planner";
export type Lane = "Stage" | "Audio" | "Lighting";
export type CueStatus = "queued" | "live" | "complete" | "skipped";

export interface Cue {
  id: string;
  title: string;
  note: string;
  lane: Lane;
  follows: string | null;
  status: CueStatus;
  version: number;
}

export interface Board {
  revision: number;
  layout: number;
  cues: Cue[];
}

export type Command =
  | { kind: "add"; title: string; lane: Lane; follows: string | null; base: number }
  | { kind: "note"; cue: string; text: string; base: number }
  | { kind: "move"; cue: string; direction: -1 | 1; base: number }
  | { kind: "take" | "complete" | "skip"; cue: string; base: number };

export interface Envelope {
  replica: string;
  key: string;
  command: Command;
}

export type Failure = "FORBIDDEN" | "STALE_CUE" | "STALE_LAYOUT" | "STALE_BOARD" | "MISSING_CUE" |
  "DEPENDENCY" | "LIVE_EXISTS" | "BAD_STATUS" | "BAD_MOVE" | "BOARD_FULL" | "CUE_EXISTS" | "KEY_REUSED";
export type Decision =
  | { ok: true; code: "APPLIED"; revision: number }
  | { ok: false; code: Failure; revision: number };

export interface Receipt extends Envelope {
  actor: Actor;
  decision: Decision;
}

export interface Commit {
  snapshot: Board;
  decision: Decision;
  duplicate: boolean;
}

export const LAB_TOKENS: Record<Actor, string> = {
  director: "cueledger-lab-director",
  planner: "cueledger-lab-planner",
};

export const LANES: Lane[] = ["Stage", "Audio", "Lighting"];
export const MAX_CUES = 128;
const keyShape = /^[a-z0-9_-]{8,64}$/;
const cueShape = /^[a-z0-9_-]{1,72}$/;
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const shape = (v: unknown, expression: RegExp): v is string => typeof v === "string" && expression.test(v);
const exact = (value: Record<string, unknown>, ...keys: string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export function parseEnvelope(input: unknown): Envelope | null {
  if (!object(input) || !exact(input,"replica","key","command") || !shape(input.replica,keyShape) ||
      !shape(input.key,keyShape) || !object(input.command)) return null;
  const value = input.command;
  if (!integer(value.base)) return null;
  const base = value.base;
  let command: Command;
  if (value.kind === "add") {
    if (!exact(value,"kind","title","lane","follows","base") || typeof value.title !== "string" ||
        !value.title.trim() || value.title.length > 60 || !LANES.includes(value.lane as Lane) ||
        (value.follows !== null && !shape(value.follows,cueShape))) return null;
    command = { kind:"add", title:value.title.trim(), lane:value.lane as Lane, follows:value.follows as string | null, base };
  } else {
    if (!shape(value.cue,cueShape)) return null;
    const cue = value.cue;
    if (value.kind === "note" && exact(value,"kind","cue","text","base") && typeof value.text === "string" &&
        value.text.length <= 220) command = {kind:"note",cue,text:value.text,base};
    else if (value.kind === "move" && exact(value,"kind","cue","direction","base") &&
             (value.direction === -1 || value.direction === 1)) {
      command = {kind:"move",cue,direction:value.direction,base};
    } else if ((value.kind === "take" || value.kind === "complete" || value.kind === "skip") &&
               exact(value,"kind","cue","base")) command = {kind:value.kind,cue,base};
    else return null;
  }
  return {replica:input.replica,key:input.key,command};
}

export function initialBoard(): Board {
  const items: [string,string,string,Lane,string|null][] = [
    ["doors","House to half","Fade house lights over two seconds.","Lighting",null],
    ["walkin","Walk-in track","Stand by at the top of the loop.","Audio",null],
    ["welcome","Open the stage","Stage manager clears the wing.","Stage","doors"],
    ["look","Opening look","Hold until the stage is clear.","Lighting","welcome"],
    ["host","Host microphone","Channel 1, check gain before opening.","Audio","welcome"],
    ["close","End of segment","Clear the stage for the reset.","Stage","host"],
  ];
  return {revision:0,layout:0,cues:items.map(([id,title,note,lane,follows])=>({id,title,note,lane,follows,status:"queued",version:0}))};
}

export function isControl(command: Command): boolean {
  return command.kind === "take" || command.kind === "complete" || command.kind === "skip";
}

export function transition(board: Board, actor: Actor, op: Envelope): {board:Board; decision:Decision} {
  const command = op.command;
  const reject = (code:Failure) => ({board,decision:{ok:false as const,code,revision:board.revision}});
  const accept = (cues:Cue[],layout=board.layout) => {
    const revision = board.revision + 1;
    return {board:{cues,layout,revision},decision:{ok:true as const,code:"APPLIED" as const,revision}};
  };
  if (isControl(command) && actor !== "director") return reject("FORBIDDEN");
  if (command.kind === "add") {
    if (command.base !== board.layout) return reject("STALE_LAYOUT");
    if (board.cues.length >= MAX_CUES) return reject("BOARD_FULL");
    if (command.follows && !board.cues.some(cue=>cue.id===command.follows)) return reject("DEPENDENCY");
    const id = "c-"+op.key;
    if (board.cues.some(cue=>cue.id===id)) return reject("CUE_EXISTS");
    return accept([...board.cues,{id,title:command.title,note:"", lane:command.lane, follows:command.follows,status:"queued",
      version:0}],board.layout+1);
  }
  const position = board.cues.findIndex(cue=>cue.id===command.cue);
  if (position === -1) return reject("MISSING_CUE");
  const cue = board.cues[position]!;
  if (command.kind === "note") {
    if (command.base !== cue.version) return reject("STALE_CUE");
    if (cue.status !== "queued") return reject("BAD_STATUS");
    return accept(board.cues.map(item=>item.id===cue.id ? {...cue,note:command.text,version:cue.version+1} : item));
  }
  if (command.kind === "move") {
    if (command.base !== board.layout) return reject("STALE_LAYOUT");
    const target = position + command.direction;
    const neighbor = board.cues[target];
    if (cue.status !== "queued" || !neighbor || neighbor.status !== "queued") return reject("BAD_MOVE");
    const ordered = board.cues.slice();
    ordered.splice(position,1);
    ordered.splice(target,0,cue);
    const index = new Map(ordered.map((item,i)=>[item.id,i]));
    if (ordered.some((item,i)=>item.follows && (index.get(item.follows) ?? Infinity) >= i)) return reject("DEPENDENCY");
    return accept(ordered,board.layout+1);
  }
  if (command.base !== board.revision) return reject("STALE_BOARD");
  let status:CueStatus;
  if (command.kind === "take") {
    if (cue.status !== "queued") return reject("BAD_STATUS");
    if (board.cues.some(item=>item.status==="live")) return reject("LIVE_EXISTS");
    if (cue.follows && !board.cues.some(item=>item.id===cue.follows && item.status==="complete")) return reject("DEPENDENCY");
    status = "live";
  } else if (command.kind === "complete") {
    if (cue.status !== "live") return reject("BAD_STATUS");
    status = "complete";
  } else {
    if (cue.status !== "queued") return reject("BAD_STATUS");
    status = "skipped";
  }
  return accept(board.cues.map(item=>item.id===cue.id ? {...cue,status,version:cue.version+1} : item));
}

export function replay(events: Receipt[], seed = initialBoard()): Board {
  let state = seed;
  for (const event of events) {
    const result = transition(state,event.actor,event);
    if (!result.decision.ok || !event.decision.ok || event.decision.revision !== result.decision.revision) {
      throw new Error("Event history diverged");
    }
    state = result.board;
  }
  return state;
}

export const messages:Record<Failure,string> = {
  FORBIDDEN:"Only the director can trigger live actions.",
  STALE_CUE:"This cue changed on another device.",
  STALE_LAYOUT:"The running order changed on another device.",
  STALE_BOARD:"The board changed. Review it before sending another live action.",
  MISSING_CUE:"That cue does not exist.",
  DEPENDENCY:"The prerequisite must stay earlier and finish before this cue can go live.",
  LIVE_EXISTS:"Complete the active cue before taking another.",
  BAD_STATUS:"The cue is no longer in a state that accepts this operation.",
  BAD_MOVE:"Moves are limited to adjacent queued cues.",
  BOARD_FULL:"This rehearsal has reached its 128-cue limit.",
  CUE_EXISTS:"A cue with this identity already exists.",
  KEY_REUSED:"The operation key already belongs to different input.",
};
