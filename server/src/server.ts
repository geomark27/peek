import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CodeActionKind,
  createConnection,
  DiagnosticSeverity,
  DidChangeConfigurationNotification,
  DidChangeWatchedFilesNotification,
  LSPErrorCodes,
  MarkupKind,
  ProposedFeatures,
  ResponseError,
  TextDocuments,
  TextDocumentSyncKind,
  type CodeAction,
  type Diagnostic,
  type DocumentLink,
  type Hover,
  type InitializeResult,
  type WorkspaceEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { noteExists, notePath, readNote } from './notes';
import { findReferenceAt, findReferencesInText, isValidId } from './references';
import { findFilesContaining } from './search';
import { loadTemplate, renderTemplate, summaryAfter, today } from './template';

const MISSING_NOTE = 'peek.missing-note';
const OPEN_NOTE_COMMAND = 'peek.openNote';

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
let hasDynamicWatchedFilesRegistration = false;
let hasShowDocument = false;
let hasPrepareRename = false;
// Para renombrar el .md hace falta que el editor acepte operaciones de archivo en un WorkspaceEdit.
let hasRenameFileEdits = false;
// Anotaciones con `needsConfirmation`: el editor muestra los cambios antes de aplicarlos.
let hasChangeAnnotations = false;
let initNotesDirectory: string | undefined;

// Carpeta de notas ya resuelta por raíz. Se vacía cuando cambia la configuración.
const notesDirectoryCache = new Map<string, Promise<string>>();

connection.onInitialize((params): InitializeResult => {
  const uris = params.workspaceFolders?.map((folder) => folder.uri) ?? (params.rootUri ? [params.rootUri] : []);
  workspaceRoots = uris.filter((uri) => uri.startsWith('file:')).map((uri) => ({ uri, path: fileURLToPath(uri) }));

  const workspaceCapabilities = params.capabilities.workspace;
  hasConfigurationCapability = workspaceCapabilities?.configuration === true;
  hasDynamicConfigurationRegistration = workspaceCapabilities?.didChangeConfiguration?.dynamicRegistration === true;
  hasDynamicWatchedFilesRegistration = workspaceCapabilities?.didChangeWatchedFiles?.dynamicRegistration === true;
  hasShowDocument = params.capabilities.window?.showDocument?.support === true;
  hasPrepareRename = params.capabilities.textDocument?.rename?.prepareSupport === true;
  const workspaceEdit = workspaceCapabilities?.workspaceEdit;
  hasRenameFileEdits = workspaceEdit?.documentChanges === true && (workspaceEdit.resourceOperations ?? []).includes('rename');
  hasChangeAnnotations = workspaceEdit?.changeAnnotationSupport !== undefined;

  const options = params.initializationOptions as { notesDirectory?: unknown } | undefined;
  initNotesDirectory = asDirectory(options?.notesDirectory);

  return {
    capabilities: {
      // Incremental: el editor envía solo los cambios, no el archivo completo.
      textDocumentSync: TextDocumentSyncKind.Incremental,
      hoverProvider: true,
      // resolveProvider: false → el destino de cada enlace se envía completo desde el inicio.
      documentLinkProvider: { resolveProvider: false },
      // Bombilla (Ctrl+.) sobre el aviso de nota faltante: "Crear nota".
      codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
      // Comando que el editor ejecuta tras crear la nota, para abrirla.
      executeCommandProvider: { commands: [OPEN_NOTE_COMMAND] },
      // F2 sobre [[ID]]: renombra el ID en todo el proyecto y el archivo de la nota.
      renameProvider: hasPrepareRename ? { prepareProvider: true } : true,
    },
    serverInfo: { name: 'peek-server' },
  };
});

