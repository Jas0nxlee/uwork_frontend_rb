import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkSettings, FOLDER_PATH, selectInstallers } from "./release.mjs";
import { syncRelease } from "./sync.mjs";

const version = "0.2.3-alpha.3.20261130.1";
const tag = `uwork-v${version}`;
const bytes = Buffer.from("fixture installer");
const hash = algorithm => createHash(algorithm).update(bytes).digest("hex");
const assets = ["mac-arm64-unsigned.dmg", "win-x64-unsigned.exe"].map(suffix => ({
  name: `uwork-next-${version}-${suffix}`, size: bytes.length, state: "uploaded", digest: `sha256:${hash("sha256")}`,
}));
const release = { tag_name: tag, draft: false, assets: [...assets, {name: "SHA256SUMS"}] };
const settings = {space: "s", folderPath: FOLDER_PATH, tag};

test("includes the exact Linux AppImage and rejects ambiguous or incomplete Linux assets", () => {
  const linux = { ...assets[0], name: "uwork-next-" + version + "-linux-x64-unsigned.AppImage" };
  assert.deepEqual(selectInstallers({ ...release, assets: [...assets, linux] }, tag), [...assets, linux]);
  for (const extra of [[linux, linux], [{ ...linux, size: 0 }], [{ ...linux, name: linux.name + ".sha256" }]]) {
    assert.throws(() => selectInstallers({ ...release, assets: [...assets, ...extra] }, tag), /linux-x64/);
  }
});

test("only selects both exact published installers and rejects ambiguous or incomplete releases", () => {
  assert.deepEqual(selectInstallers(release, tag), assets);
  for (const invalid of [{...release, draft: true}, {...release, tag_name: "other"},
    {...release, assets: assets.slice(1)}, {...release, assets: [...assets, assets[0]]}]) {
    assert.throws(() => selectInstallers(invalid, tag));
  }
  assert.throws(() => checkSettings({WECOM_SECRET: "REPLACE_BEFORE_SYNC"}), /WECOM_SECRET/);
});

test("inspects the exact space and rejects incorrect directory spelling before writing", async () => {
  const calls = [];
  const client = {request(op) {
    calls.push(op);
    if (op === "new_space_info") return {space_info: {spaceid: "s", space_name: "UWork 发布包"}};
    if (op === "file_list") return {errcode:0};
    throw Error("unexpected write");
  }};
  await syncRelease(client, settings, undefined, true);
  assert.deepEqual(calls, ["new_space_info", "file_list"]);
  await assert.rejects(syncRelease(client, {...settings, folderPath: "Uwork-Next发布包-DSH内核"}, undefined, true), /FOLDER/);
  await assert.rejects(syncRelease(client, {...settings, space: "other"}, undefined, true), /SPACE_ID/);
});

test("verifies both downloads before writing, recovers a lost response, and reuses only matching files", async t => {
  const dir = await mkdtemp(join(tmpdir(), "uwork-drive-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const files = new Map();
  let writes = 0;
  const client = {request(op, body) {
    if (op === "new_space_info") return {space_info: {spaceid: "s", space_name: "UWork 发布包"}};
    if (op === "file_list") return {file_list: {item:[...files.values()].filter(f => f.fatherid === body.fatherid)}};
    if (op === "file_info") return {file_info: files.get(body.fileid)};
    writes++;
    const fileid = String(files.size + 1);
    if (op === "file_create") {
      files.set(fileid, {...body, fileid, file_status:1});
      if (files.size === 1) throw Error("lost create reply");
      return {fileid};
    }
    assert.equal(op, "file_upload_init");
    assert.equal(body.fatherid, "3");
    assert.equal(body.block_sha.at(-1), hash("sha1"));
    files.set(fileid, {...body, fileid, file_type:2, file_status:1, file_size:body.size, sha:hash("sha1")});
    return {hit_exist:true, fileid};
  }};
  const config = {...settings, assetDir:dir};
  for (const asset of assets) await writeFile(join(dir, asset.name), bytes);
  const corrupt = {...release, assets:[assets[0], {...assets[1], digest:"sha256:" + "0".repeat(64)}]};
  await assert.rejects(syncRelease(client, config, corrupt), /digest mismatch/);
  assert.equal(writes, 0);
  await syncRelease(client, config, release);
  assert.equal(files.get("1").file_name, "发布包");
  assert.equal(files.get("2").file_name, "DSH内核版本");
  assert.equal(files.get("2").fatherid, "1");
  assert.equal(files.get("3").file_name, tag);
  assert.equal(files.get("3").fatherid, "2");
  await syncRelease(client, config, release);
  assert.equal(writes, 5);
  files.get("4").sha = "invalid";
  await assert.rejects(syncRelease(client, config, release), /回读校验失败/);
  assert.equal(writes, 5);
});
