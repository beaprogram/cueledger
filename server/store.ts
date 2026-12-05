import { DatabaseSync } from "node:sqlite";
import { initialBoard, replay, transition } from "../src/protocol.ts";
import type { Actor, Board, Commit, Decision, Envelope, Receipt } from "../src/protocol.ts";

export interface Ledger {
  board(): Board;
  submit(actor:Actor,envelope:Envelope): Commit;
  events(after:number,limit:number): Receipt[];
}

export class SqliteLedger implements Ledger {
  private db: DatabaseSync;

  constructor(path:string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=1500;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS board (singleton INTEGER PRIMARY KEY CHECK(singleton=1), snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (
        actor TEXT NOT NULL, replica TEXT NOT NULL, op_key TEXT NOT NULL, input TEXT NOT NULL, decision TEXT NOT NULL,
        PRIMARY KEY(actor,replica,op_key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (revision INTEGER PRIMARY KEY CHECK(revision>0), receipt TEXT NOT NULL) STRICT;
    `);
    this.db.prepare("INSERT OR IGNORE INTO board VALUES(1,?)").run(JSON.stringify(initialBoard()));
  }

  board():Board {
    const row = this.db.prepare("SELECT snapshot FROM board WHERE singleton=1").get()!;
    return JSON.parse(String(row.snapshot)) as Board;
  }

  submit(actor:Actor,envelope:Envelope):Commit {
    const encoded = JSON.stringify(envelope.command);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const board = this.board();
      const existing = this.db.prepare("SELECT input, decision FROM receipts WHERE actor=? AND replica=? AND op_key=?")
        .get(actor,envelope.replica,envelope.key);
      if (existing) {
        const same = existing.input === encoded;
        const decision:Decision = same ? JSON.parse(String(existing.decision)) :
          {ok:false,code:"KEY_REUSED",revision:board.revision};
        this.db.exec("COMMIT");
        return {snapshot:board,decision,duplicate:same};
      }
      const outcome = transition(board,actor,envelope);
      if (outcome.decision.ok) {
        this.db.prepare("UPDATE board SET snapshot=? WHERE singleton=1").run(JSON.stringify(outcome.board));
        const receipt:Receipt = {...envelope,actor,decision:outcome.decision};
        this.db.prepare("INSERT INTO events VALUES(?,?)").run(outcome.board.revision,JSON.stringify(receipt));
      }
      this.db.prepare("INSERT INTO receipts VALUES(?,?,?,?,?)")
        .run(actor,envelope.replica,envelope.key,encoded,JSON.stringify(outcome.decision));
      this.db.exec("COMMIT");
      return {snapshot:outcome.board,decision:outcome.decision,duplicate:false};
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  events(after:number,limit:number):Receipt[] {
    return this.db.prepare("SELECT receipt FROM events WHERE revision>? ORDER BY revision LIMIT ?")
      .all(after,limit).map(row=>JSON.parse(String(row.receipt)) as Receipt);
  }

  verify(): boolean {
    let cursor = 0;
    let rebuilt = initialBoard();
    for (;;) {
      const page = this.events(cursor,128);
      if (!page.length) break;
      rebuilt = replay(page,rebuilt);
      cursor = rebuilt.revision;
    }
    return JSON.stringify(this.board()) === JSON.stringify(rebuilt);
  }

  close():void { this.db.close(); }
}
