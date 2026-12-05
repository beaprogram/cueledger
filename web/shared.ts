const cloud=import.meta.env.VITE_CUELEDGER_API_ORIGIN ?? "https://cueledger-demo-api.onrender.com";
const storageKey="cueledger-shared-rehearsal";
const capability=/^[\w-]{32}$/;

export type Shared = {id:string; token:string; invite?:string; expires:number; role:"director"|"planner"};

export function loadShared():Shared|null {
  if (!cloudAvailable) return null;
  const fragment=new URLSearchParams(location.hash.slice(1)).get("planner");
  if (fragment) {
    const [id,token,expiry]=fragment.split(".");
    if (id && token && expiry && capability.test(id) && capability.test(token) && Number(expiry)>Date.now()) {
      const shared:Shared={id,token,expires:Number(expiry),role:"planner"};
      sessionStorage.setItem(storageKey,JSON.stringify(shared));
      history.replaceState(null,"",location.pathname+location.search);
      return shared;
    }
  }
  try {
    const cached=JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as Shared|null;
    return cached && cached.expires>Date.now() ? cached : null;
  } catch {return null;}
}

export const cloudAvailable=location.origin==="https://beaprogram.github.io" || Boolean(import.meta.env.VITE_CUELEDGER_API_ORIGIN);
export const cloudOrigin=cloud;
export async function startShared():Promise<Shared> {
  const response=await fetch(cloud+"/v1/rehearsals",{method:"POST",signal:AbortSignal.timeout(95_000)});
  if (!response.ok) throw new Error("The hosted rehearsal is unavailable. You can keep using the browser rehearsal.");
  const {id,director,planner,expires}=await response.json() as {id:string;director:string;planner:string;expires:number};
  const invite=new URL(location.pathname,location.origin);
  invite.hash="planner="+[id,planner,expires].join(".");
  const shared:Shared={id,token:director,invite:invite.href,expires,role:"director"};
  sessionStorage.setItem(storageKey,JSON.stringify(shared));
  return shared;
}

export function forgetShared() {sessionStorage.removeItem(storageKey);}
