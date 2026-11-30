import * as path from 'node:path';
import type { ExtensionContext } from 'vscode';
import {
  LanguageClient,
  TransportKind,
  type LanguageClientOptions,
  type ServerOptions,
} from 'vscode-languageclient/node';

let client: LanguageClient | undefined;

export async function activate(context: ExtensionContext): Promise<void> {
  // En desarrollo, el servidor se toma ya compilado de la carpeta hermana server/.
  // Al empaquetar el .vsix (Fase 5) se copiará dentro de la extensión.
  const serverModule = path.join(context.extensionPath, '..', 'server', 'out', 'server.js');

  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.stdio },
    // Con F5 se usa `debug`: el servidor abre el puerto 6009 para poder adjuntar un depurador.
    debug: {
      module: serverModule,
      transport: TransportKind.stdio,
      options: { execArgv: ['--nolazy', '--inspect=6009'] },
    },
  };

  const clientOptions: LanguageClientOptions = {
    // Todos los lenguajes, siempre que sean archivos en disco.
    documentSelector: [{ scheme: 'file' }],
  };

  client = new LanguageClient('peek', 'Peek Notes', serverOptions, clientOptions);
  await client.start();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}
