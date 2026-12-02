// 构建后生成 sw.js：根据 dist 内容 hash 生成 buildId 与预缓存清单。
import { createHash } from 'node:crypto';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, '..', 'dist');
const templatePath = join(root, '..', 'src', 'pwa', 'sw-template.js');

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files;
}

const all = (await walk(dist)).filter((file) => !file.endsWith('sw.js') && !file.endsWith('.map'));
const files = all.sort((a, b) => a.localeCompare(b));
const hashes = [];
for (const file of files) {
  const content = await readFile(file);
  hashes.push(`${relative(dist, file).replaceAll('\\', '/')}:${createHash('sha256').update(content).digest('hex')}`);
}
const template = await readFile(templatePath, 'utf8');
const templateHash = createHash('sha256').update(template).digest('hex');
const buildId = createHash('sha256').update(`${templateHash}\n${hashes.join('\n')}`).digest('hex').slice(0, 16);
const precache = files.map((file) => `./${relative(dist, file).replaceAll('\\', '/')}`);
const sw = template
  .replace('__BUILD_ID__', buildId)
  .replace('__PRECACHE__', JSON.stringify(precache, null, 2));
if (sw.includes('__BUILD_ID__') || sw.includes('__PRECACHE__')) throw new Error('sw 模板占位符未替换');
await writeFile(join(dist, 'sw.js'), sw, 'utf8');
console.log(`[pwa] buildId=${buildId} precache=${precache.length} files`);