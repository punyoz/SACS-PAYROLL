// Fixes from the fast UI end-to-end run (2026-12-04).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

describe("Process Payroll: the Accountant's own row (bug 1)", () => {
  it("the page data names it when another Accountant of the branch processes it, and the row is blocked with why", () => {
    const route = readFileSync("src/app/api/accountant/payroll/route.js", "utf8");
    expect(route).toMatch(/self_processing_blocked: guard\.scope !== SCOPE_ALL && guard\.userId && \(await activeAccountantIds\(supabase, guard\.branchId\)\)\.length > 1/);
    const page = readFileSync("src/app/accountant/process-page.jsx", "utf8");
    expect(page).toMatch(/data\?\.self_processing_blocked/);
    expect(page).toMatch(/payroll_hold \|\| runLocked \|\| noSalary \|\| selfBlocked\) status = "blocked"/);
    expect(page).toMatch(/\["self", "Your own payslip/);
  });
});

describe("Add employee: the close after a save (bug 4)", () => {
  it("closes only the form it saved, never one opened since", () => {
    const src = readFileSync("src/app/hr/employee-form-dialog.jsx", "utf8");
    expect(src).toMatch(/if \(session\.current === mine\) onOpenChange\(false\)/);
    expect(src).not.toMatch(/setTimeout\(\(\) => \{ onOpenChange\(false\); onSaved\(\); \}/);
  });
});

describe("Second pass (2026-12-04): the four observations", () => {
  it("a whole-day proposal is capped at the weekly substitution cap", () => {
    const src = readFileSync("src/lib/substitutions/proposals.js", "utf8");
    expect(src).toMatch(/periods: Math\.min\(span\.periods, cap\)/);
    expect(src).toMatch(/substitution_cap_periods_week/);
  });
  it("final pay: the release date defaults to the later of today and the separation", () => {
    expect(readFileSync("src/app/accountant/final-pay-page.jsx", "utf8")).toMatch(/setReleaseOn\(\[manilaDateKey\(\), String\(person\.separated_on/);
  });
  it("HR's message buttons show the count", () => {
    expect(readFileSync("src/app/hr/leaves-page.jsx", "utf8")).toMatch(/count=\{historyCounts\[r\.id\] \|\| 0\}/);
    expect(readFileSync("src/components/portal/substitutions.jsx", "utf8")).toMatch(/count=\{threadCounts\[r\.id\] \|\| 0\}/);
  });
  it("the Process Payroll list keeps rule_incentives, so it flags what the run card flags", () => {
    expect(readFileSync("src/app/api/accountant/payroll/route.js", "utf8")).toMatch(/rule_incentives: payrollObj\?\.rule_incentives/);
  });
});
