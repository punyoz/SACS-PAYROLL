// UI alignment (2026-12-06): the shared toolbar, filter tabs and dropdown fields line up on every page.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("UI alignment 2026-12-06", () => {
  it("the toolbar's tools join the search box's row (no separate box that wraps inside itself)", () => {
    expect(read("src/components/portal/table-toolbar.jsx")).toMatch(/data-slot="table-toolbar-tools" className="[^"]*sm:contents/);
  });
  it("filter tabs sit on their own first line and are 40 px like the controls beside them", () => {
    expect(read("src/components/portal/filter-bar.jsx")).toContain("sm:[&_[data-slot=filter-tabs]]:order-first sm:[&_[data-slot=filter-tabs]]:basis-full");
    const tabs = read("src/components/portal/filter-tabs.jsx");
    expect(tabs).toContain("md:group-data-[orientation=horizontal]/tabs:h-10");
    expect(tabs).not.toContain("tabs:h-9");
  });
  it("a dropdown field is as tall as a text field (the hidden native select no longer adds a gap)", () => {
    expect(read("src/styles/ui.css")).toMatch(/\[data-slot="select-trigger"\]:has\(\+ select\[aria-hidden="true"\]:last-child\) \{\s*margin-block-end: 0;/);
  });
  it("Refresh beside filter tabs is 40 px; Payroll Reports' Showing matches Pay period", () => {
    for (const p of ["src/app/admin/endorsement-pages.jsx", "src/components/portal/branch-requests-review.jsx", "src/components/portal/adjustment-approvals.jsx"]) {
      expect(read(p), p).toMatch(/size="sm" className="h-10" onClick=\{(view\.)?load\}/);
    }
    expect(read("src/app/accountant/reports-page.jsx")).toContain('<HistorySelect className="w-full" size="default" />');
  });
});
