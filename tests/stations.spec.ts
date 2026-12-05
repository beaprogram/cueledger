import {expect,test} from "@playwright/test";

test("a saved offline draft survives reload and needs explicit conflict resolution",async ({context,page})=>{
  await page.goto("/");
  const planner=await context.newPage();
  await planner.goto("/?station=second");
  await planner.getByRole("button",{name:"Go offline"}).click();
  await planner.getByRole("textbox",{name:"Cue note"}).fill("Draft from backstage");
  await planner.getByRole("button",{name:"Save note"}).click();
  await expect(planner.getByText("1 queued · 0 to review")).toBeVisible();
  await page.getByRole("textbox",{name:"Cue note"}).fill("Confirmed by control room");
  await page.getByRole("button",{name:"Save note"}).click();
  await expect(page.getByText("Revision 1")).toBeVisible();
  await planner.reload();
  await expect(planner.getByText("1 queued · 0 to review")).toBeVisible();
  await expect(planner.getByRole("button",{name:"Reconnect"})).toBeEnabled();
  await planner.getByRole("button",{name:"Reconnect"}).click();
  await expect(planner.getByText("Saved draft · Draft from backstage")).toBeVisible();
  await expect(planner.getByText("Current note · Confirmed by control room")).toBeVisible();
  await planner.getByRole("button",{name:"Reapply draft"}).click();
  await expect(page.getByRole("textbox",{name:"Cue note"})).toHaveValue("Draft from backstage");
  await expect(planner.getByText("0 queued · 0 to review")).toBeVisible();
});

test("two independent browsers observe one live cue over HTTP",async ({browser,page})=>{
  await page.goto("/?mode=server");
  const other=await browser.newContext();
  try {
    const remote=await other.newPage();
    await remote.goto("/?mode=server");
    await remote.getByRole("button",{name:"Go offline"}).click();
    await expect(remote.getByRole("button",{name:"Take live"})).toBeDisabled();
    await page.getByRole("button",{name:"Take live"}).click();
    await expect(page.getByText("ON AIR")).toBeVisible();
    await remote.getByRole("button",{name:"Reconnect"}).click();
    await expect(remote.getByText("ON AIR")).toBeVisible();
    await remote.getByRole("button",{name:"Complete cue"}).click();
    await expect(page.getByText("No live cue")).toBeVisible();
    await expect(page.getByText("1 of 6 finished")).toBeVisible();
  } finally {await other.close()}
});

test("the built browser rehearsal reloads without a network at mobile width",async ({context,page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto("/");
  await expect(page.getByRole("button",{name:"Go offline"})).toBeEnabled();
  await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading",{name:"Running order"})).toBeVisible();
  const fits=await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
  expect(fits).toBe(true);
});
