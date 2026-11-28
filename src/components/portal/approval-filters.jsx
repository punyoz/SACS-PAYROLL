"use client";

import * as React from "react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DatePicker } from "@/components/portal/date-picker";
import { useUrlParam } from "@/components/portal/use-url-param";
import { fetchJson } from "@/lib/portal/api";
import { EMPLOYMENT_STATUS_OPTIONS } from "@/lib/employees/classification";
import { branchOptions, isArchivedBranch } from "@/lib/branches/archived";
import { FILTER_BAR, FilterSelect } from "@/components/portal/filter-bar";

/*
 * Filters for every approval list (Part F, 2026-11-22): search by name or ID;
 * type (with counts), status, branch, category (Teaching / Non-Teaching),
 * employment status and a date range; sort by date filed or date requested.
 * Every choice is kept in the address (prefix_q, prefix_type, …), so a refresh
 * or a shared link opens the same view.
 *
 *   get: { name, code?, type?, status?, filed?, requested?, branch?, employeeId? }   accessors per row
 *   The category and employment status come from the employee list (HR), read once.
 */

const ALL = "all";
const SORTS = { filed_desc: "Newest filed", filed_asc: "Oldest filed", req_asc: "Soonest date", req_desc: "Latest date" };
/*
 * The one filter-bar layout (2026-11-24): ONE search box (the table's own is hidden, data-owns-search), then
 * type · branch · category · status · From–To · sort. Every control 40 px high with the same corners; on a
 * narrow screen an even 2-column grid (the search spans the row; an odd last control widens, never alone);
 * from xl one row on one baseline.
 */
// The one filter-bar layout (src/components/portal/filter-bar.jsx, 2026-11-24).
const BAR = FILTER_BAR;
const CELL = "";
let employeeIndex = null;
let branchList = null;
/** The branch-dropdown choice that lists archived branches too (2026-11-24); it filters nothing by itself. */
const SHOW_ARCHIVED = "__archived";

function useBranchList(enabled) {
  const [list, setList] = React.useState(branchList || []);
  React.useEffect(() => {
    if (!enabled || branchList) return undefined;
    let live = true;
    fetchJson("/api/admin/branches?include_archived=1").then((d) => { branchList = d.branches || []; if (live) setList(branchList); }).catch(() => {});
    return () => { live = false; };
  }, [enabled]);
  return list;
}

function useEmployeeIndex(enabled) {
  const [index, setIndex] = React.useState(employeeIndex);
  React.useEffect(() => {
    if (!enabled || employeeIndex) return;
    let live = true;
    fetchJson("/api/hr/employees")
      .then((d) => { employeeIndex = new Map((d.employees || []).map((e) => [String(e.id), e])); if (live) setIndex(employeeIndex); })
      .catch(() => { if (live) setIndex(new Map()); });
    return () => { live = false; };
  }, [enabled]);
  return index;
}

const day = (v) => String(v || "").slice(0, 10);

