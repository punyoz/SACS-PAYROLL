// Scenario 6: the Accountant files a honorarium and a cash advance within the
// limit (one month's salary) for Nora; HR approves both; the Accountant files
// two items by mistake, selects all and removes them.
import { test, expect } from "@playwright/test";
import { pickDate } from "../support/flow.mjs";
import { db, rows } from "../support/db.mjs";
import { choose, chooseSearch, expectNoServerErrors, go, hrDecidesAdjustments, main, manilaDay, open, people, person, settle } from "./lib.mjs";

test.describe.configure({ mode: "serial" });
const tag = people().tag.v;
const HON = `Seminar speaker ${tag}`;
const OOPS = `Filed by mistake ${tag}`;
const items = async (description) => rows(db().from("payroll_monthly_incentives").select("id,kind,amount,approval_status,archived").eq("employee_id", person("staff").id).like("description", `${description}%`));
const loans = async () => rows(db().from("payroll_loans").select("id,principal,status,approval_status").eq("employee_id", person("staff").id));

async function fileItem(page, { kind, amount, description }) {
  await chooseSearch(page, main(page).locator("#ac-item-employee"), person("staff").name);
  await choose(page, main(page).locator("#ac-item-kind"), new RegExp(`^${kind}`));
  await pickDate(page, main(page).locator("#ac-item-date"), manilaDay(0));
  await main(page).locator("#ac-item-amount").fill(String(amount));
  await main(page).locator("#ac-item-description").fill(description);
  await main(page).getByRole("button", { name: "Send for HR approval →" }).click();
  await expect.poll(async () => (await items(description)).length).toBeGreaterThan(0);
}

test("6a. Accountant files a honorarium and a cash advance within the limit; HR approves both", async ({ browser }) => {
  const acct = await open(browser, "acct", "ac-incentives");
  if (!(await items(HON)).length) await fileItem(acct, { kind: "Honorarium", amount: 1500, description: HON });
  if (!(await loans()).length) {
    await go(acct, "/accountant", "ac-loans");
    await chooseSearch(acct, main(acct).locator("#ac-ln-employee"), person("staff").name);
    await expect(main(acct).getByTestId("loan-limit-summary")).toBeVisible();
    await pickDate(acct, main(acct).locator("#ac-ln-granted"), manilaDay(0));
    await main(acct).locator("#ac-ln-principal").fill("10000");
    await main(acct).locator("#ac-ln-payrolls").fill("4");
    await main(acct).locator("#ac-ln-description").fill(`Tuition ${tag}`);
    await main(acct).getByRole("button", { name: "Add cash advance →" }).click();
    await expect.poll(async () => (await loans()).length).toBe(1);
  }
  const hr = await open(browser, "hr");
  await hrDecidesAdjustments(hr, { who: person("staff").name });
  const [hon] = await items(HON);
  expect(hon.approval_status).toBe("approved");
  const [loan] = await loans();
  expect(Number(loan.principal)).toBe(10000);
  expect(loan.approval_status || loan.status).toMatch(/approved|active/);
  expectNoServerErrors();
});

test("6b. two items filed by mistake: select all, Remove", async ({ browser }) => {
  const acct = await open(browser, "acct", "ac-incentives");
  if ((await items(OOPS)).filter((i) => !i.archived).length < 2) {
    await fileItem(acct, { kind: "Incentive", amount: 100, description: `${OOPS} one` });
    await fileItem(acct, { kind: "Incentive", amount: 200, description: `${OOPS} two` });
  }
  await go(acct, "/accountant", "ac-incentives");
  await main(acct).getByRole("searchbox").first().fill(OOPS);
  await settle(acct);
  await main(acct).getByRole("checkbox", { name: "Select all on this page" }).check();
  await main(acct).getByTestId("remove-selected").click();
  await acct.getByRole("alertdialog").getByRole("button", { name: "Remove selected" }).click();
  await expect.poll(async () => (await items(OOPS)).filter((i) => !i.archived).length).toBe(0);
  expect((await items(HON))[0].archived, "the approved honorarium stays").toBe(false);
  expectNoServerErrors();
});
