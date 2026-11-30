import * as path from 'node:path';
import { readNote } from './notes';
import type { Reference } from './references';

/**
 * Plantilla del equipo, dentro de la carpeta de notas. El guion bajo inicial hace que nunca
 * coincida con un ID (los IDs empiezan por letra o número).
 */
export const TEMPLATE_FILE = '_plantilla.md';

/** Plantilla por defecto si el repositorio no tiene `_plantilla.md`. */
export const DEFAULT_TEMPLATE = `# {{resumen}}

**Contexto.** ¿Qué situación o problema explica esta nota?

**Regla**
- Qué se hace y en qué casos.

**Por qué**
- Motivo de la decisión, alternativas descartadas.

**Referencias**
- {{id}} · {{fecha}}
`;

export interface TemplateValues {
  id: string;
  resumen: string;
  fecha: string;
}

/** Plantilla a usar: `_plantilla.md` de la carpeta de notas o, si no existe, la por defecto. */
export async function loadTemplate(notesDirectory: string): Promise<string> {
  try {
    return (await readNote(path.join(notesDirectory, TEMPLATE_FILE))) ?? DEFAULT_TEMPLATE;
  } catch {
    return DEFAULT_TEMPLATE;
  }
}

/** Reemplaza `{{id}}`, `{{resumen}}` y `{{fecha}}`. Otras llaves se dejan tal cual. */
export function renderTemplate(template: string, values: TemplateValues): string {
  return template.replace(/\{\{\s*(id|resumen|fecha)\s*\}\}/g, (_, key: keyof TemplateValues) => values[key]);
}

// Resumen escrito a continuación de la referencia, en la misma línea, sin el cierre del comentario:
//   /* [[AFORO-M2-03]] Usar el tipo de origen */   →   Usar el tipo de origen
// Si no hay resumen, devuelve el ID.
export function summaryAfter(lineText: string, ref: Reference): string {
  const summary = lineText
    .slice(ref.end)
    .replace(/[\r\n]+$/, '')
    // Cierres de comentario habituales: */  -->  --}}  #}  %>
    .replace(/\s*(\*\/|-->|--\}\}|#\}|%>)\s*$/, '')
    // Separadores al inicio: "- ", ": ", "— "
    .replace(/^\s*[-:–—]?\s*/, '')
    .trim();
  return summary || ref.id;
}

/** Fecha local en formato AAAA-MM-DD. */
export function today(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
