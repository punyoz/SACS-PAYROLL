// Alignment audit (2026-12-06): every page of every role, read from the sidebar
// (and each module's tabs), at desktop / tablet / phone widths. LOCAL copy only.
//   npx playwright test -c playwright.align.config.mjs
// Writes test-results/align/report.json and a screenshot of every page with a finding.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "@playwright/test";
import { open, settle } from "../fast/lib.mjs";

const OUT = join(process.cwd(), "test-results", "align", process.env.ALIGN_TAG || "run");
mkdirSync(OUT, { recursive: true });
const ROLES = [["sa", "/super-admin"], ["hr", "/hr"], ["admin", "/admin"], ["acct", "/accountant"], ["staff", "/employee"]];
const WIDTHS = (process.env.ALIGN_WIDTHS || "1366,1024,390").split(",").map(Number);
const report = [];

// In the page: the findings for what is on screen now.
function audit() {
  const out = [];
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.textContent || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
  const root = document.querySelector("#portal-main");
  if (!root) return out;
  // 1. The page never scrolls sideways.
  const sw = document.documentElement.scrollWidth, iw = window.innerWidth;
  if (sw > iw + 1) out.push({ kind: "page-overflow-x", detail: `${sw} > ${iw}` });
  // 2. Filter tabs cut off (they scroll inside instead of showing every tab).
  for (const t of root.querySelectorAll("[data-slot=filter-tabs] > div")) {
    if (vis(t) && t.scrollWidth > t.clientWidth + 2) out.push({ kind: "tabs-cut-off", detail: `${name(t.querySelector("[role=tablist]") || t)}: ${t.scrollWidth} > ${t.clientWidth}` });
  }
  // 3. Controls on the same visual line whose middles differ by 2-14 px (meant to line up, but do not).
  const controls = [...root.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=file]), [data-slot=select-trigger], [data-slot=popover-trigger], [role=combobox], [role=tablist], a[data-slot=button], button[data-slot=button]")]
    .filter((el) => vis(el) && !el.closest("table, [role=dialog], [data-slot=table-container] tbody"));
  const boxes = controls.map((el) => ({ el, r: el.getBoundingClientRect() }));
  const seen = new Set();
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i], b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const overlap = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (overlap < Math.min(a.r.height, b.r.height) * 0.5) continue; // not the same line
      const gapX = Math.max(a.r.left, b.r.left) - Math.min(a.r.right, b.r.right);
      if (gapX > 48) continue; // far apart on the line: not one group
      const dy = Math.abs((a.r.top + a.r.height / 2) - (b.r.top + b.r.height / 2));
      const dh = Math.abs(a.r.height - b.r.height);
      if (dy >= 2 || dh >= 3) {
        const key = `${Math.round(a.r.top)}:${name(a.el)}|${name(b.el)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: dy >= 2 ? "off-line" : "height-mismatch", detail: `"${name(a.el)}" (${Math.round(a.r.height)}px @${Math.round(a.r.top)}) vs "${name(b.el)}" (${Math.round(b.r.height)}px @${Math.round(b.r.top)}) dy=${dy.toFixed(1)}` });
      }
    }
  }
  // 4. A toolbar whose search box is not on the same line as anything next to it (centred between two lines).
  for (const bar of root.querySelectorAll("[data-slot=table-toolbar], [data-slot=filter-bar]")) {
    const search = bar.querySelector("[data-filter=search] input");
    if (!search || !vis(search)) continue;
    const s = search.getBoundingClientRect();
    const others = [...bar.querySelectorAll("[data-slot=select-trigger], [role=tablist], button[data-slot=button], [data-slot=popover-trigger]")].filter(vis).map((e) => e.getBoundingClientRect());
    const besideIt = others.filter((r) => r.left >= s.right - 1 && r.left - s.right < 48);
    for (const r of besideIt) {
      const dy = Math.abs((r.top + r.height / 2) - (s.top + s.height / 2));
      if (dy >= 2) { out.push({ kind: "search-off-line", detail: `search middle ${Math.round(s.top + s.height / 2)} vs neighbour ${Math.round(r.top + r.height / 2)}` }); break; }
    }
  }
  return out;
}

async function pageIds(page) {
  return page.evaluate(() => {
    const ids = new Set();
    for (const b of document.querySelectorAll('[data-sidebar="menu-button"][data-tabs]')) for (const id of b.getAttribute("data-tabs").split(/\s+/)) if (id) ids.add(id);
    for (const a of document.querySelectorAll('[data-sidebar="menu-button"][href*="page="]')) ids.add(new URL(a.href).searchParams.get("page"));
    return [...ids];
  });
}

for (const [key, portal] of ROLES) {
  test(`${key}: every page`, async ({ browser }) => {
    test.setTimeout(30 * 60 * 1000);
    const page = await open(browser, key);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(portal);
    await page.locator("#portal-main").waitFor();
    // Open every collapsed nav group so every entry is in the DOM.
    for (const h of await page.locator('[data-nav-group] button[aria-expanded="false"]').all()) await h.click().catch(() => {});
    const ids = await pageIds(page);
    console.log(`${key}: ${ids.length} pages`);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 500 ? 844 : 768 });
      for (const id of ids) {
        await page.goto(`${portal}?page=${id}`);
        await page.locator("#portal-main").waitFor().catch(() => {});
        await settle(page);
        await page.waitForTimeout(400);
        const findings = await page.evaluate(audit);
        if (findings.length) {
          const file = `${key}-${id}-${width}.png`;
          await page.screenshot({ path: join(OUT, file), fullPage: true }).catch(() => {});
          report.push({ role: key, page: id, width, file, findings });
        }
      }
    }
    await page.context().close();
    writeFileSync(join(OUT, `report-${key}.json`), JSON.stringify(report.filter((r) => r.role === key), null, 2));
  });
}
