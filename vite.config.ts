import {defineConfig} from "vite";
export default defineConfig({
  root:"web",
  base:"./",
  build:{outDir:"../dist/web",emptyOutDir:true},
  server:{port:8772,strictPort:true,proxy:{"/v1":"http://127.0.0.1:8771","/healthz":"http://127.0.0.1:8771"}},
});
