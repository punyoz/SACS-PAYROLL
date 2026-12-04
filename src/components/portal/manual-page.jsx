"use client";

import * as React from "react";
import { BookOpenIcon, DownloadIcon, ExternalLinkIcon, Loader2Icon, PrinterIcon, UploadIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DatePicker } from "@/components/portal/date-picker";
import { StatusBadge } from "@/components/portal/status-badge";
import { usePortalSession } from "@/components/portal/session";
import { fetchJson, jsonBody } from "@/lib/portal/api";
import { dateLabel } from "@/lib/portal/payroll-preview";
import { manilaDateKey } from "@/lib/payroll/periods";
import { followPortalLink, portalHref } from "@/lib/portal/navigate";

const API = "/api/documents/manual";
const mb = (n) => `${(Number(n) / 1048576).toFixed(1)} MB`;

/** The manual's versions and the chosen one's signed URLs (GET /api/documents/manual). */
function useManual(refreshKey) {
  const [state, setState] = React.useState({ loading: true, error: "", data: null });
  const [version, setVersion] = React.useState(null);
  const load = React.useCallback(async (id) => {
    setState((s) => ({ ...s, loading: true, error: "" }));
    try {
      const data = await fetchJson(id ? `${API}?version=${encodeURIComponent(id)}` : API);
      setState({ loading: false, error: "", data });
    } catch (e) {
      setState({ loading: false, error: e.message, data: null });
    }
  }, []);
  React.useEffect(() => { load(version); }, [load, version, refreshKey]);
  return { ...state, version, setVersion, reload: () => load(version) };
}

/**
 * The PDF inside the page (2026-12-04): fetched from its 5-minute signed URL into a blob, shown by the
 * browser's own PDF viewer (pages, zoom, search). Phones get "Open PDF" (inline PDFs do not render there).
 */
