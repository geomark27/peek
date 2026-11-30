import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createConnection,
  MarkupKind,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  type Hover,
  type InitializeResult,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { notePath, readNote } from './notes';
import { findReferenceAt } from './references';

// Relativa a la raíz del workspace. En la Fase 5 se leerá del setting `peek.notesDirectory`.
const NOTES_DIRECTORY = '.peek';

// Conexión con el editor por stdio (JSON-RPC sobre stdin/stdout).
const connection = createConnection(ProposedFeatures.all);

// Copia en memoria de los archivos abiertos en el editor.
const documents = new TextDocuments(TextDocument);

// Carpetas raíz abiertas en el editor (rutas del sistema de archivos).
let workspaceRoots: string[] = [];

connection.onInitialize((params): InitializeResult => {
  const uris = params.workspaceFolders?.map((folder) => folder.uri) ?? (params.rootUri ? [params.rootUri] : []);
  workspaceRoots = uris.filter((uri) => uri.startsWith('file:')).map((uri) => fileURLToPath(uri));

  return {
    capabilities: {
      // Incremental: el editor envía solo los cambios, no el archivo completo.
      textDocumentSync: TextDocumentSyncKind.Incremental,
      hoverProvider: true,
    },
    serverInfo: { name: 'peek-server' },
  };
});

/** Raíz del workspace que contiene el documento (la más específica si hay varias). */
function workspaceRootFor(documentUri: string): string | undefined {
  if (!documentUri.startsWith('file:')) {
    return undefined;
  }
  const file = fileURLToPath(documentUri);
  return workspaceRoots
    .filter((root) => file.startsWith(root + path.sep))
    .sort((a, b) => b.length - a.length)[0];
}

function markdown(value: string, range: Hover['range']): Hover {
  return { contents: { kind: MarkupKind.Markdown, value }, range };
}

connection.onHover(async ({ textDocument, position }): Promise<Hover | null> => {
  const document = documents.get(textDocument.uri);
  if (!document) {
    return null;
  }

  const lineText = document.getText({
    start: { line: position.line, character: 0 },
    end: { line: position.line + 1, character: 0 },
  });
  const ref = findReferenceAt(lineText, position.character);
  if (!ref) {
    return null;
  }

  // Al devolver el rango, el editor resalta toda la referencia [[ID]] mientras se ve el hover.
  const range = {
    start: { line: position.line, character: ref.start },
    end: { line: position.line, character: ref.end },
  };
  const relativePath = `${NOTES_DIRECTORY}/${ref.id}.md`;

  const root = workspaceRootFor(textDocument.uri);
  if (!root) {
    return markdown(`**Peek:** abre la carpeta del proyecto para resolver \`${relativePath}\`.`, range);
  }

  try {
    const content = await readNote(notePath(path.join(root, NOTES_DIRECTORY), ref.id));
    return markdown(content ?? `⚠️ **Nota no encontrada:** \`${relativePath}\``, range);
  } catch (err) {
    connection.console.error(`No se pudo leer ${relativePath}: ${String(err)}`);
    return markdown(`⚠️ **No se pudo leer** \`${relativePath}\`: ${String(err)}`, range);
  }
});

documents.listen(connection);
connection.listen();
