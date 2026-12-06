#!/usr/bin/env node
/**
 * Cross-platform local MinIO deployment script for Cekcok Kroma.
 * Works identically on macOS (Apple Silicon / Intel) and Windows (x64).
 *
 * Supports either MinIO Client (`mc`) or AWS CLI (`aws s3`) automatically:
 *   - If MINIO_ENDPOINT + AWS_ACCESS_KEY_ID/MINIO_ACCESS_KEY are set -> uses `aws`
 *   - Otherwise -> uses `mc` with MINIO_ALIAS (default: `public-minio`)
 *
 * Preserves other OS entries already published in `kroma-latest.json`!
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version;

const MINIO_ALIAS = process.env.MINIO_ALIAS || "public-minio";
const MINIO_BUCKET = process.env.MINIO_BUCKET || "cekcok-releases";
const MINIO_PUBLIC_URL = (
  process.env.MINIO_PUBLIC_URL || "https://releases.cekcok.my.id/cekcok-releases"
).replace(/\/+$/, "");
const MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || "";
const SKIP_BUILD = process.argv.includes("--skip-build");

function detectHostPlatform() {
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "macos-arm64" : "macos-x64";
  }
  if (process.platform === "win32") {
    return "windows-x64";
  }
  throw new Error(`Unsupported host OS for MinIO release deploy: ${process.platform}`);
}

function run(cmd, args, opts = {}) {
  const isWin = process.platform === "win32";
  const resolved = isWin && (cmd === "pnpm" || cmd === "aws" || cmd === "mc") ? `${cmd}.cmd` : cmd;
  const res = spawnSync(resolved, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: isWin && !fs.existsSync(resolved),
    ...opts,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

function commandExists(cmd) {
  const checker = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(checker, [cmd], { stdio: "ignore" });
  return res.status === 0;
}

function loadSigningEnv() {
  const env = { ...process.env };
  let keyPath = env.TAURI_SIGNING_PRIVATE_KEY_PATH || "";
  if (!keyPath) {
    const defaultKey = path.resolve(ROOT, "../cekcok-draw/cekcok-draw.key");
    if (fs.existsSync(defaultKey)) keyPath = defaultKey;
  }

  if (!env.TAURI_SIGNING_PRIVATE_KEY && keyPath && fs.existsSync(keyPath)) {
    const keyContent = fs.readFileSync(keyPath, "utf8").trim();
    env.TAURI_SIGNING_PRIVATE_KEY = keyContent;
    env.TAURI_PRIVATE_KEY = keyContent;
    console.log(`Loaded signing key from ${keyPath}`);
  }
  if (env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD && !env.TAURI_KEY_PASSWORD) {
    env.TAURI_KEY_PASSWORD = env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
  }
  return env;
}

function chooseS3Backend() {
  const hasAwsCreds = Boolean(
    MINIO_ENDPOINT &&
      (process.env.AWS_ACCESS_KEY_ID || process.env.MINIO_ACCESS_KEY) &&
      (process.env.AWS_SECRET_ACCESS_KEY || process.env.MINIO_SECRET_KEY)
  );
  if (hasAwsCreds && commandExists("aws")) return "aws";
  if (commandExists("mc")) return "mc";
  if (commandExists("aws") && MINIO_ENDPOINT) return "aws";
  throw new Error(
    "Neither MinIO Client (`mc`) nor AWS CLI (`aws`) with MINIO_ENDPOINT was found in PATH."
  );
}

function buildAwsEnv() {
  return {
    ...process.env,
    AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || process.env.MINIO_ACCESS_KEY || "",
    AWS_SECRET_ACCESS_KEY:
      process.env.AWS_SECRET_ACCESS_KEY || process.env.MINIO_SECRET_KEY || "",
    AWS_DEFAULT_REGION: process.env.AWS_DEFAULT_REGION || "us-east-1",
    AWS_EC2_METADATA_DISABLED: "true",
  };
}

function downloadManifest(backend, destFile) {
  try {
    if (backend === "aws") {
      execFileSync(
        "aws",
        [
          "s3",
          "cp",
          `s3://${MINIO_BUCKET}/kroma-latest.json`,
          destFile,
          "--endpoint-url",
          MINIO_ENDPOINT,
        ],
        { env: buildAwsEnv(), stdio: "pipe" }
      );
    } else {
      execFileSync("mc", ["cp", `${MINIO_ALIAS}/${MINIO_BUCKET}/kroma-latest.json`, destFile], {
        stdio: "pipe",
      });
    }
    console.log("Fetched existing kroma-latest.json from MinIO (preserving other OS platforms).");
  } catch {
    fs.writeFileSync(destFile, "{}\n", "utf8");
    console.log("No existing kroma-latest.json found on MinIO; initializing new manifest.");
  }
}

function uploadFile(backend, localPath, remoteName, { isJson = false } = {}) {
  if (backend === "aws") {
    const args = [
      "s3",
      "cp",
      localPath,
      `s3://${MINIO_BUCKET}/${remoteName}`,
      "--endpoint-url",
      MINIO_ENDPOINT,
    ];
    if (isJson) {
      args.push(
        "--content-type",
        "application/json",
        "--cache-control",
        "no-cache, no-store, must-revalidate"
      );
    }
    run("aws", args, { env: buildAwsEnv() });
  } else {
    const args = ["cp"];
    if (isJson) {
      args.push(
        "--attr",
        "Content-Type=application/json;Cache-Control=no-cache, no-store, must-revalidate"
      );
    }
    args.push(localPath, `${MINIO_ALIAS}/${MINIO_BUCKET}/${remoteName}`);
    run("mc", args);
  }
}

function main() {
  const platformId = detectHostPlatform();
  const backend = chooseS3Backend();
  const buildEnv = loadSigningEnv();

  console.log(
    `\n=== Deploying Cekcok Kroma v${VERSION} (${platformId}) to MinIO via ${backend} ===\n`
  );

  if (!SKIP_BUILD) {
    console.log("Step 1: Building frontend...");
    run("pnpm", ["run", "build"], { env: buildEnv });

    console.log("Step 2: Building Tauri desktop bundle...");
    run("pnpm", ["tauri", "build"], { env: buildEnv });
  }

  const bundleDir = path.join(ROOT, "src-tauri", "target", "release", "bundle");
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "kroma-release-"));

  try {
    console.log("Step 3: Staging platform artifacts...");
    const stageArgs = [
      path.join(ROOT, "scripts", "release", "stage-artifacts.mjs"),
      "--bundle-dir",
      bundleDir,
      "--out-dir",
      stagingDir,
      "--platform",
      platformId,
      "--version",
      VERSION,
    ];
    if (buildEnv.TAURI_SIGNING_PRIVATE_KEY) {
      stageArgs.push("--require-signature");
    }
    run(process.execPath, stageArgs);

    console.log("Step 4: Uploading versioned & alias artifacts to MinIO...");
    for (const sub of ["versioned", "aliases"]) {
      const dir = path.join(stagingDir, sub);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        if (!fs.statSync(full).isFile()) continue;
        uploadFile(backend, full, name);
      }
    }

    console.log("Step 5: Merging & uploading kroma-latest.json...");
    const existingManifest = path.join(stagingDir, "existing-kroma-latest.json");
    const mergedManifest = path.join(stagingDir, "kroma-latest.json");
    downloadManifest(backend, existingManifest);

    run(process.execPath, [
      path.join(ROOT, "scripts", "release", "merge-manifest.mjs"),
      "--fragments",
      stagingDir,
      "--base-url",
      MINIO_PUBLIC_URL,
      "--output",
      mergedManifest,
      "--version",
      VERSION,
      "--existing",
      existingManifest,
    ]);

    uploadFile(backend, mergedManifest, "kroma-latest.json", { isJson: true });

    console.log(`\nSUCCESS! Cekcok Kroma v${VERSION} (${platformId}) deployed to MinIO.`);
    console.log(`Manifest URL: ${MINIO_PUBLIC_URL}/kroma-latest.json`);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

main();