connection.onInitialized(() => {
  // Pedir al editor que avise cuando cambie la configuración.
  if (hasConfigurationCapability && hasDynamicConfigurationRegistration) {
    void connection.client.register(DidChangeConfigurationNotification.type, undefined);
  }
  // Pedir al editor que avise cuando se cree, cambie o borre un .md, para que el aviso de
  // "nota no encontrada" desaparezca al crear la nota. Se vigila cualquier .md (no solo la
  // carpeta de notas) porque `peek.notesDirectory` puede cambiar y variar por carpeta.
  if (hasDynamicWatchedFilesRegistration) {
    void connection.client.register(DidChangeWatchedFilesNotification.type, {
      watchers: [{ globPattern: '**/*.md' }],
    });
  }
});

connection.onDidChangeConfiguration(() => {
  notesDirectoryCache.clear();
  revalidateAll();
});

connection.onDidChangeWatchedFiles(() => {
  revalidateAll();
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
    return markdown(
      content ?? `⚠️ **Nota no encontrada:** \`${shown}\`\n\nUsa la acción rápida **Crear nota** para crearla con la plantilla.`,
      range,
    );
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

  const refs = findReferencesInText(document.getText());
  if (refs.length === 0) {
    return [];
  }

  const notesDirectory = await notesDirectoryFor(root);
  return refs.map((ref) => {
    const file = notePath(notesDirectory, ref.id);
    return {
      range: { start: { line: ref.line, character: ref.start }, end: { line: ref.line, character: ref.end } },
      target: pathToFileURL(file).href,
      tooltip: `Abrir ${displayPath(root, file)}`,
    };
  });
});

// ---------------------------------------------------------------------------------------------
// Diagnósticos: aviso (warning) en cada [[ID]] cuya nota no existe.
// ---------------------------------------------------------------------------------------------

// Espera tras la última edición antes de revisar, para no hacerlo en cada tecla.
const VALIDATION_DELAY_MS = 200;
const pendingValidations = new Map<string, NodeJS.Timeout>();

function scheduleValidation(uri: string): void {
  clearTimeout(pendingValidations.get(uri));
  pendingValidations.set(
    uri,
    setTimeout(() => {
      pendingValidations.delete(uri);
      void validate(uri);
    }, VALIDATION_DELAY_MS),
  );
}

function revalidateAll(): void {
  for (const document of documents.all()) {
    scheduleValidation(document.uri);
  }
}

async function validate(uri: string): Promise<void> {
  const document = documents.get(uri);
  const root = workspaceRootFor(uri);
  if (!document || !root) {
    return;
  }
  const version = document.version;
  const refs = findReferencesInText(document.getText());

  const diagnostics: Diagnostic[] = [];
  if (refs.length > 0) {
    const notesDirectory = await notesDirectoryFor(root);
    // Una sola consulta al disco por ID, aunque se repita en el archivo.
    const ids = [...new Set(refs.map((ref) => ref.id))];
    const existing = new Set<string>();
    await Promise.all(
      ids.map(async (id) => {
        if (await noteExists(notePath(notesDirectory, id))) {
          existing.add(id);
        }
      }),
    );

    for (const ref of refs.filter((r) => !existing.has(r.id))) {
      diagnostics.push({
        severity: DiagnosticSeverity.Warning,
        range: { start: { line: ref.line, character: ref.start }, end: { line: ref.line, character: ref.end } },
        message: `Nota no encontrada: ${displayPath(root, notePath(notesDirectory, ref.id))}`,
        source: 'peek',
        code: MISSING_NOTE,
      });
    }
  }

  // Si el documento cambió o se cerró mientras se revisaba el disco, este resultado ya no vale.
  if (documents.get(uri)?.version !== version) {
    return;
  }
  void connection.sendDiagnostics({ uri, version, diagnostics });
}

// Se dispara al abrir el documento y en cada cambio.
documents.onDidChangeContent(({ document }) => scheduleValidation(document.uri));

// Al cerrar, limpiar sus avisos para que no queden en el panel de Problemas.
documents.onDidClose(({ document }) => {
  clearTimeout(pendingValidations.get(document.uri));
  pendingValidations.delete(document.uri);
  void connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
});

// ---------------------------------------------------------------------------------------------
// Acción rápida "Crear nota": crea <carpeta de notas>/ID.md con la plantilla y la abre.
// ---------------------------------------------------------------------------------------------