function PdfViewer({ urls, title }) {
  const [blobUrl, setBlobUrl] = React.useState("");
  const [failed, setFailed] = React.useState(false);
  const frame = React.useRef(null);
  React.useEffect(() => {
    if (!urls?.view) return undefined;
    let alive = true;
    let made = "";
    setBlobUrl("");
    setFailed(false);
    fetch(urls.view).then((r) => (r.ok ? r.blob() : Promise.reject(new Error("load")))).then((b) => {
      if (!alive) return;
      made = URL.createObjectURL(new Blob([b], { type: "application/pdf" }));
      setBlobUrl(made);
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [urls?.view]);

  const open = () => window.open(blobUrl || urls.view, "_blank", "noopener");
  const print = () => {
    try { frame.current?.contentWindow?.focus(); frame.current?.contentWindow?.print(); } catch { open(); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm"><a href={urls.download} data-testid="manual-download"><DownloadIcon aria-hidden="true" />Download</a></Button>
        <Button variant="outline" size="sm" onClick={print} disabled={!blobUrl} className="hidden md:inline-flex"><PrinterIcon aria-hidden="true" />Print</Button>
        <Button variant="outline" size="sm" onClick={open} data-testid="manual-open"><ExternalLinkIcon aria-hidden="true" />Open PDF</Button>
      </div>
      {failed ? (
        <Alert><AlertDescription>The manual could not be shown here. Use Open PDF or Download.</AlertDescription></Alert>
      ) : (
        <div className="hidden h-[75vh] min-h-[480px] overflow-hidden rounded-lg border bg-muted/40 md:block">
          {blobUrl ? <iframe ref={frame} src={blobUrl} title={title} className="h-full w-full border-0" data-testid="manual-frame" />
            : <p className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground" role="status"><Loader2Icon className="size-4 animate-spin" aria-hidden="true" />Loading the manual…</p>}
        </div>
      )}
      <p className="text-xs text-muted-foreground md:hidden">On a phone, use Open PDF to read the manual with your phone&apos;s PDF viewer.</p>
    </div>
  );
}

function VersionList({ versions, chosenId, onView }) {
  if (!versions.length) return null;
  return (
    <ul className="divide-y rounded-md border text-sm" data-testid="manual-versions">
      {versions.map((v) => (
        <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
          <span className="min-w-0">
            <span className="font-medium">{v.version_label}</span>
            <span className="text-muted-foreground"> · effective {dateLabel(v.effective_on)} · uploaded {dateLabel(String(v.uploaded_at).slice(0, 10))}{v.uploaded_by_name ? ` by ${v.uploaded_by_name}` : ""} · {mb(v.size_bytes)}</span>
            {v.note ? <span className="block text-xs text-muted-foreground">{v.note}</span> : null}
          </span>
          <span className="flex items-center gap-2">
            {v.current ? <StatusBadge tone="success" dot={false}>Current</StatusBadge> : null}
            <Button size="sm" variant={v.id === chosenId ? "secondary" : "outline"} onClick={() => onView(v.current ? null : v.id)} disabled={v.id === chosenId}>
              {v.id === chosenId ? "Showing" : "View"}
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** My Account → Administrative Manual (every role). */
export function ManualPage({ refreshKey }) {
  const m = useManual(refreshKey);
  const chosen = m.data?.chosen;
  return (
    <Card className="min-w-0 shadow-xs" data-testid="manual-page">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><BookOpenIcon className="size-5 text-gold-text" aria-hidden="true" />Administrative and Employee Manual</CardTitle>
        <CardDescription data-testid="manual-version">
          {chosen ? <>Version <strong>{chosen.version_label}</strong> · effective {dateLabel(chosen.effective_on)}{chosen.current ? "" : " (an earlier version)"}</> : "Shepherd Angels Christian School of Antipolo Inc."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {m.error ? <Alert variant="destructive"><AlertDescription>{m.error}</AlertDescription></Alert> : null}
        {m.loading && !m.data ? <p className="text-sm text-muted-foreground" role="status">Loading…</p> : null}
        {m.data && !chosen ? <p className="text-sm text-muted-foreground">The manual has not been uploaded yet.</p> : null}
        {chosen && m.data.urls ? <PdfViewer urls={m.data.urls} title={`Administrative Manual ${chosen.version_label}`} /> : null}
        {m.data?.versions?.length > 1 ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Earlier versions ({m.data.versions.length - 1})</summary>
            <div className="mt-2"><VersionList versions={m.data.versions} chosenId={chosen?.id} onView={m.setVersion} /></div>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Super Admin → System → Documents: upload a new version (label, effective date); every version stays. */
export function DocumentsPage({ refreshKey }) {
  const { notify } = usePortalSession();
  const m = useManual(refreshKey);
  const [form, setForm] = React.useState({ file: null, version_label: "", effective_on: manilaDateKey(), note: "" });
  const [fileKey, setFileKey] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  async function upload(event) {
    event.preventDefault();
    setError("");
    const file = form.file;
    if (!file || !/\.pdf$/i.test(file.name) || (file.type && file.type !== "application/pdf")) { setError("Choose the manual as a PDF file."); return; }
    if (file.size > 20 * 1024 * 1024) { setError("The PDF must be under 20 MB."); return; }
    if (!form.version_label.trim()) { setError("Give the version label, e.g. \"SY 2026-2027\"."); return; }
    setBusy(true);
    try {
      const prep = await fetchJson(API, jsonBody("POST", { action: "prepare", file_name: file.name, size: file.size }));
      const put = await fetch(prep.upload_url, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: file });
      if (!put.ok) throw new Error("The file could not be uploaded. Try again.");
      await fetchJson(API, jsonBody("POST", { action: "register", path: prep.path, version_label: form.version_label, effective_on: form.effective_on, note: form.note, file_name: file.name }));
      notify?.("Manual uploaded", `${form.version_label}, effective ${dateLabel(form.effective_on)}. Earlier versions are kept.`, "success");
      setForm({ file: null, version_label: "", effective_on: manilaDateKey(), note: "" });
      setFileKey((k) => k + 1);
      m.setVersion(null);
      await m.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6" data-testid="documents-page">
      <Card className="min-w-0 shadow-xs">
        <CardHeader>
          <CardTitle>Administrative Manual</CardTitle>
          <CardDescription>Every role reads it under My Account → Administrative Manual. Upload a new version with its label and effective date; earlier versions are kept and stay viewable. The file is private: it opens only for signed-in users.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={upload} className="grid gap-4 sm:grid-cols-2" noValidate>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="doc-file">PDF file</Label>
              <Input key={fileKey} id="doc-file" type="file" accept="application/pdf,.pdf" onChange={(e) => set("file", e.target.files?.[0] || null)} className="file:mr-3 file:text-primary" />
              <p className="text-xs text-muted-foreground">PDF, under 20 MB.</p>
            </div>
            <div className="space-y-1.5"><Label htmlFor="doc-label">Version label</Label>
              <Input id="doc-label" maxLength={60} placeholder="e.g. SY 2026-2027" value={form.version_label} onChange={(e) => set("version_label", e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="doc-effective">Effective date</Label>
              <DatePicker id="doc-effective" value={form.effective_on} onChange={(v) => set("effective_on", v)} /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="doc-note">Note (optional)</Label>
              <Input id="doc-note" maxLength={300} placeholder="e.g. Board resolution 2026-04" value={form.note} onChange={(e) => set("note", e.target.value)} /></div>
            {error ? <p role="alert" className="text-sm text-destructive sm:col-span-2">{error}</p> : null}
            <div className="sm:col-span-2">
              <Button type="submit" disabled={busy}>{busy ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <UploadIcon aria-hidden="true" />}Upload new version</Button>
            </div>
          </form>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Versions</h3>
            {m.data?.versions?.length ? <VersionList versions={m.data.versions} chosenId={m.data.chosen?.id} onView={m.setVersion} />
              : <p className="text-sm text-muted-foreground">{m.loading ? "Loading…" : "No version uploaded yet."}</p>}
          </div>
        </CardContent>
      </Card>
      {m.data?.chosen && m.data.urls ? (
        <Card className="min-w-0 shadow-xs">
          <CardHeader>
            <CardTitle>{m.data.chosen.version_label}</CardTitle>
            <CardDescription>Effective {dateLabel(m.data.chosen.effective_on)}{m.data.chosen.current ? " · current version" : " · not the current version"}</CardDescription>
          </CardHeader>
          <CardContent><PdfViewer urls={m.data.urls} title={`Administrative Manual ${m.data.chosen.version_label}`} /></CardContent>
        </Card>
      ) : null}
    </div>
  );
}

const MANUAL_PAGE = { employee: "emp-manual", hr: "hr-manual", accountant: "ac-manual", admin: "adm-manual", super_admin: "sa-manual" };

/** A link to My Account → Administrative Manual in the signed-in role's portal. */
export function ManualLink({ children = "See the leave policy in the Administrative Manual", className }) {
  const { role } = usePortalSession();
  const page = MANUAL_PAGE[role];
  if (!page) return null;
  return (
    <a href={portalHref(page)} onClick={followPortalLink} data-testid="manual-link"
      className={className || "inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-2 hover:underline"}>
      <BookOpenIcon className="size-3.5" aria-hidden="true" />{children}
    </a>
  );
}
