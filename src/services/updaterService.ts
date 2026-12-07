import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { isTauriEnv } from "../engine/mediaLoader";

export interface AppUpdateInfo {
  available: boolean;
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  rawUpdate?: Update | null;
}

let activeUpdateInstance: Update | null = null;
let cachedUpdateInfo: AppUpdateInfo | null = null;

export function getCachedUpdateInfo(): AppUpdateInfo | null {
  return cachedUpdateInfo;
}

export async function checkForAppUpdate(
  currentVersion: string = __APP_VERSION__
): Promise<AppUpdateInfo> {
  if (!isTauriEnv()) {
    const info: AppUpdateInfo = {
      available: false,
      currentVersion,
      version: currentVersion,
      date: new Date().toISOString().split("T")[0],
      body: "You are running Cekcok Kroma in web preview mode.",
      rawUpdate: null,
    };
    cachedUpdateInfo = info;
    return info;
  }

  try {
    const update = await check();

    if (update && update.available) {
      activeUpdateInstance = update;
      const info: AppUpdateInfo = {
        available: true,
        currentVersion: update.currentVersion,
        version: update.version,
        date: update.date,
        body: update.body || "Performance improvements, bug fixes, and stability updates.",
        rawUpdate: update,
      };
      cachedUpdateInfo = info;
      return info;
    }

    activeUpdateInstance = null;
    const info: AppUpdateInfo = {
      available: false,
      currentVersion,
      version: currentVersion,
      date: new Date().toISOString().split("T")[0],
      body: `Cekcok Kroma v${currentVersion} is up to date.`,
      rawUpdate: null,
    };
    cachedUpdateInfo = info;
    return info;
  } catch (err: unknown) {
    const errStr = String(err).toLowerCase();
    if (
      errStr.includes("valid release json") ||
      errStr.includes("404") ||
      errStr.includes("nosuchkey") ||
      errStr.includes("not found")
    ) {
      activeUpdateInstance = null;
      const info: AppUpdateInfo = {
        available: false,
        currentVersion,
        version: currentVersion,
        date: new Date().toISOString().split("T")[0],
        body: `Cekcok Kroma v${currentVersion} is up to date.`,
        rawUpdate: null,
      };
      cachedUpdateInfo = info;
      return info;
    }

    throw err;
  }
}

export async function downloadAndInstallUpdate(
  onProgress?: (downloadedBytes: number, totalBytes: number) => void
): Promise<void> {
  if (!isTauriEnv()) {
    let downloaded = 0;
    const total = 24 * 1024 * 1024;
    while (downloaded < total) {
      downloaded += 4 * 1024 * 1024;
      onProgress?.(Math.min(downloaded, total), total);
      await new Promise((res) => setTimeout(res, 120));
    }
    return;
  }

  if (!activeUpdateInstance) {
    throw new Error("No pending update package available to download.");
  }

  let totalBytes = 0;
  let downloadedBytes = 0;

  await activeUpdateInstance.downloadAndInstall((event) => {
    switch (event.event) {
      case "Started":
        totalBytes = event.data.contentLength || 0;
        downloadedBytes = 0;
        onProgress?.(0, totalBytes);
        break;
      case "Progress":
        downloadedBytes += event.data.chunkLength;
        onProgress?.(downloadedBytes, totalBytes);
        break;
      case "Finished":
        onProgress?.(totalBytes, totalBytes);
        break;
    }
  });
}

export async function relaunchApp(): Promise<void> {
  if (!isTauriEnv()) {
    window.location.reload();
    return;
  }

  try {
    await relaunch();
  } catch {
    window.location.reload();
  }
}