connection.onCodeAction(async ({ textDocument, context }): Promise<CodeAction[]> => {
  const document = documents.get(textDocument.uri);
  const root = workspaceRootFor(textDocument.uri);
  if (!document || !root) {
    return [];
  }

  const notesDirectory = await notesDirectoryFor(root);
  const actions: CodeAction[] = [];
  const offered = new Set<string>();

  for (const diagnostic of context.diagnostics) {
    if (diagnostic.source !== 'peek' || diagnostic.code !== MISSING_NOTE) {
      continue;
    }
    // Se vuelve a leer la línea: el aviso puede venir de una versión anterior del documento.
    const { line, character } = diagnostic.range.start;
    const lineText = document.getText({ start: { line, character: 0 }, end: { line: line + 1, character: 0 } });
    const ref = findReferenceAt(lineText, character);
    if (!ref || offered.has(ref.id)) {
      continue;
    }
    const file = notePath(notesDirectory, ref.id);
    if (await noteExists(file)) {
      continue;
    }
    offered.add(ref.id);

    const uri = pathToFileURL(file).href;
    const content = renderTemplate(await loadTemplate(notesDirectory), {
      id: ref.id,
      resumen: summaryAfter(lineText, ref),
      fecha: today(),
    });

    actions.push({
      title: `Crear nota ${displayPath(root, file)}`,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      isPreferred: true,
      edit: {
        documentChanges: [
          // Sin overwrite ni ignoreIfExists: si el archivo apareció mientras tanto, la edición falla
          // en lugar de pisarlo o de pegarle la plantilla encima.
          { kind: 'create', uri },
          {
            textDocument: { uri, version: null },
            edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: content }],
          },
        ],
      },
      command: hasShowDocument ? { title: 'Abrir nota', command: OPEN_NOTE_COMMAND, arguments: [uri] } : undefined,
    });
  }
  return actions;
});

// ---------------------------------------------------------------------------------------------
// Renombrar (F2): [[VIEJO]] → [[NUEVO]] en todo el proyecto y VIEJO.md → NUEVO.md.
// ---------------------------------------------------------------------------------------------

const RENAME_ANNOTATION = 'peek.rename';

/** Referencia bajo el cursor, con su documento y raíz. */
function referenceAtPosition(uri: string, position: { line: number; character: number }) {
  const document = documents.get(uri);
  const root = workspaceRootFor(uri);
  if (!document || !root) {
    return undefined;
  }
  const lineText = document.getText({
    start: { line: position.line, character: 0 },
    end: { line: position.line + 1, character: 0 },
  });
  const ref = findReferenceAt(lineText, position.character);
  return ref ? { root, ref } : undefined;
}

// Solo se puede renombrar sobre un [[ID]]. Se selecciona el ID sin los corchetes.
// Devolver null deja que otro proveedor (p. ej. el de TypeScript) atienda F2 fuera de [[ID]].
connection.onPrepareRename(({ textDocument, position }) => {
  const found = referenceAtPosition(textDocument.uri, position);
  if (!found) {
    return null;
  }
  const { ref } = found;
  return {
    range: {
      start: { line: position.line, character: ref.start + 2 },
      end: { line: position.line, character: ref.end - 2 },
    },
    placeholder: ref.id,
  };
});

