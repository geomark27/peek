// Referencia a una nota: [[ID]] con al menos un guion, p. ej. [[AFORO-M2-03]] o [[PEEK-7f3a]].
const REFERENCE = /\[\[([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)\]\]/g;

const VALID_ID = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/;

/** ¿Es un ID válido? Letras y números separados por guiones, con al menos un guion. */
export function isValidId(id: string): boolean {
  return VALID_ID.test(id);
}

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

export interface LocatedReference extends Reference {
  /** Línea (base 0) donde está la referencia. */
  line: number;
}

/** Todas las referencias de un texto completo, con su línea. */
export function findReferencesInText(text: string): LocatedReference[] {
  if (!text.includes('[[')) {
    return [];
  }
  // LSP acepta \n, \r\n y \r como fin de línea.
  return text.split(/\r\n|\r|\n/).flatMap((lineText, line) => findReferences(lineText).map((ref) => ({ ...ref, line })));
}

/** La referencia bajo el cursor, si la hay. */
export function findReferenceAt(lineText: string, character: number): Reference | undefined {
  return findReferences(lineText).find((ref) => character >= ref.start && character < ref.end);
}
