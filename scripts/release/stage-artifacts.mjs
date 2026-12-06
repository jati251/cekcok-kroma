#!/usr/bin/env node
/**
 * Stages Tauri v2 build bundles for a single target platform into a normalized,
 * URL-safe directory layout alongside a `manifest-fragment.json` consumed by
 * `merge-manifest.mjs`.
 *
 * Supported `--platform` values:
 *   - macos-arm64  (darwin-aarch64)
 *   - macos-x64    (darwin-x86_64)
 *   - windows-x64  (windows-x86_64, windows-x86_64-nsis, windows-x86_64-msi)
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

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function copyInto(src, destDir, destName) {
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, destName);
  fs.copyFileSync(src, dest);
  return dest;
}

function readSignatureIfExists(artifactPath) {
  const sigPath = `${artifactPath}.sig`;
  if (!fs.existsSync(sigPath)) return null;
  const content = fs.readFileSync(sigPath, "utf8").trim();
  return content ? { sigPath, content } : null;
}

function stageArtifactWithAliases(src, versionedDir, aliasDir, versionedName, aliases = []) {
  copyInto(src, versionedDir, versionedName);
  for (const alias of aliases) {
    copyInto(src, aliasDir, alias);
  }
}

function main() {
  const args = parseArgs(process.argv);
  const bundleDir = path.resolve(args["bundle-dir"] || "src-tauri/target/release/bundle");
  const outDir = path.resolve(args["out-dir"] || "release-staging");
  const platform = args.platform;
  const version = args.version;
  const requireSignature = Boolean(args["require-signature"]);

  if (!platform || !version) {
    console.error(
      "Usage: node scripts/release/stage-artifacts.mjs --bundle-dir <dir> --out-dir <dir> --platform <macos-arm64|macos-x64|windows-x64> --version <semver> [--require-signature]"
    );
    process.exit(1);
  }

  if (!fs.existsSync(bundleDir)) {
    console.error(`Error: bundle directory does not exist: ${bundleDir}`);
    process.exit(1);
  }

  const versionedDir = path.join(outDir, "versioned");
  const aliasDir = path.join(outDir, "aliases");
  fs.mkdirSync(versionedDir, { recursive: true });
  fs.mkdirSync(aliasDir, { recursive: true });

  const allFiles = walkFiles(bundleDir);
  const fragment = {
    platform_id: platform,
    version,
    platforms: {},
    versioned_files: [],
    alias_files: [],
  };

  const trackVersioned = (name) => {
    if (!fragment.versioned_files.includes(name)) fragment.versioned_files.push(name);
  };
  const trackAlias = (name) => {
    if (!fragment.alias_files.includes(name)) fragment.alias_files.push(name);
  };

  if (platform === "macos-arm64" || platform === "macos-x64") {
    const tauriPlatform = platform === "macos-arm64" ? "darwin-aarch64" : "darwin-x86_64";
    const isArm64 = platform === "macos-arm64";

    const dmgFile = allFiles.find((f) => f.toLowerCase().endsWith(".dmg"));
    if (dmgFile) {
      const versionedDmg = `CekcokKroma-v${version}-${platform}.dmg`;
      const dmgAliases = isArm64
        ? [`CekcokKroma-${platform}.dmg`, "CekcokKroma-macos.dmg", "CekcokKroma.dmg"]
        : [`CekcokKroma-${platform}.dmg`];

      stageArtifactWithAliases(dmgFile, versionedDir, aliasDir, versionedDmg, dmgAliases);
      trackVersioned(versionedDmg);
      dmgAliases.forEach(trackAlias);
      console.log(`Staged DMG: ${path.basename(dmgFile)} -> ${versionedDmg}`);
    } else {
      console.warn(`Warning: No .dmg installer found in ${bundleDir}`);
    }

    const updaterFile = allFiles.find((f) => f.toLowerCase().endsWith(".app.tar.gz"));
    if (updaterFile) {
      const versionedUpdater = `CekcokKroma-v${version}-${platform}.app.tar.gz`;
      const updaterAliases = isArm64
        ? [`CekcokKroma-${platform}.app.tar.gz`, "CekcokKroma.app.tar.gz"]
        : [`CekcokKroma-${platform}.app.tar.gz`];

      stageArtifactWithAliases(
        updaterFile,
        versionedDir,
        aliasDir,
        versionedUpdater,
        updaterAliases
      );
      trackVersioned(versionedUpdater);
      updaterAliases.forEach(trackAlias);

      const sig = readSignatureIfExists(updaterFile);
      if (sig) {
        stageArtifactWithAliases(
          sig.sigPath,
          versionedDir,
          aliasDir,
          `${versionedUpdater}.sig`,
          updaterAliases.map((a) => `${a}.sig`)
        );
        trackVersioned(`${versionedUpdater}.sig`);
        updaterAliases.forEach((a) => trackAlias(`${a}.sig`));

        fragment.platforms[tauriPlatform] = {
          filename: versionedUpdater,
          signature: sig.content,
        };
        console.log(`Staged updater (${tauriPlatform}): ${versionedUpdater} + .sig`);
      } else if (requireSignature) {
        console.error(`Error: Missing .sig for ${updaterFile}`);
        process.exit(1);
      } else {
        console.warn(`Warning: Missing .sig for ${updaterFile} (unsigned build)`);
      }
    } else if (requireSignature) {
      console.error(`Error: Missing .app.tar.gz updater archive in ${bundleDir}`);
      process.exit(1);
    }
  } else if (platform === "windows-x64") {
    // Prefer NSIS installer (`*-setup.exe`) for default `windows-x86_64` & `windows-x86_64-nsis`
    const nsisExe = allFiles.find(
      (f) => f.toLowerCase().endsWith("-setup.exe") && !f.toLowerCase().endsWith(".sig")
    );
    const nsisZip = allFiles.find(
      (f) => f.toLowerCase().endsWith(".nsis.zip") && !f.toLowerCase().endsWith(".sig")
    );
    const msiFile = allFiles.find(
      (f) => f.toLowerCase().endsWith(".msi") && !f.toLowerCase().endsWith(".sig")
    );
    const msiZip = allFiles.find(
      (f) => f.toLowerCase().endsWith(".msi.zip") && !f.toLowerCase().endsWith(".sig")
    );

    if (nsisExe) {
      const versionedExe = `CekcokKroma-v${version}-windows-x64-setup.exe`;
      const exeAliases = [
        "CekcokKroma-windows-x64-setup.exe",
        "CekcokKroma-windows.exe",
        "CekcokKroma-setup.exe",
        "CekcokKroma.exe",
      ];
      stageArtifactWithAliases(nsisExe, versionedDir, aliasDir, versionedExe, exeAliases);
      trackVersioned(versionedExe);
      exeAliases.forEach(trackAlias);
      console.log(`Staged NSIS installer: ${path.basename(nsisExe)} -> ${versionedExe}`);

      const sig = readSignatureIfExists(nsisExe);
      if (sig) {
        stageArtifactWithAliases(
          sig.sigPath,
          versionedDir,
          aliasDir,
          `${versionedExe}.sig`,
          exeAliases.map((a) => `${a}.sig`)
        );
        trackVersioned(`${versionedExe}.sig`);
        exeAliases.forEach((a) => trackAlias(`${a}.sig`));

        fragment.platforms["windows-x86_64"] = {
          filename: versionedExe,
          signature: sig.content,
        };
        fragment.platforms["windows-x86_64-nsis"] = {
          filename: versionedExe,
          signature: sig.content,
        };
        console.log(`Staged NSIS updater signature -> windows-x86_64 & windows-x86_64-nsis`);
      }
    }

    // Fallback if v1Compatible `.nsis.zip` updater archive was produced instead of direct `.exe.sig`
    if (!fragment.platforms["windows-x86_64-nsis"] && nsisZip) {
      const versionedZip = `CekcokKroma-v${version}-windows-x64.nsis.zip`;
      const sig = readSignatureIfExists(nsisZip);
      if (sig) {
        copyInto(nsisZip, versionedDir, versionedZip);
        copyInto(sig.sigPath, versionedDir, `${versionedZip}.sig`);
        trackVersioned(versionedZip);
        trackVersioned(`${versionedZip}.sig`);
        fragment.platforms["windows-x86_64"] = {
          filename: versionedZip,
          signature: sig.content,
        };
        fragment.platforms["windows-x86_64-nsis"] = {
          filename: versionedZip,
          signature: sig.content,
        };
      }
    }

    if (msiFile) {
      const versionedMsi = `CekcokKroma-v${version}-windows-x64.msi`;
      const msiAliases = ["CekcokKroma-windows-x64.msi"];
      stageArtifactWithAliases(msiFile, versionedDir, aliasDir, versionedMsi, msiAliases);
      trackVersioned(versionedMsi);
      msiAliases.forEach(trackAlias);
      console.log(`Staged MSI installer: ${path.basename(msiFile)} -> ${versionedMsi}`);

      const sig = readSignatureIfExists(msiFile);
      if (sig) {
        stageArtifactWithAliases(
          sig.sigPath,
          versionedDir,
          aliasDir,
          `${versionedMsi}.sig`,
          msiAliases.map((a) => `${a}.sig`)
        );
        trackVersioned(`${versionedMsi}.sig`);
        msiAliases.forEach((a) => trackAlias(`${a}.sig`));

        fragment.platforms["windows-x86_64-msi"] = {
          filename: versionedMsi,
          signature: sig.content,
        };
        if (!fragment.platforms["windows-x86_64"]) {
          fragment.platforms["windows-x86_64"] = {
            filename: versionedMsi,
            signature: sig.content,
          };
        }
        console.log(`Staged MSI updater signature -> windows-x86_64-msi`);
      }
    }

    if (!fragment.platforms["windows-x86_64-msi"] && msiZip) {
      const versionedMsiZip = `CekcokKroma-v${version}-windows-x64.msi.zip`;
      const sig = readSignatureIfExists(msiZip);
      if (sig) {
        copyInto(msiZip, versionedDir, versionedMsiZip);
        copyInto(sig.sigPath, versionedDir, `${versionedMsiZip}.sig`);
        trackVersioned(versionedMsiZip);
        trackVersioned(`${versionedMsiZip}.sig`);
        fragment.platforms["windows-x86_64-msi"] = {
          filename: versionedMsiZip,
          signature: sig.content,
        };
      }
    }

    if (requireSignature && Object.keys(fragment.platforms).length === 0) {
      console.error(
        `Error: No signed Windows updater artifact found under ${bundleDir}. Files found:\n${allFiles.join("\n")}`
      );
      process.exit(1);
    }
  } else {
    console.error(`Error: Unsupported platform "${platform}".`);
    process.exit(1);
  }

  const fragmentPath = path.join(outDir, `manifest-fragment-${platform}.json`);
  fs.writeFileSync(fragmentPath, `${JSON.stringify(fragment, null, 2)}\n`, "utf8");
  console.log(`Wrote fragment: ${fragmentPath}`);
}

main();
