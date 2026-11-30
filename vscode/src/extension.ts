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
  // esbuild deja el servidor empaquetado junto al cliente (vscode/dist/server.js),
  // tanto con F5 como dentro del .vsix.
  const serverModule = context.asAbsolutePath(path.join('dist', 'server.js'));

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