connection.onRenameRequest(async ({ textDocument, position, newName }): Promise<WorkspaceEdit | null> => {
  const found = referenceAtPosition(textDocument.uri, position);
  if (!found) {
    return null;
  }
  const { root, ref } = found;
  const oldId = ref.id;
  // Se aceptan también los corchetes por si el usuario los escribe: [[NUEVO-01]] → NUEVO-01.
  const newId = newName.trim().replace(/^\[\[/, '').replace(/\]\]$/, '');

  if (!isValidId(newId)) {
    throw new ResponseError(
      LSPErrorCodes.RequestFailed,
      `"${newName}" no es un ID válido: usa letras y números separados por guiones, p. ej. AFORO-M2-03.`,
    );
  }
  if (newId === oldId) {
    return null;
  }
  if (!hasRenameFileEdits) {
    throw new ResponseError(LSPErrorCodes.RequestFailed, 'Este editor no permite que Peek renombre archivos.');
  }

  const notesDirectory = await notesDirectoryFor(root);
  const oldFile = notePath(notesDirectory, oldId);
  const newFile = notePath(notesDirectory, newId);
  // Si solo cambian mayúsculas, en un disco que no las distingue "ya existe" sería el mismo archivo.
  if (oldId.toLowerCase() !== newId.toLowerCase() && (await noteExists(newFile))) {
    throw new ResponseError(
      LSPErrorCodes.RequestFailed,
      `Ya existe ${displayPath(root, newFile)}. Elige otro ID o une las notas a mano.`,
    );
  }

  // Archivos con la referencia: los del disco (git grep) y los abiertos con cambios sin guardar.
  // Se indexa por ruta en disco: la URI de un documento abierto puede codificar distinto que
  // pathToFileURL, y un mismo archivo no debe recibir la edición dos veces.
  const needle = `[[${oldId}]]`;
  const uriByPath = new Map<string, string>();
  for (const file of await findFilesContaining(root.path, needle)) {
    uriByPath.set(file, pathToFileURL(file).href);
  }
  for (const document of documents.all()) {
    if (workspaceRootFor(document.uri)?.uri === root.uri && document.getText().includes(needle)) {
      uriByPath.set(fileURLToPath(document.uri), document.uri);
    }
  }
  const uris = [...uriByPath.values()];

  const annotationId = hasChangeAnnotations ? RENAME_ANNOTATION : undefined;
  const documentChanges: NonNullable<WorkspaceEdit['documentChanges']> = [];
  let referenceCount = 0;

  for (const uri of uris.sort()) {
    const open = documents.get(uri);
    let text: string;
    try {
      text = open ? open.getText() : await readFile(fileURLToPath(uri), 'utf8');
    } catch {
      continue;
    }
    const refs = findReferencesInText(text).filter((r) => r.id === oldId);
    if (refs.length === 0) {
      continue;
    }
    referenceCount += refs.length;
    documentChanges.push({
      // Con versión, el editor rechaza la edición si el archivo cambió desde que se calculó.
      textDocument: { uri, version: open ? open.version : null },
      edits: refs.map((r) => ({
        range: { start: { line: r.line, character: r.start + 2 }, end: { line: r.line, character: r.end - 2 } },
        newText: newId,
        ...(annotationId ? { annotationId } : {}),
      })),
    });
  }

  // El renombrado del .md va al final: si la nota se cita a sí misma, primero se edita su texto.
  const renamesNote = await noteExists(oldFile);
  if (renamesNote) {
    documentChanges.push({
      kind: 'rename',
      oldUri: pathToFileURL(oldFile).href,
      newUri: pathToFileURL(newFile).href,
      ...(annotationId ? { annotationId } : {}),
    });
  }

  const fileCount = documentChanges.length - (renamesNote ? 1 : 0);
  const noteChange = renamesNote
    ? ` y renombrar ${displayPath(root, oldFile)} → ${path.basename(newFile)}`
    : ' (la nota no existe, solo se cambian las referencias)';

  return {
    documentChanges,
    ...(annotationId
      ? {
          changeAnnotations: {
            [annotationId]: {
              label: `Peek: [[${oldId}]] → [[${newId}]]`,
              description: `${referenceCount} referencia(s) en ${fileCount} archivo(s)${noteChange}`,
              needsConfirmation: true,
            },
          },
        }
      : {}),
  };
});

connection.onExecuteCommand(async ({ command, arguments: args }) => {
  if (command === OPEN_NOTE_COMMAND && typeof args?.[0] === 'string') {
    await connection.window.showDocument({ uri: args[0], takeFocus: true });
  }
});

documents.listen(connection);
connection.listen();
