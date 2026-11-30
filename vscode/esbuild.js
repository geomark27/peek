// Empaqueta el cliente y el servidor LSP, cada uno con sus dependencias, en un solo .js por pieza.
// Uso: node esbuild.js [--production]
const path = require('node:path');
const esbuild = require('esbuild');

const production = process.argv.includes('--production');

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  // VS Code 1.91 (el mínimo de engines) trae Node 20.
  target: 'node20',
  sourcemap: !production,
  minify: production,
  logLevel: 'info',
};

Promise.all([
  esbuild.build({
    ...common,
    entryPoints: [path.join(__dirname, 'src/extension.ts')],
    outfile: path.join(__dirname, 'dist/extension.js'),
    // La API `vscode` la provee el editor en tiempo de ejecución; no se empaqueta.
    external: ['vscode'],
  }),
  esbuild.build({
    ...common,
    entryPoints: [path.join(__dirname, '../server/src/server.ts')],
    outfile: path.join(__dirname, 'dist/server.js'),
  }),
]).catch(() => process.exit(1));
