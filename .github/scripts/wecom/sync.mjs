/** Upload the published UWork desktop installers and verify their WeCom file records. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { blockDigests, fileBlocks } from "./wecom-block-digest.mjs";
import { createWecomClient, readWecomFilePage } from "./wecom-release-client.mjs";
import { selectInstallers, validateDownloads, FOLDER_PATH } from "./release.mjs";

async function listFiles(client, config, folder) {
  const files = [];
  let start = 0;
  const seen = new Set();
  for (;;) {
    const data = await client.request("file_list", {
      spaceid: config.space,
      fatherid: folder,
      sort_type: 1,
      start,
      limit: 1000,
    });
    const page = readWecomFilePage(data);
    files.push(...page.items.filter((file) => file.file_status === 1));
    if (!page.hasMore) return files;
    if (
      !Number.isSafeInteger(data.next_start) ||
      data.next_start <= start ||
      seen.has(data.next_start)
    )
      throw new Error("微盘分页游标无效");
    seen.add(data.next_start);
    start = data.next_start;
  }
}

function named(files, name, type) {
  const matches = files.filter((file) => file.file_name === name);
  if (matches.length > 1) throw new Error(`微盘存在重复同名项：${name}`);
  const file = matches[0];
  if (file && (file.file_type !== type || typeof file.fileid !== "string" || !file.fileid))
    throw new Error(`微盘同名项类型错误：${name}`);
  return file;
}

async function ensureFolder(client, config, parent, name) {
  const find = async () => named(await listFiles(client, config, parent), name, 1);
  const existing = await find();
  if (existing) return existing.fileid;
  try {
    await client.request("file_create", {
      spaceid: config.space,
      fatherid: parent,
      file_type: 1,
      file_name: name,
    });
  } catch (error) {
    // 创建成功但响应丢失时必须先回读；不能直接重发创建请求产生重名目录。
    const recovered = await find();
    if (recovered) return recovered.fileid;
    throw error;
  }
  const created = await find();
  if (!created) throw new Error("微盘版本目录创建后回读失败");
  return created.fileid;
}

async function verifyFile(client, config, folder, asset, sha1, fileid) {
  const { file_info: file } = await client.request("file_info", { fileid });
  if (
    !file ||
    file.fileid !== fileid ||
    file.file_name !== asset.name ||
    file.file_type !== 2 ||
    file.file_status !== 1 ||
    file.spaceid !== config.space ||
    file.fatherid !== folder ||
    file.file_size !== asset.size ||
    file.sha?.toLowerCase() !== sha1
  )
    throw new Error(`微盘安装包回读校验失败：${asset.name}`);
}

async function findVerified(client, config, folder, asset, sha1) {
  const file = named(await listFiles(client, config, folder), asset.name, 2);
  if (!file) return undefined;
  await verifyFile(client, config, folder, asset, sha1, file.fileid);
  return file.fileid;
}

async function uploadFile(client, config, folder, asset, hashes) {
  const sha1 = hashes.at(-1);
  let fileid;
  try {
    const init = await client.request("file_upload_init", {
      spaceid: config.space,
      fatherid: folder,
      file_name: asset.name,
      size: asset.size,
      block_sha: hashes,
      skip_push_card: true,
    });
    if (init.hit_exist === true) fileid = init.fileid;
    else {
      if (init.hit_exist !== false || typeof init.upload_key !== "string" || !init.upload_key)
        throw new Error("微盘上传初始化响应无效");
      let index = 0;
      for await (const { block } of fileBlocks(join(config.assetDir, asset.name)))
        await client.request("file_upload_part", {
          upload_key: init.upload_key,
          index: ++index,
          file_base64_content: block.toString("base64"),
        });
      fileid = (await client.request("file_upload_finish", { upload_key: init.upload_key })).fileid;
    }
  } catch (error) {
    // init 秒传或 finish 已提交但响应丢失：用远端文件事实恢复，缺少时留待下次补传。
    const recovered = await findVerified(client, config, folder, asset, sha1);
    if (recovered) return recovered;
    throw error;
  }
  if (typeof fileid !== "string" || !fileid) throw new Error("微盘上传未返回文件凭证");
  await verifyFile(client, config, folder, asset, sha1, fileid);
  return fileid;
}

export async function syncRelease(client, {space, tag, assetDir, folderPath}, release, inspectOnly = false) {
  if (folderPath !== FOLDER_PATH) throw new Error("Unexpected WECOM_RELEASE_FOLDER");
  const config = {space, assetDir};
  const {space_info: info} = await client.request("new_space_info", {spaceid: space});
  if (info?.spaceid !== space || info.space_name !== "UWork 发布包") {
    throw new Error("WECOM_SPACE_ID does not identify the UWork release space");
  }
  if (inspectOnly) {
    let directory = space;
    for (const name of folderPath.split("/")) {
      const child = named(await listFiles(client, config, directory), name, 1);
      if (!child) {
        console.log(`Verified release space. First sync will create the missing directory: ${name}`);
        return;
      }
      directory = child.fileid;
    }
    await listFiles(client, config, directory);
    console.log(`Verified ${info.space_name}/${folderPath}`);
    return;
  }
  const assets = selectInstallers(release, tag);
  await validateDownloads(assetDir, assets);
  let folder = space;
  for (const name of [...folderPath.split("/"), tag]) folder = await ensureFolder(client, config, folder, name);
  for (const asset of assets) {
    const hashes = await blockDigests(join(assetDir, asset.name));
    if (!await findVerified(client, config, folder, asset, hashes.at(-1))) {
      await uploadFile(client, config, folder, asset, hashes);
    }
    console.log(`Verified ${info.space_name}/${folderPath}/${tag}/${asset.name} (${asset.size} bytes)`);
  }
}

if (import.meta.main) {
  const env = process.env;
  const inspect = env.WECOM_INSPECT_ONLY === "true";
  const release = inspect ? undefined : JSON.parse(await readFile(env.RELEASE_JSON, "utf8"));
  const client = createWecomClient({config: {corpId: env.WECOM_CORP_ID, secret: env.WECOM_SECRET}});
  await syncRelease(client, {space: env.WECOM_SPACE_ID, tag: env.RELEASE_TAG, assetDir: env.ASSET_DIR,
    folderPath: env.WECOM_RELEASE_FOLDER}, release, inspect);
}
