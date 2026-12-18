import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import dotenv from 'dotenv';
import { S3Client, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const root = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(root, '../..');
const env = { ...dotenv.parse(await fs.readFile(path.join(workspace, '.env.local'))), ...process.env };
for (const key of ['R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
  if (!env[key]) throw new Error(`Missing ${key}`);
}
const publicOrigin = 'https://email-assets.vortexathletics.com';
const bucket = 'vortex-email-assets';
const digest = body => createHash('sha256').update(body).digest('hex');
const entries = [
  { local: 'vortex-info-packet.pdf', type: 'application/pdf', name: 'vortex-info-packet', extension: 'pdf' },
  { local: 'assets/vortex-logo.png', type: 'image/png', name: 'vortex-logo', extension: 'png' },
  { local: 'assets/enrollment-qr.png', type: 'image/png', name: 'enrollment-qr', extension: 'png' },
];
const assets = [];
for (const entry of entries) {
  const body = await fs.readFile(path.join(root, entry.local));
  const sha256 = digest(body);
  const key = `email/follow-up-2026-12-14/${entry.name}-${sha256.slice(0, 16)}.${entry.extension}`;
  assets.push({ ...entry, body, sha256, key, url: `${publicOrigin}/${key}` });
}
if (!process.argv.includes('--upload')) {
  console.log(JSON.stringify({ action: 'dry-run', assets: assets.map(({ local, type, url, body }) => ({ local, type, url, bytes: body.length })) }, null, 2));
  process.exit(0);
}

const client = new S3Client({
  region: 'auto', endpoint: env.R2_ENDPOINT,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
});
const published = [];
try {
  for (const asset of assets) {
    let exists = false;
    try {
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: asset.key }));
      if (head.ContentLength !== asset.body.length || head.Metadata?.sha256 !== asset.sha256) throw new Error('Existing asset differs.');
      exists = true;
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 404 && error.name !== 'NotFound') throw error;
    }
    if (!exists) {
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: asset.key, Body: asset.body,
        ContentType: asset.type,
        ContentDisposition: asset.extension === 'pdf' ? 'attachment; filename="vortex-info-packet.pdf"' : 'inline',
        CacheControl: 'public, max-age=31536000, immutable',
        Metadata: { sha256: asset.sha256 },
        IfNoneMatch: '*',
      }));
    }
    if (process.argv.includes('--storage-only')) {
      console.log(`Stored ${asset.local}: ${asset.body.length} bytes`);
      continue;
    }
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(60000) });
    if (!response.ok || !response.headers.get('content-type')?.startsWith(asset.type)) {
      throw new Error(`Public verification failed for ${asset.local}: HTTP ${response.status}`);
    }
    const downloaded = Buffer.from(await response.arrayBuffer());
    if (digest(downloaded) !== asset.sha256) throw new Error(`Public asset checksum mismatch: ${asset.local}`);
    published.push({ local: asset.local, url: asset.url, contentType: asset.type, bytes: asset.body.length, sha256: asset.sha256, status: response.status, contentDisposition: response.headers.get('content-disposition'), verifiedAt: new Date().toISOString() });
    console.log(`Verified ${asset.local}: ${response.status}, ${asset.body.length} bytes`);
  }
  if (!process.argv.includes('--storage-only')) {
    await fs.writeFile(path.join(root, 'hosting.json'), JSON.stringify({ host: publicOrigin, bucket, assets: published }, null, 2) + '\n');
    console.log(JSON.stringify({ publicAssets: published.map(({ local, url }) => ({ local, url })) }, null, 2));
  }
} catch (error) {
  console.error(JSON.stringify({ error: error.name, message: error.message, status: error.$metadata?.httpStatusCode ?? null }));
  process.exitCode = 1;
} finally {
  client.destroy();
}
