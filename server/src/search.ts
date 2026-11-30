import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';

// Carpetas que nunca se recorren en la búsqueda sin git.
const SKIP_DIRECTORIES = new Set([
  '.git', 'node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage', '.next', '.angular', '.venv',
]);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_WALKED_FILES = 20_000;

/**
 * Archivos (rutas absolutas) bajo `root` que contienen `needle` literal.
 *
 * Usa `git grep`: es rápido y respeta .gitignore (no entra en node_modules, vendor, etc.).
 * Incluye los archivos aún no agregados a git (`--untracked`). Si `root` no es un repositorio
 * o git no está instalado, recorre las carpetas saltándose las de dependencias y compilados.
 */
export async function findFilesContaining(root: string, needle: string): Promise<string[]> {
  const viaGit = await gitGrep(root, needle);
  return viaGit ?? walk(root, needle);
}

/** `undefined` si git no se pudo usar. */
function gitGrep(root: string, needle: string): Promise<string[] | undefined> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['grep', '--untracked', '-l', '-z', '-F', '-e', needle],
      { cwd: root, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => {
        // Código 1: git funcionó pero no hubo coincidencias.
        if (err && (err as { code?: unknown }).code === 1) {
          resolve([]);
        } else if (err) {
          resolve(undefined);
        } else {
          resolve(stdout.split('\0').filter(Boolean).map((file) => path.join(root, file)));
        }
      },
    );
  });
}

async function walk(root: string, needle: string): Promise<string[]> {
  const found: string[] = [];
  let visited = 0;
  const pending = [root];
  while (pending.length > 0 && visited < MAX_WALKED_FILES) {
    const dir = pending.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) {
          pending.push(full);
        }
      } else if (entry.isFile() && visited++ < MAX_WALKED_FILES) {
        try {
          if ((await stat(full)).size > MAX_FILE_BYTES) {
            continue;
          }
          const text = await readFile(full, 'utf8');
          if (!text.includes('\0') && text.includes(needle)) {
            found.push(full);
          }
        } catch {
          // Archivo ilegible: se ignora.
        }
      }
    }
  }
  return found;
}
