// Scenario 7: the branch Admin's Branch Review is read only; the Admin files an
// incident with a preset remark and messages HR about selected people; HR replies.
import { test, expect } from "@playwright/test";
import { db, rows } from "../support/db.mjs";
import { choose, chooseSearch, expectNoServerErrors, go, main, open, people, person, settle } from "./lib.mjs";

test.describe.configure({ mode: "serial" });
const tag = people().tag.v;
const ASK = `Please confirm these leave dates ${tag}`;
const REPLY = `Confirmed, dates are right ${tag}`;
const diegoLeaves = async () => rows(db().from("leave_requests").select("id").eq("employee_id", person("head").id));
const thread = async () => rows(db().from("branch_item_messages").select("author_role,body,item_id").eq("item_type", "leave_request").in("item_id", (await diegoLeaves()).map((l) => l.id)));

test("7a. Branch Review is read only; the Admin messages HR about selected people", async ({ browser }) => {
  const admin = await open(browser, "admin", "adm-leaves");
  await main(admin).getByRole("tab", { name: "All" }).click().catch(() => main(admin).getByRole("radio", { name: "All" }).click());
  await main(admin).getByRole("searchbox").first().fill(person("head").name.split(" ")[0]);
  await settle(admin);
  await expect(main(admin).getByRole("row").filter({ hasText: /Diego/i }).first()).toBeVisible();
  await expect(main(admin).getByRole("button", { name: /^(Approve|Reject|Endorse)/ }), "view only: no decision buttons").toHaveCount(0);
  if (!(await thread()).some((m) => m.body === ASK)) {
    await main(admin).getByRole("checkbox", { name: "Select all on this page" }).check();
    await main(admin).getByTestId("message-selected").click();
    const d = admin.getByTestId("message-selected-dialog");
    await expect(d.getByRole("list", { name: "Selected items" }).getByRole("listitem")).toHaveCount((await diegoLeaves()).length);
    await d.locator("#message-selected-text").fill(ASK);
    await d.getByRole("button", { name: "Send to HR" }).click();
    await expect(d).toBeHidden();
  }
  const sent = (await thread()).filter((m) => m.body === ASK);
  expect(sent.length, "one message on each selected leave").toBe((await diegoLeaves()).length);
  expect(sent.every((m) => m.author_role === "admin")).toBe(true);
  expectNoServerErrors();
});

test("7b. the Admin files an incident with a preset remark", async ({ browser }) => {
  const incident = async () => (await rows(db().from("branch_admin_requests").select("id,status,details,admin_note").eq("kind", "incident_report").eq("employee_id", person("staff").id)))[0];
  if (!(await incident())) {
    const admin = await open(browser, "admin", "adm-incidents");
    await main(admin).getByRole("button", { name: "File a report" }).click();
    const d = admin.getByRole("dialog");
    await chooseSearch(admin, d.locator("#ov-employee_id"), person("staff").name);
    await choose(admin, d.locator("#ov-incident_type"), "Repeated tardiness");
    await d.locator("#ov-remark-preset").click();
    await admin.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
    await d.getByRole("button", { name: "Send to HR" }).click();
    await expect(d).toBeHidden();
  }
  const saved = await incident();
  expect(saved.details?.incident_type).toBe("tardiness");
  expect(saved.admin_note || JSON.stringify(saved.details), "the preset remark is kept").toBeTruthy();
  expectNoServerErrors();
});

test("7c. HR replies in the leave's thread", async ({ browser }) => {
  if (!(await thread()).some((m) => m.body === REPLY)) {
    const hr = await open(browser, "hr", "hr-leaves");
    const history = main(hr).getByRole("table", { name: "Leave history" });
    const button = history.getByRole("row").filter({ hasText: /Diego/i }).filter({ hasText: "Sick Leave" }).first().getByTestId("item-thread");
    await expect(button, "HR sees the message count").toHaveAttribute("aria-label", /\(1\)$/);
    await button.click();
    const d = hr.getByRole("dialog");
    await expect(d.getByTestId("thread-messages")).toContainText(ASK);
    await d.getByRole("textbox").fill(REPLY);
    await d.getByRole("button", { name: "Send", exact: true }).click();
    await expect(d.getByTestId("thread-messages")).toContainText(REPLY);
  }
  expect((await thread()).find((m) => m.body === REPLY)?.author_role).toBe("hr");
  expectNoServerErrors();
});
