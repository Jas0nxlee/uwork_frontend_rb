/** Validate exact installer names and GitHub release digests before writing to WeCom Drive. */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export const FOLDER_PATH = "发布包/DSH内核版本";

export function checkSettings(env) {
  const keys = ["WECOM_CORP_ID", "WECOM_SECRET", "WECOM_PROXY_CONFIG", "WECOM_SPACE_ID"];
  const missing = keys.filter(key => !env[key]?.trim() || env[key].trim() === "REPLACE_BEFORE_SYNC");
  if (missing.length) throw new Error(`Configure Actions secrets: ${missing.join(", ")}`);
  if (env.WECOM_RELEASE_FOLDER !== FOLDER_PATH) throw new Error("Unexpected WECOM_RELEASE_FOLDER");
}

export function selectInstallers(release, tag) {
  if (!/^uwork-v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/u.test(tag)
      || release?.tag_name !== tag || release.draft !== false || !Array.isArray(release.assets)) {
    throw new Error("Expected a published UWork release with a matching tag");
  }
  const prefix = `uwork-next-${tag.slice("uwork-v".length)}-`;
  const targets = [["mac-arm64", "dmg"], ["win-x64", "exe"]];
  // Older two-platform releases remain eligible for an explicit re-sync.
  if (release.assets.some(asset => asset.name?.startsWith(prefix + "linux-x64"))) targets.push(["linux-x64", "AppImage"]);
  return targets.map(([target, extension]) => {
    const matches = release.assets.filter(asset =>
      [`${prefix}${target}-unsigned.${extension}`, `${prefix}${target}.${extension}`].includes(asset.name));
    const [asset] = matches;
    if (matches.length !== 1 || asset.state !== "uploaded" || !Number.isSafeInteger(asset.size) || asset.size <= 0
        || !/^sha256:[0-9a-f]{64}$/u.test(asset.digest)) throw new Error(`Missing, ambiguous or invalid installer for ${target}`);
    return asset;
  });
}

export async function validateDownloads(directory, assets) {
  for (const asset of assets) {
    const path = join(directory, asset.name);
    const file = await stat(path);
    if (!file.isFile() || file.size !== asset.size) throw new Error(`Installer size mismatch: ${asset.name}`);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    if (`sha256:${hash.digest("hex")}` !== asset.digest) throw new Error(`Installer digest mismatch: ${asset.name}`);
  }
}

if (import.meta.main) {
  if (process.argv[2] === "settings") checkSettings(process.env);
  else if (process.argv[2] === "files") {
    const release = JSON.parse(await readFile(process.env.RELEASE_JSON, "utf8"));
    for (const asset of selectInstallers(release, process.env.RELEASE_TAG)) console.log(asset.name);
  } else throw new Error("Expected settings or files");
}
