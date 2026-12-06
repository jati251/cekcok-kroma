#!/usr/bin/env node
/**
 * Merges one or more `manifest-fragment-*.json` files produced by
 * `stage-artifacts.mjs` into a single Tauri v2 updater JSON manifest
 * (`kroma-latest.json` for MinIO or `latest.json` for GitHub Releases).
 *
 * When `--existing <path>` is passed, existing platform entries not present in
 * the incoming fragments are preserved (preventing single-OS local deploys from
 * wiping out other OSes).
 */
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[name] = true;
    } else {
      args[name] = next;
      i++;
    }
  }
  return args;
}

function findFragments(dir) {
  if (!fs.existsSync(dir)) return [];
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...findFragments(full));
    } else if (
      entry.isFile() &&
      entry.name.startsWith("manifest-fragment") &&
      entry.name.endsWith(".json")
    ) {
      found.push(full);
    }
  }
  return found.sort();
}

function main() {
  const args = parseArgs(process.argv);
  const fragmentsDir = path.resolve(args.fragments || "release-staging");
  const baseUrl = String(args["base-url"] || "").replace(/\/+$/, "");
  const outputPath = path.resolve(args.output || "kroma-latest.json");
  const version = args.version;
  const existingPath = args.existing ? path.resolve(args.existing) : null;
  const pubDate = args["pub-date"] || new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const notes =
    args.notes ||
    `Cekcok Kroma v${version} cross-platform update for macOS & Windows.`;

  if (!baseUrl || !version) {
    console.error(
      "Usage: node scripts/release/merge-manifest.mjs --fragments <dir> --base-url <url> --output <file> --version <semver> [--existing <file>] [--notes <text>] [--pub-date <iso>]"
    );
    process.exit(1);
  }

  let existing = {};
  if (existingPath && fs.existsSync(existingPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(existingPath, "utf8"));
    } catch {
      existing = {};
    }
  }

  const mergedPlatforms =
    existing && typeof existing.platforms === "object" && existing.platforms !== null
      ? { ...existing.platforms }
      : {};

  const fragmentPaths = findFragments(fragmentsDir);
  let mergedCount = 0;

  for (const fragPath of fragmentPaths) {
    const frag = JSON.parse(fs.readFileSync(fragPath, "utf8"));
    if (!frag.platforms || typeof frag.platforms !== "object") continue;

    for (const [tauriKey, info] of Object.entries(frag.platforms)) {
      if (!info || !info.filename || !info.signature) continue;
      mergedPlatforms[tauriKey] = {
        signature: String(info.signature).trim(),
        url: `${baseUrl}/${encodeURIComponent(info.filename)}`,
      };
      mergedCount++;
    }
  }

  // Sort keys deterministically for clean diffs and inspection
  const sortedPlatforms = {};
  for (const key of Object.keys(mergedPlatforms).sort()) {
    sortedPlatforms[key] = mergedPlatforms[key];
  }

  const manifest = {
    version,
    notes,
    pub_date: pubDate,
    platforms: sortedPlatforms,
  };

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(
    `Merged ${mergedCount} platform entry/entries from ${fragmentPaths.length} fragment(s) into ${outputPath}`
  );
  console.log(`Active manifest platforms: ${Object.keys(sortedPlatforms).join(", ") || "(none)"}`);
}

main();
