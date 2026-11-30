import {
  createConnection,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  type InitializeResult,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

// Conexión con el editor por stdio (JSON-RPC sobre stdin/stdout).
const connection = createConnection(ProposedFeatures.all);

// Copia en memoria de los archivos abiertos en el editor.
const documents = new TextDocuments(TextDocument);

connection.onInitialize((): InitializeResult => ({
  capabilities: {
    // Incremental: el editor envía solo los cambios, no el archivo completo.
    textDocumentSync: TextDocumentSyncKind.Incremental,
  },
  serverInfo: { name: 'peek-server' },
}));

documents.listen(connection);
connection.listen();