export function useApprovalFilters(rows, { prefix, get, typeLabel = "Type", statuses = null, people = true }) {
  const branches = useBranchList(Boolean(get.branch));
  const [q, setQ] = useUrlParam(`${prefix}_q`, "");
  const [type, setType] = useUrlParam(`${prefix}_type`, ALL);
  const [status, setStatus] = useUrlParam(`${prefix}_status`, ALL);
  const [branch, setBranch] = useUrlParam(`${prefix}_branch`, ALL);
  const [cat, setCat] = useUrlParam(`${prefix}_cat`, ALL);
  const [emp, setEmp] = useUrlParam(`${prefix}_emp`, ALL);
  const [from, setFrom] = useUrlParam(`${prefix}_from`, "");
  const [to, setTo] = useUrlParam(`${prefix}_to`, "");
  const [sort, setSort] = useUrlParam(`${prefix}_sort`, "filed_desc");
  const index = useEmployeeIndex(people && Boolean(get.employeeId));
  const person = React.useCallback((r) => (get.employeeId && index ? index.get(String(get.employeeId(r))) : null), [get, index]);

  const list = React.useMemo(() => (Array.isArray(rows) ? rows : []), [rows]);
  const counts = React.useMemo(() => list.reduce((acc, r) => {
    const t = get.type ? get.type(r) || "Other" : null;
    if (t) acc[t] = (acc[t] || 0) + 1;
    return acc;
  }, {}), [list, get]);

  const filtered = React.useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = list.filter((r) => {
      if (needle && !`${get.name?.(r) || ""} ${get.code?.(r) || ""} ${get.details?.(r) || ""} ${get.type?.(r) || ""}`.toLowerCase().includes(needle)) return false;
      if (type !== ALL && get.type && (get.type(r) || "Other") !== type) return false;
      if (status !== ALL && get.status && String(get.status(r)) !== status) return false;
      if (branch !== ALL && branch !== SHOW_ARCHIVED && get.branch && String(get.branch(r) || "") !== branch) return false;
      const p = person(r);
      if (cat !== ALL && String(p?.employee_type || "Teaching").toLowerCase() !== cat) return false;
      if (emp !== ALL && String(p?.employment_status || "") !== emp) return false;
      const requested = day(get.requested?.(r) || get.filed?.(r));
      if (from && requested && requested < from) return false;
      if (to && requested && requested > to) return false;
      return true;
    });
    const key = sort.startsWith("req") ? (r) => day(get.requested?.(r)) : (r) => String(get.filed?.(r) || "");
    const factor = sort.endsWith("asc") ? 1 : -1;
    return [...out].sort((a, b) => factor * key(a).localeCompare(key(b)));
  }, [list, q, type, status, branch, cat, emp, from, to, sort, get, person]);

  const toolbar = (
    <div className={BAR} data-slot="filter-bar" data-testid={`${prefix}-filters`} data-owns-search="true">
      <Input type="search" data-filter="search" aria-label="Search name, ID or details" className="rounded-md" placeholder="Search name, ID or details…" value={q} onChange={(e) => setQ(e.target.value)} />
      {get.type ? (
        <Select value={type} onValueChange={setType}>
          <SelectTrigger aria-label={typeLabel} className={CELL}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All types ({list.length})</SelectItem>
            {Object.entries(counts).map(([t, n]) => <SelectItem key={t} value={t}>{t} ({n})</SelectItem>)}
          </SelectContent>
        </Select>
      ) : null}
      {get.status && statuses ? (
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger aria-label="Status" className={CELL}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value={ALL}>Any status</SelectItem>{Object.entries(statuses).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
        </Select>
      ) : null}
      {get.branch && branches.length > 1 ? (
        <FilterSelect value={branch} onValueChange={setBranch} label="Branch" options={[
          { value: ALL, label: "All branches" },
          ...branchOptions(branches, { showArchived: branch === SHOW_ARCHIVED || branches.some((b) => isArchivedBranch(b) && String(b.id) === branch) })
            .map((b) => ({ value: String(b.id), label: `${b.name}${isArchivedBranch(b) ? " (archived)" : ""}` })),
          ...(branches.some(isArchivedBranch) ? [{ value: SHOW_ARCHIVED, label: "All branches + archived" }] : []),
        ]} />
      ) : null}
      {get.employeeId && people ? (
        <>
          <Select value={cat} onValueChange={setCat}>
            <SelectTrigger aria-label="Category" className={CELL}><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value={ALL}>Any category</SelectItem><SelectItem value="teaching">Teaching</SelectItem><SelectItem value="non-teaching">Non-Teaching</SelectItem></SelectContent>
          </Select>
          <Select value={emp} onValueChange={setEmp}>
            <SelectTrigger aria-label="Employment status" className={CELL}><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value={ALL}>Any status</SelectItem>{EMPLOYMENT_STATUS_OPTIONS.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
          </Select>
        </>
      ) : null}
      {get.requested || get.filed ? (
        <>
          <div data-filter="date"><DatePicker aria-label="From" value={from} max={to || undefined} onChange={setFrom} placeholder="From" /></div>
          <div data-filter="date"><DatePicker aria-label="To" value={to} min={from || undefined} onChange={setTo} placeholder="To" /></div>
        </>
      ) : null}
      <Select value={sort} onValueChange={setSort}>
        <SelectTrigger aria-label="Sort" className={CELL}><SelectValue /></SelectTrigger>
        <SelectContent>{Object.entries(SORTS).filter(([k]) => (k.startsWith("req") ? Boolean(get.requested) : Boolean(get.filed))).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
  return { rows: filtered, toolbar, counts };
}
