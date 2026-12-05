import {readdir,readFile,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";

const files=(await readdir("dist/web",{recursive:true,withFileTypes:true}))
  .filter(file=>file.isFile()&&file.name!=="sw.js")
  .map(file=>file.parentPath.replace(/^dist\/web/,".")+"/"+file.name).sort();
const hash=createHash("sha256");
for (const file of files) hash.update(await readFile("dist/web/"+file.slice(2)));
const version="cueledger-"+hash.digest("hex").slice(0,12);
await writeFile("dist/web/sw.js",`
const cacheName=${JSON.stringify(version)}
const assets=${JSON.stringify(files)}
self.addEventListener("install",event=>event.waitUntil(caches.open(cacheName).then(c=>c.addAll(assets)).then(()=>self.skipWaiting())))
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(
  keys.filter(key=>key.startsWith("cueledger-")&&key!==cacheName).map(key=>caches.delete(key))
)).then(()=>self.clients.claim())))
self.addEventListener("fetch",event=>{
  const url=new URL(event.request.url)
  const scope=new URL(self.registration.scope)
  if(event.request.method!=="GET"||url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname))return
  if(event.request.mode==="navigate"){
    event.respondWith(fetch(event.request).catch(()=>caches.open(cacheName).then(c=>c.match("./index.html"))))
    return
  }
  if(assets.includes("./"+url.pathname.slice(scope.pathname.length))){
    event.respondWith(caches.open(cacheName).then(c=>c.match(url.pathname)).then(hit=>hit||fetch(event.request)))
  }
})
`);
await writeFile("dist/web/.nojekyll","");
