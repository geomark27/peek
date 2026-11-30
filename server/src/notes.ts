import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Ruta del archivo de una nota. Se resuelve por nombre exacto (`<ID>.md`): en un sistema de
 * archivos sensible a mayúsculas (Linux/WSL) `[[aforo-m2-03]]` NO encuentra `AFORO-M2-03.md`.
 * El ID solo admite letras, números y guiones, así que no puede salirse de la carpeta de notas.
 */
export function notePath(notesDirectory: string, id: string): string {
  return path.join(notesDirectory, `${id}.md`);
}

/** ¿Existe la nota como archivo? Cualquier error (no existe, sin permiso…) cuenta como "no". */
export async function noteExists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** Contenido de la nota, o `undefined` si el archivo no existe. Otros errores se propagan. */
export async function readNote(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw err;
  }
}
