import { Copy, QrCode, X } from "lucide-react";
import { useMemo } from "react";
import { encode } from "uqr";
import type { TailscaleStatus } from "../lib/types";

interface MobileQrModalProps {
  open: boolean;
  tailscale: TailscaleStatus | null;
  t: (key: string) => string;
  onClose: () => void;
  onCopyUrl: (url: string) => void;
}

export function pickBestMobileUrl(tailscale: TailscaleStatus | null): {
  url: string | null;
  kind: "funnel" | "tailnet" | "lan" | null;
} {
  if (tailscale?.funnelActive && tailscale.funnelUrl) {
    return { url: tailscale.funnelUrl, kind: "funnel" };
  }
  if (tailscale?.tailnetUrl) {
    return { url: tailscale.tailnetUrl, kind: "tailnet" };
  }
  const lan = tailscale?.lanUrls?.[0];
  if (lan) {
    return { url: lan, kind: "lan" };
  }
  return { url: null, kind: null };
}

export function MobileQrModal({
  open,
  tailscale,
  t,
  onClose,
  onCopyUrl,
}: MobileQrModalProps) {
  const { url, kind } = pickBestMobileUrl(tailscale);

  const qr = useMemo(() => {
    if (!open || !url) return null;
    const encoded = encode(url, { ecc: "M", border: 2 });
    const parts: string[] = [];
    for (let y = 0; y < encoded.size; y++) {
      const row = encoded.data[y];
      if (!row) continue;
      for (let x = 0; x < encoded.size; x++) {
        if (row[x]) parts.push(`M${x} ${y}h1v1h-1z`);
      }
    }
    return { size: encoded.size, path: parts.join("") };
  }, [open, url]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mobile-qr-title"
      onClick={onClose}
    >
      <div
        className="editorial-card w-full max-w-sm p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
            <h2 id="mobile-qr-title" className="font-display text-xl text-white">
              {t("mobile.qrTitle")}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.cancel")}
            className="rounded-lg p-1.5 text-[var(--dim)] transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2 text-xs text-[var(--dim)]">
          {kind === "funnel"
            ? t("mobile.qrHintFunnel")
            : kind === "tailnet"
              ? t("mobile.qrHintTailnet")
              : t("mobile.qrHintLan")}
        </p>

        {qr && url ? (
          <div className="mt-4 flex flex-col items-center">
            <div className="rounded-2xl bg-white p-3 shadow-lg">
              <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                className="h-52 w-52"
                role="img"
                aria-label={url}
              >
                <rect width={qr.size} height={qr.size} fill="#ffffff" />
                <path d={qr.path} fill="#101010" />
              </svg>
            </div>

            <div className="mt-4 flex w-full items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
              <code className="min-w-0 flex-1 truncate text-xs text-white">{url}</code>
              <button
                type="button"
                onClick={() => onCopyUrl(url)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-bold text-[var(--accent-contrast)] transition hover:bg-[var(--accent-deep)]"
              >
                <Copy className="h-3.5 w-3.5" />
                {t("plays.copy")}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4 text-center text-xs text-[var(--dim)]">
            {t("mobile.qrUnavailable")}
          </div>
        )}
      </div>
    </div>
  );
}
