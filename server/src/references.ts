// Referencia a una nota: [[ID]] con al menos un guion, p. ej. [[AFORO-M2-03]] o [[PEEK-7f3a]].
const REFERENCE = /\[\[([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)\]\]/g;

export interface Reference {
  id: string;
  /** Columna donde empieza `[[`. */
  start: number;
  /** Columna justo después de `]]` (exclusiva). */
  end: number;
}

/** Todas las referencias de una línea. Las columnas son UTF-16, igual que las de LSP. */
export function findReferences(lineText: string): Reference[] {
  const refs: Reference[] = [];
  for (const match of lineText.matchAll(REFERENCE)) {
    refs.push({ id: match[1], start: match.index, end: match.index + match[0].length });
  }
  return refs;
}

/** La referencia bajo el cursor, si la hay. */
export function findReferenceAt(lineText: string, character: number): Reference | undefined {
  return findReferences(lineText).find((ref) => character >= ref.start && character < ref.end);
}
