import {defineConfig} from "@playwright/test";

export default defineConfig({
  testDir:"tests",
  testMatch:"**/*.spec.ts",
  use:{baseURL:"http://127.0.0.1:8773",browserName:"chromium",trace:"retain-on-failure"},
  webServer:{
    command:"PORT=8773 CUELEDGER_DB=:memory: npm start",
    url:"http://127.0.0.1:8773/healthz",
  },
});
