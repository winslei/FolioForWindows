import { build } from 'esbuild';

await build({
  entryPoints: ['src/main.ts', 'src/importer.ts', 'src/preload.ts', 'src/model.ts'],
  outdir: 'build',
  platform: 'node',
  bundle: true,
  external: ['electron', 'koffi']
});
await build({ entryPoints: ['src/renderer.ts'], outdir: 'build', bundle: true });
