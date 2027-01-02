import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { output, project, shellPolicy, staticFiles, versionHeader, versions } from './pwa/layout';

const { outputs: [bundle, ...extra] } = await Bun.build({
  entrypoints: [join(project, 'index.ts')],
  target: 'browser',
  minify: true,
  env: 'disable',
  define: { 'process.env.NODE_ENV': '"production"' },
});
if (bundle?.kind !== 'entry-point' || !bundle.path.endsWith('.js') || extra.length) {
  throw new Error('Expected a single browser JavaScript bundle.');
}

const files: [name: string, file: Blob][] = [['app.js', bundle]];
for (const [path, [source]] of Object.entries(staticFiles)) files.push([path.slice(1), Bun.file(join(project, source))]);
const [html, worker] = await Promise.all(['index.html', 'sw.js'].map(name => Bun.file(join(import.meta.dir, 'pwa', name)).text()));
const hash = new Bun.CryptoHasher('sha256');
hash.update(JSON.stringify([html, worker, shellPolicy, versionHeader, staticFiles]));
for (const [name, file] of files) {
  hash.update(JSON.stringify([name, file.size]));
  for await (const bytes of file.stream()) hash.update(bytes);
}
const version = hash.digest('hex');
const script = `/app-${version}.js`;
const build = { version, script, versionHeader, paths: ['/', script, ...Object.keys(staticFiles)] };

await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(output, '.build-'));
try {
  const release = join(temp, 'release');
  await mkdir(release);
  await Promise.all([
    ...files.map(([name, blob]) => Bun.write(join(release, name), blob)),
    Bun.write(join(release, 'index.html'), html.replace('__YAPDECK_SCRIPT__', script).replace('__YAPDECK_VERSION__', version)),
    Bun.write(join(release, 'sw.js'), worker.replace("'__YAPDECK_BUILD__'", JSON.stringify(build))),
  ]);
  try {
    await rename(release, join(output, version));
  } catch (error) {
    // An identical release may already be published.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
  }
  // Keep the preceding release's bundle addressable during a navigation across a deploy.
  const previous = versions().find(id => id !== version);
  await Bun.write(join(temp, 'current'), [version, previous].filter(Boolean).join('\n') + '\n');
  await rename(join(temp, 'current'), join(output, 'current'));
  console.log(`Published YapDeck web ${version.slice(0, 12)}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
