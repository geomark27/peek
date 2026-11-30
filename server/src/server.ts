import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createConnection,
  DidChangeConfigurationNotification,
  MarkupKind,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  type DocumentLink,
  type Hover,
  type InitializeResult,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { notePath, readNote } from './notes';
import { findReferenceAt, findReferences } from './references';

// Valor por defecto de `peek.notesDirectory`, relativo a la raíz de cada carpeta del workspace.
const DEFAULT_NOTES_DIRECTORY = '.peek';

// Conexión con el editor por stdio (JSON-RPC sobre stdin/stdout).
const connection = createConnection(ProposedFeatures.all);

// Copia en memoria de los archivos abiertos en el editor.
const documents = new TextDocuments(TextDocument);

interface WorkspaceRoot {
  /** URI tal como la envió el editor (se usa como `scopeUri` al pedir la configuración). */
  uri: string;
  /** Ruta en el sistema de archivos. */
  path: string;
}

// Carpetas raíz abiertas en el editor.
let workspaceRoots: WorkspaceRoot[] = [];

// ¿El editor responde a `workspace/configuration`? VS Code sí; si no, se usan las
// `initializationOptions` o el valor por defecto.
let hasConfigurationCapability = false;
let hasDynamicConfigurationRegistration = false;
let initNotesDirectory: string | undefined;

// Carpeta de notas ya resuelta por raíz. Se vacía cuando cambia la configuración.
const notesDirectoryCache = new Map<string, Promise<string>>();

connection.onInitialize((params): InitializeResult => {
  const uris = params.workspaceFolders?.map((folder) => folder.uri) ?? (params.rootUri ? [params.rootUri] : []);
  workspaceRoots = uris.filter((uri) => uri.startsWith('file:')).map((uri) => ({ uri, path: fileURLToPath(uri) }));

  const workspaceCapabilities = params.capabilities.workspace;
  hasConfigurationCapability = workspaceCapabilities?.configuration === true;
  hasDynamicConfigurationRegistration = workspaceCapabilities?.didChangeConfiguration?.dynamicRegistration === true;

  const options = params.initializationOptions as { notesDirectory?: unknown } | undefined;
  initNotesDirectory = asDirectory(options?.notesDirectory);

  return {
    capabilities: {
      // Incremental: el editor envía solo los cambios, no el archivo completo.
      textDocumentSync: TextDocumentSyncKind.Incremental,
      hoverProvider: true,
      // resolveProvider: false → el destino de cada enlace se envía completo desde el inicio.
      documentLinkProvider: { resolveProvider: false },
    },
    serverInfo: { name: 'peek-server' },
  };
});

connection.onInitialized(() => {
  // Pedir al editor que avise cuando cambie la configuración.
  if (hasConfigurationCapability && hasDynamicConfigurationRegistration) {
    void connection.client.register(DidChangeConfigurationNotification.type, undefined);
  }
});

connection.onDidChangeConfiguration(() => {
  notesDirectoryCache.clear();
});

/** Un valor de configuración válido como carpeta: string no vacío. */
function asDirectory(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** Raíz del workspace que contiene el documento (la más específica si hay varias). */
function workspaceRootFor(documentUri: string): WorkspaceRoot | undefined {
  if (!documentUri.startsWith('file:')) {
    return undefined;
  }
  const file = fileURLToPath(documentUri);
  return workspaceRoots
    .filter((root) => file.startsWith(root.path + path.sep))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

/** Ruta absoluta de la carpeta de notas de una raíz, según `peek.notesDirectory`. */
function notesDirectoryFor(root: WorkspaceRoot): Promise<string> {
  let cached = notesDirectoryCache.get(root.uri);
  if (!cached) {
    cached = readNotesDirectorySetting(root).then((dir) => path.resolve(root.path, dir));
    notesDirectoryCache.set(root.uri, cached);
  }
  return cached;
}

async function readNotesDirectorySetting(root: WorkspaceRoot): Promise<string> {
  const fallback = initNotesDirectory ?? DEFAULT_NOTES_DIRECTORY;
  if (!hasConfigurationCapability) {
    return fallback;
  }
  try {
    const peek = (await connection.workspace.getConfiguration({ scopeUri: root.uri, section: 'peek' })) as
      | { notesDirectory?: unknown }
      | null
      | undefined;
    return asDirectory(peek?.notesDirectory) ?? fallback;
  } catch (err) {
    connection.console.warn(`No se pudo leer peek.notesDirectory: ${String(err)}`);
    return fallback;
  }
}

/** Ruta de la nota para mostrar al usuario, relativa a la raíz y con `/`. */
function displayPath(root: WorkspaceRoot, file: string): string {
  return path.relative(root.path, file).split(path.sep).join('/');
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

  const root = workspaceRootFor(textDocument.uri);
  if (!root) {
    return markdown(`**Peek:** abre la carpeta del proyecto para resolver \`[[${ref.id}]]\`.`, range);
  }

  const file = notePath(await notesDirectoryFor(root), ref.id);
  const shown = displayPath(root, file);
  try {
    const content = await readNote(file);
    return markdown(content ?? `⚠️ **Nota no encontrada:** \`${shown}\``, range);
  } catch (err) {
    connection.console.error(`No se pudo leer ${shown}: ${String(err)}`);
    return markdown(`⚠️ **No se pudo leer** \`${shown}\`: ${String(err)}`, range);
  }
});

// Ctrl/Cmd + clic sobre [[ID]] abre la nota. Se enlaza aunque la nota no exista todavía:
// el editor pide los enlaces de nuevo solo cuando cambia el documento, así que filtrar por
// existencia dejaría sin enlace una nota creada después.
connection.onDocumentLinks(async ({ textDocument }): Promise<DocumentLink[]> => {
  const document = documents.get(textDocument.uri);
  const root = workspaceRootFor(textDocument.uri);
  if (!document || !root) {
    return [];
  }

  const text = document.getText();
  if (!text.includes('[[')) {
    return [];
  }

  const notesDirectory = await notesDirectoryFor(root);
  const links: DocumentLink[] = [];
  // LSP acepta \n, \r\n y \r como fin de línea.
  text.split(/\r\n|\r|\n/).forEach((lineText, line) => {
    for (const ref of findReferences(lineText)) {
      const file = notePath(notesDirectory, ref.id);
      links.push({
        range: { start: { line, character: ref.start }, end: { line, character: ref.end } },
        target: pathToFileURL(file).href,
        tooltip: `Abrir ${displayPath(root, file)}`,
      });
    }
  });
  return links;
});

documents.listen(connection);
connection.listen();
