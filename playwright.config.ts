import {defineConfig} from "@playwright/test";

const port=Number(process.env.CUELEDGER_E2E_PORT ?? 18773);
const root="http://127.0.0.1:"+port;
export default defineConfig({
  testDir:"tests",
  testMatch:"**/*.spec.ts",
  use:{baseURL:root,browserName:"chromium",trace:"retain-on-failure"},
  webServer:{
    command:`PORT=${port} CUELEDGER_DB=:memory: npm start`,
    url:root+"/healthz",
  },
});
