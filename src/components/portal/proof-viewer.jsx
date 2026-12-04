"use client";

import * as React from "react";
import { DownloadIcon, PaperclipIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePortalSession } from "@/components/portal/session";
import { fetchJson } from "@/lib/portal/api";

/*
 * A leave request's proof document (openProofDocument, public/legacy/js/
 * app.js). Only the shapes a proof can legitimately take are opened: a
 * base64 data URL of a PDF / PNG / JPEG, an https:// link, or a same-origin
 * path. The URL is only ever set through element properties, never markup.
 */

const DATA_URL = /^data:(application\/pdf|image\/png|image\/jpeg);base64,[A-Za-z0-9+/]+={0,2}$/i;

function classify(url) {
  const dataMatch = DATA_URL.exec(url);
  const isDataUrl = Boolean(dataMatch);
  const ok = isDataUrl || /^https:\/\//i.test(url) || (url.startsWith("/") && !url.startsWith("//"));
  if (!ok) return null;
  const mime = isDataUrl ? dataMatch[1].toLowerCase() : "";
  const isImage = isDataUrl ? mime.startsWith("image/") : /\.(png|jpe?g|gif|webp|bmp)$/i.test(url);
  const isPdf = (isDataUrl && mime === "application/pdf") || /\.pdf$/i.test(url);
  return { isImage, isPdf, isDataUrl };
}

export function useProofViewer() {
  const { notify } = usePortalSession();
  const [url, setUrl] = React.useState(null);
  // 2026-11-24: a proof fetched from the server opens the viewer at once (loading); a file that arrives
  // after the viewer was closed is dropped, so the dialog never pops up by itself later.
  const [loading, setLoading] = React.useState(false);
  const ticket = React.useRef(0);

  const show = React.useCallback((proofUrl) => {
    const value = String(proofUrl || "").trim();
    if (!value) { notify("No proof document", "No proof document attached to this request.", "error"); return false; }
    if (!classify(value)) { notify("Cannot open proof", "This proof document cannot be opened.", "error"); return false; }
    setUrl(value);
    return true;
  }, [notify]);

  /** open(url) or open(promise of a url): the promise form shows the viewer while it loads. */
  const open = React.useCallback((proofUrl) => {
    const mine = ++ticket.current;
    if (proofUrl && typeof proofUrl.then === "function") {
      setUrl(null);
      setLoading(true);
      Promise.resolve(proofUrl).then((value) => {
        if (ticket.current !== mine) return; // closed (or another proof opened) meanwhile
        setLoading(false);
        show(value);
      }, (error) => {
        if (ticket.current !== mine) return;
        setLoading(false);
        notify("Cannot open proof", error?.message || "The proof document could not be loaded.", "error");
      });
      return;
    }
    setLoading(false);
    show(proofUrl);
  }, [show, notify]);

  const close = React.useCallback(() => { ticket.current += 1; setUrl(null); setLoading(false); }, []);
  const kind = url ? classify(url) : null;

  const viewer = (
    <Dialog open={Boolean(url) || loading} onOpenChange={(isOpen) => { if (!isOpen) close(); }}>
      <DialogContent className="flex h-[90dvh] max-w-[min(1000px,calc(100%-2rem))] flex-col gap-3 sm:max-w-[min(1000px,calc(100%-2rem))]">
        <DialogHeader className="flex-row items-center justify-between gap-3 pr-8">
          <div>
            <DialogTitle>Proof document</DialogTitle>
            <DialogDescription className="sr-only">The file attached to this leave request.</DialogDescription>
          </div>
          {url ? (
            <Button asChild variant="outline" size="sm">
              <a href={url} download="proof-document"><DownloadIcon aria-hidden="true" />Download</a>
            </Button>
          ) : null}
        </DialogHeader>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-lg border bg-muted/40">
          {kind?.isImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt="Proof document" className="max-h-full max-w-full rounded-md object-contain" />
          ) : kind && (kind.isPdf || kind.isDataUrl) ? (
            <iframe src={url} title="Proof document" className="h-full w-full border-0" />
          ) : url ? (
            <div className="space-y-3 p-8 text-center">
              <PaperclipIcon className="mx-auto size-10 text-muted-foreground" aria-hidden="true" />
              <p>This file type cannot be previewed inline.</p>
              <Button asChild variant="outline"><a href={url} download>Download the file</a></Button>
            </div>
          ) : loading ? (
            <p className="p-8 text-sm text-muted-foreground" role="status">Loading the proof…</p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );

  return [viewer, open];
}

/**
 * A stored request's proof files (2026-12-04: one or more per request): one "View proof"
 * button, or "Proof 1", "Proof 2", … when there are several. Each file is fetched from
 * GET /api/hr/leave-requests/proof only when clicked (HR, the Super Admin, the filer).
 */
export function ProofLinks({ type = "leave", id, count = 1, size = "sm" }) {
  const [viewer, open] = useProofViewer();
  const n = Math.max(1, Number(count) || 1);
  const load = (i) => open(fetchJson(`/api/hr/leave-requests/proof?type=${type}&id=${encodeURIComponent(id)}&n=${i}`).then((d) => d.proof_url));
  return (
    <span className="inline-flex flex-wrap gap-1.5" data-testid="proof-links">
      {Array.from({ length: n }, (_, i) => (
        <Button key={i} type="button" variant="outline" size={size} onClick={() => load(i)}>
          <PaperclipIcon aria-hidden="true" />{n === 1 ? "View proof" : `Proof ${i + 1}`}
        </Button>
      ))}
      {viewer}
    </span>
  );
}
