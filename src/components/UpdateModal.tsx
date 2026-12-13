import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  DownloadCloud,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEditorStore } from "../stores/useEditorStore";
import { isTauriEnv } from "../engine/mediaLoader";
import {
  AppUpdateInfo,
  checkForAppUpdate,
  downloadAndInstallUpdate,
  getCachedUpdateInfo,
  relaunchApp,
} from "../services/updaterService";

type UpdateState =
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "up_to_date"
  | "error";

const CURRENT_VERSION = __APP_VERSION__;
const RELEASES_URL = "https://github.com/jati251/cekcok-kroma/releases";

function getPlatformLabel(): string {
  if (typeof navigator === "undefined") return "Desktop";
  const ua = navigator.userAgent;
  if (/Mac/i.test(ua)) return "macOS";
  if (/Win/i.test(ua)) return "Windows";
  if (/Linux/i.test(ua)) return "Linux";
  return "Desktop";
}

export function UpdateModal() {
  const isOpen = useEditorStore((s) => s.isUpdateOpen);
  const setOpen = useEditorStore((s) => s.setUpdateOpen);

  const cached = getCachedUpdateInfo();
  const [status, setStatus] = useState<UpdateState>(() =>
    cached?.available ? "available" : "checking"
  );
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(() =>
    cached?.available ? cached : null
  );
  const [errorMessage, setErrorMessage] = useState("");
  const [downloadProgress, setDownloadProgress] = useState({ downloaded: 0, total: 0 });
  const statusRef = useRef<UpdateState>(status);
  statusRef.current = status;

  const runCheck = useCallback((isCancelled?: () => boolean) => {
    setStatus("checking");
    setErrorMessage("");
    checkForAppUpdate(CURRENT_VERSION)
      .then((info) => {
        if (isCancelled?.()) return;
        setUpdateInfo(info);
        setStatus(info.available ? "available" : "up_to_date");
      })
      .catch((err: unknown) => {
        if (isCancelled?.()) return;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(
          msg.includes("404") || msg.includes("NoSuchKey") || msg.includes("not found")
            ? "No update manifest has been published to the release server yet."
            : msg
        );
        setStatus("error");
      });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const latestCached = getCachedUpdateInfo();
    if (latestCached?.available) {
      setUpdateInfo(latestCached);
      setStatus("available");
    } else {
      runCheck(() => cancelled);
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && statusRef.current !== "downloading") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey);
    };
  }, [isOpen, setOpen, runCheck]);

  if (!isOpen) return null;

  const handleStartDownload = async () => {
    setStatus("downloading");
    setDownloadProgress({ downloaded: 0, total: 0 });
    try {
      await downloadAndInstallUpdate((downloaded, total) => {
        setDownloadProgress({ downloaded, total });
      });
      setStatus("ready");
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Error downloading update package.");
      setStatus("error");
    }
  };

  const handleOpenReleases = () => {
    if (isTauriEnv()) {
      openUrl(RELEASES_URL).catch(() => window.open(RELEASES_URL, "_blank"));
    } else {
      window.open(RELEASES_URL, "_blank");
    }
  };

  const percent =
    downloadProgress.total > 0
      ? Math.min(100, Math.round((downloadProgress.downloaded / downloadProgress.total) * 100))
      : 0;
  const downloadedMb = (downloadProgress.downloaded / (1024 * 1024)).toFixed(1);
  const totalMb = (downloadProgress.total / (1024 * 1024)).toFixed(1);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => {
        if (status !== "downloading") setOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Software Update"
        className="w-full max-w-[400px] bg-[var(--panel-bg)] border border-[var(--panel-border-strong)] rounded-lg shadow-2xl overflow-hidden text-[var(--foreground)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="h-10 px-3.5 flex items-center justify-between border-b border-[var(--panel-border)] bg-[var(--panel-header)]">
          <div className="flex items-center gap-2">
            <ArrowUpCircle size={13} className="text-[var(--accent-hover)]" aria-hidden="true" />
            <h2 className="text-[12px] font-semibold text-zinc-100">Software Update</h2>
          </div>
          {status !== "downloading" && (
            <button
              type="button"
              aria-label="Close update dialog"
              onClick={() => setOpen(false)}
              className="w-6 h-6 flex items-center justify-center text-zinc-400 hover:text-white rounded-[4px] hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-5 flex flex-col items-center text-center space-y-4">
          {status === "checking" && (
            <div className="py-5 flex flex-col items-center gap-2.5">
              <RefreshCw
                size={26}
                className="text-[var(--accent-hover)] animate-spin"
                aria-hidden="true"
              />
              <div className="text-[12.5px] font-medium text-zinc-100">
                Checking for updates…
              </div>
              <div className="text-[10.5px] text-zinc-500 font-mono">
                Current: v{CURRENT_VERSION}
              </div>
            </div>
          )}

          {status === "up_to_date" && (
            <div className="py-1 flex flex-col items-center gap-3 w-full">
              <CheckCircle2 size={30} className="text-emerald-400" aria-hidden="true" />
              <div>
                <div className="text-[12.5px] font-semibold text-zinc-100">
                  Cekcok Kroma is up to date
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  v{CURRENT_VERSION} is the latest available version.
                </div>
              </div>
              <div className="w-full bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] p-2.5 text-left text-[11px] space-y-1">
                <div className="flex justify-between text-zinc-400">
                  <span>Version</span>
                  <span className="text-zinc-200 font-mono">v{CURRENT_VERSION}</span>
                </div>
                <div className="flex justify-between text-zinc-400">
                  <span>Platform</span>
                  <span className="text-zinc-200">{getPlatformLabel()}</span>
                </div>
                <div className="flex justify-between text-zinc-400">
                  <span>Channel</span>
                  <span className="text-emerald-400 font-medium">Stable</span>
                </div>
              </div>
              <div className="flex gap-2 w-full pt-1">
                <button
                  type="button"
                  onClick={() => runCheck()}
                  className="flex-1 h-8 bg-[var(--panel-elevated)] hover:bg-white/[0.09] border border-[var(--panel-border)] rounded-[5px] text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RefreshCw size={11.5} aria-hidden="true" />
                  <span>Check Again</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="flex-1 h-8 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          )}

          {status === "available" && updateInfo && (
            <div className="py-1 flex flex-col items-center gap-3 w-full">
              <DownloadCloud
                size={28}
                className="text-[var(--accent-hover)]"
                aria-hidden="true"
              />
              <div>
                <div className="text-[12.5px] font-semibold text-zinc-100">
                  Update Available
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  Cekcok Kroma v{updateInfo.version} is ready to install.
                </div>
              </div>
              <div className="w-full bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] p-2.5 text-[11px] flex items-center justify-between">
                <div className="text-left">
                  <div className="text-[9.5px] uppercase text-zinc-500">Current</div>
                  <div className="font-mono text-zinc-200">v{updateInfo.currentVersion}</div>
                </div>
                <ArrowRight size={14} className="text-[var(--accent-hover)]" aria-hidden="true" />
                <div className="text-right">
                  <div className="text-[9.5px] uppercase text-emerald-400 font-semibold">New</div>
                  <div className="font-mono text-emerald-400 font-medium">
                    v{updateInfo.version}
                  </div>
                </div>
              </div>
              {updateInfo.body && (
                <div className="w-full bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] p-2.5 text-[10.5px] text-zinc-300 max-h-28 overflow-y-auto whitespace-pre-wrap text-left">
                  {updateInfo.body}
                </div>
              )}
              <div className="flex gap-2 w-full">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="flex-1 h-8 border border-[var(--panel-border)] bg-[var(--panel-elevated)] hover:bg-white/[0.09] rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer"
                >
                  Later
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartDownload()}
                  className="flex-1 h-8 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer"
                >
                  Install Update
                </button>
              </div>
            </div>
          )}

          {status === "downloading" && (
            <div className="py-4 flex flex-col items-center gap-3 w-full">
              <DownloadCloud
                size={26}
                className="text-[var(--accent-hover)] animate-pulse"
                aria-hidden="true"
              />
              <div className="w-full space-y-1.5">
                <div className="flex justify-between text-[11px] font-medium">
                  <span className="text-zinc-200">Downloading update…</span>
                  <span className="font-mono text-[var(--accent-hover)]">{percent}%</span>
                </div>
                <div className="w-full h-1.5 bg-[var(--panel-input)] rounded-full overflow-hidden border border-[var(--panel-border)]">
                  <div
                    className="h-full bg-[var(--accent)] transition-all duration-150"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="flex justify-between text-[10px] text-zinc-500 font-mono">
                  <span>
                    {downloadProgress.total > 0 ? `${downloadedMb} / ${totalMb} MB` : "Starting…"}
                  </span>
                  <span>Verifying signature</span>
                </div>
              </div>
            </div>
          )}

          {status === "ready" && (
            <div className="py-2 flex flex-col items-center gap-3 w-full">
              <ShieldCheck size={30} className="text-emerald-400" aria-hidden="true" />
              <div>
                <div className="text-[12.5px] font-semibold text-zinc-100">Ready to Restart</div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  Update downloaded and verified.
                </div>
              </div>
              <button
                type="button"
                onClick={() => void relaunchApp()}
                className="w-full h-8 bg-emerald-600 hover:bg-emerald-500 text-white rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer"
              >
                Restart &amp; Apply Update
              </button>
            </div>
          )}

          {status === "error" && (
            <div className="py-1 flex flex-col items-center gap-3 w-full">
              <AlertCircle size={26} className="text-amber-400" aria-hidden="true" />
              <div className="w-full bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] p-2.5 text-[10.5px] text-zinc-300 text-left font-mono max-h-24 overflow-y-auto">
                {errorMessage}
              </div>
              <div className="flex gap-2 w-full">
                <button
                  type="button"
                  onClick={() => runCheck()}
                  className="flex-1 h-8 border border-[var(--panel-border)] bg-[var(--panel-elevated)] hover:bg-white/[0.09] rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={handleOpenReleases}
                  className="flex-1 h-8 bg-[var(--panel-elevated)] hover:bg-white/[0.09] border border-[var(--panel-border)] rounded-[5px] text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <ExternalLink size={11.5} aria-hidden="true" />
                  <span>Releases</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
