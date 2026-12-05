import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { LAB_TOKENS } from "../src/protocol.ts";
import { api } from "./http.ts";
import { SqliteLedger } from "./store.ts";

const path = process.env.CUELEDGER_DB ?? ".local/cueledger.db";
mkdirSync(dirname(path),{recursive:true,mode:0o700});
const ledger = new SqliteLedger(path);
if (process.argv.includes("--verify")) {
  const valid = ledger.verify();
  console.log(valid ? "Replay matches the persisted board." : "Replay diverged from the persisted board.");
  ledger.close();
  process.exitCode = valid ? 0 : 1;
} else {
  const director = process.env.CUELEDGER_DIRECTOR_KEY ?? LAB_TOKENS.director;
  const planner = process.env.CUELEDGER_PLANNER_KEY ?? LAB_TOKENS.planner;
  if (director.length < 16 || planner.length < 16 || director === planner) throw new Error("Set distinct operator keys.");
  const host=process.env.CUELEDGER_BIND ?? "127.0.0.1";
  if (host!=="127.0.0.1" && process.env.CUELEDGER_LAB!=="1" &&
      (director===LAB_TOKENS.director || planner===LAB_TOKENS.planner)) throw new Error("Set operator keys for non-loopback access.");
  const server = api(ledger,{tokens:{director,planner},files:"dist/web"});
  const port = Number(process.env.PORT ?? 8771);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid HTTP port.");
  server.listen(port,host,()=>console.log(`CueLedger listening on port ${port}`));
  const stop = () => server.close(()=>{ledger.close()});
  process.once("SIGTERM",stop);
  process.once("SIGINT",stop);
}
