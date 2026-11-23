# Peek: contexto y manifiesto del proyecto

> *See beyond the code.*

Este documento es la fuente de verdad para el agente que ayudará a construir Peek. Resume lo acordado con Marcos (autor del proyecto) en la conversación de diseño. **Léelo completo antes de tocar nada.** Si algo de aquí contradice lo que Marcos te pida en el momento, manda lo que Marcos diga, pero avísale de la contradicción.

---

## 1. Qué es Peek

Una herramienta para editores que permite **mover los comentarios largos del código a notas Markdown** y dejar en el código solo una referencia corta. Al pasar el mouse sobre la referencia, el editor muestra la nota completa como tooltip, parecido a lo que hace Notion con sus menciones.

- **Nombre de marca:** Peek
- **Nombre visible y de comandos:** Peek Notes (para no mezclarse con "Peek Definition" / "Peek References", comandos nativos de VS Code)
- **Carpeta de notas:** `.peek/`
- **Setting:** `peek.notesDirectory` (por defecto `.peek`)
- **Eslogan:** See beyond the code.
- **Prototipo visual aprobado por Marcos:** https://claude.ai/artifact/8nStbjox5g6YZ2ashiDhR3 (simula el comportamiento con y sin extensión; el diseño de abajo se basa en él).

## 2. El problema que resuelve

En el código de Marcos (módulo de aforo, Angular/Laravel) hay bloques de comentario de 8 líneas o más pegados a una sola constante, que ensucian el código y se leen mal. Ejemplo real:

```ts
// Si el llamador ya conoce la operación (fila de la bandeja o informe de origen), se usa ese
// tipo tal cual en vez de volver a resolverlo en backend: resolverAplicable() es winner-takes-all
// (prioriza inspección) y podía crear el informe del tipo equivocado cuando ambas operaciones
// están abiertas (AFORO-M2-03). Sin contexto de origen (búsqueda manual de orden) se mantiene
// la resolución en backend. Con tipo preseleccionado igual se consulta al backend, enviando
// ese tipo, para recibir mensajeBloqueo (p. ej. inspección finalizada) y bloquear "Crear"
// con el motivo concreto; si la consulta falla se mantiene el tipo preseleccionado.
const TIPO_PRESELECCIONADO = ...
```

Con Peek queda así:

```ts
// [[AFORO-M2-03]] Usar el tipo de origen; no resolverlo en backend
const TIPO_PRESELECCIONADO = ...
```

y el detalle vive en `.peek/AFORO-M2-03.md`.

## 3. Cómo funciona (diseño funcional)

### Referencias
- Sintaxis: `[[ID]]` dentro de un comentario, con un **resumen de una línea** a continuación.
- Regex de detección: `\[\[([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)\]\]`
- **Los IDs son libres.** Aceptan cualquier forma `PREFIJO-algo` (`AFORO-M2-03`, un ticket de Jira, etc.). Los IDs que Peek **genere automáticamente** usan `PEEK-` más un sufijo corto aleatorio (por ejemplo `PEEK-7f3a`), no un contador secuencial, para evitar colisiones entre ramas en equipos de ~15 devs.
- El ID se resuelve **por nombre exacto de archivo** (`<ID>.md`). Documentar el comportamiento ante mayúsculas/minúsculas y no asumir un sistema de archivos insensible.

### Notas
- Archivos Markdown en `<raíz del workspace>/.peek/<ID>.md`.
- Viven **dentro del repositorio y se versionan con git** (no van en `.gitignore`). La nota viaja en la misma rama y PR que el código que explica.
- Una carpeta por repositorio para el MVP.

### Comportamiento en el editor
| Acción | Resultado |
|---|---|
| Hover sobre `[[ID]]` | Tooltip con el contenido Markdown de la nota |
| Ctrl/Cmd + clic | Abre el archivo `.peek/ID.md` |
| `[[ID]]` sin archivo | Advertencia (ámbar) "Nota no encontrada" |
| Seleccionar comentario largo → code action | Extraer a nota nueva, dejando `[[ID]]` + resumen (fase posterior) |
| Escribir `[[` | Autocompletar IDs existentes (fase posterior) |

## 4. Manifiesto (principios que no se negocian)

1. **Debe funcionar aunque la mitad del equipo no lo use.** Sin la extensión no se pierde nada: la línea de resumen ya da lo esencial, el ID se encuentra con "buscar en el proyecto", y la nota es un `.md` que se lee en GitLab/GitHub sin instalar nada. Peek es una comodidad, nunca un requisito.
2. **Las notas viven con el código.** Versionadas, revisables en PR, sin depender de Notion ni de la máquina de nadie.
3. **Un solo núcleo, varios clientes.** La lógica vive en un servidor LSP; cada editor solo tiene un cliente delgado.
4. **Mínimo y verificable.** Primero el MVP (hover + link). Nada de funciones extra hasta que lo anterior esté probado.
5. **Bajar la fricción.** Crear una nota debe costar casi nada; si extraer un comentario toma más de unos segundos, no se usará.
6. **Honestidad técnica.** Lo no verificado se marca como tal (ver sección 9). No inventar APIs ni comportamientos de los editores.

## 5. Arquitectura

```
peek/
├── server/   ← servidor LSP en TypeScript (la lógica, compartida)
├── vscode/   ← cliente de VS Code (TypeScript, ~20 líneas)
└── zed/      ← cliente de Zed (Rust → WebAssembly, ~30 líneas), fase posterior
```

| Pieza | Lenguaje | Notas |
|---|---|---|
| Servidor `peek-server` | TypeScript/Node | Librerías `vscode-languageserver` y `vscode-languageserver-textdocument`. Transporte stdio. Se comparte entre editores |
| Cliente VS Code | TypeScript | `vscode-languageclient`. `documentSelector` de todos los lenguajes (`{ scheme: 'file' }`) |
| Cliente Zed | Rust → Wasm | Solo declara y lanza el servidor. Existe un precedente: la extensión *Hyperlinks* para Zed ejecuta un servidor LSP en Node (un `main.js` descargado de una release de GitHub, corrido con el Node que trae Zed) y provee `textDocument/documentLink` |
| Cliente JetBrains | Por definir | Ver sección 9 |

### Capacidades LSP del servidor
- `textDocument/hover`: devuelve `MarkupContent` en `markdown` con el contenido de la nota.
- `textDocument/documentLink`: rango de cada `[[ID]]` con destino al URI del archivo de la nota (Ctrl+clic).
- Diagnósticos: severidad *warning*, `source: 'peek'`, `code: 'peek.missing-note'`, para referencias sin archivo.
- Más adelante: `textDocument/codeAction` (extraer a nota) y `textDocument/completion` (IDs tras `[[`).

### Decisiones de implementación sugeridas para el MVP
- Leer el archivo de la nota bajo demanda en cada hover (simple). Cachear y vigilar cambios (`workspace/didChangeWatchedFiles`) solo cuando haga falta.
- Resolver la raíz del workspace desde `workspaceFolders` del `initialize`.
- La carpeta de notas se lee de `peek.notesDirectory` (por defecto `.peek`), relativa a la raíz.
- Soporte de varias carpetas de notas (por ejemplo `["./.peek", "../notas-compartidas"]`) queda como mejora posterior; el diseño no debe impedirlo.

## 6. Entorno de trabajo de Marcos

- **Sistema:** WSL. Todo el proyecto vive en el sistema de archivos de Linux (`~/proyectos/peek`), **no** en `/mnt/c/...` (más lento para Node y git).
- **Node:** v24.22.1
- **Editor principal:** Zed. **VS Code** se usa como banco de pruebas porque se depura fácil con F5. JetBrains se usa de vez en cuando.
- **Idioma de trabajo:** español.
- **Stack habitual:** Go y Spring Boot; trabaja también con Laravel/PHP y Angular. Es la **primera extensión** que crea, así que explica los conceptos nuevos de forma breve y concreta.

## 7. Cómo trabajar con Marcos (reglas para el agente)

1. **Paso a paso, un paso por vez.** Marcos ejecuta los comandos él mismo y pega la salida. No encadenes varios pasos grandes.
2. **Verifica después de cada operación.** Cada paso termina con una verificación concreta (qué debería ver) antes de avanzar. Si algo falla, resuélvelo antes de seguir.
3. **No avances sin confirmación** de que el paso anterior salió bien.
4. **Responde en español**, directo y sin relleno. Explica brevemente el porqué de lo nuevo.
5. **No agregues funciones fuera del MVP** sin preguntar.
6. **Marca lo no verificado** y propón una prueba rápida para comprobarlo.

## 8. Roadmap

**Estado actual:** nada creado todavía. Marcos tiene Node instalado; falta crear la carpeta del proyecto.

| Fase | Contenido | Verificación |
|---|---|---|
| 1 | Crear `~/proyectos/peek` con `server/` y `vscode/`, `git init`, abrir con `code .` | `git init` responde bien; VS Code muestra **WSL** abajo a la izquierda y ve ambas carpetas |
| 2 | En `server/`: `npm init`, dependencias LSP, `tsconfig.json`, carpeta `src/` | `npx tsc --version` responde; `package.json` lista las dependencias |
| 3 | Servidor mínimo con **hover**: detectar `[[ID]]`, leer `.peek/ID.md`, devolver Markdown | Prueba con un cliente en VS Code (F5) |
| 4 | **documentLink** (Ctrl+clic abre la nota) | Ctrl+clic abre el archivo |
| 5 | Cliente de VS Code completo + setting `peek.notesDirectory` | Funciona en la ventana de pruebas con un repo real |
| 6 | **Diagnósticos** de notas faltantes | Aparece la advertencia ámbar y desaparece al crear la nota |
| 7 | **Cliente de Zed** (Rust → Wasm) que lanza el mismo servidor | Hover y Ctrl+clic funcionan en Zed |
| 8 | Code action "extraer a nota" y autocompletado de IDs | Extraer un comentario toma segundos |
| 9 | **JetBrains** | Por investigar (sección 9) |

### Criterios de aceptación del MVP (fases 1 a 5)
- Hover sobre `[[AFORO-M2-03]]` muestra el contenido de `.peek/AFORO-M2-03.md` renderizado como Markdown.
- Ctrl+clic sobre la referencia abre ese archivo.
- Funciona en archivos TypeScript y PHP como mínimo.
- Si el ID no tiene archivo, el hover lo indica en lugar de fallar en silencio.

### Nota de prueba (fixture)
Para probar, crear `.peek/AFORO-M2-03.md` con este contenido:

```markdown
# Usar el tipo de operación de origen

**Contexto.** `resolverAplicable()` es winner-takes-all: prioriza inspección. Con ambas operaciones abiertas podía crear el informe del tipo equivocado.

**Regla**
- Si el llamador ya conoce la operación (fila de la bandeja o informe de origen), se usa ese tipo tal cual en vez de resolverlo en backend.
- Sin contexto de origen (búsqueda manual de orden) se mantiene la resolución en backend.

**Bloqueo**
- Con tipo preseleccionado igual se consulta al backend, enviando ese tipo, para recibir `mensajeBloqueo` (p. ej. inspección finalizada) y bloquear “Crear” con el motivo concreto.
- Si la consulta falla, se mantiene el tipo preseleccionado.
```

## 9. Pendiente de verificar (no asumir)

- **Zed, hover:** cómo renderiza Zed el Markdown devuelto por `textDocument/hover`.
- **Zed, lenguajes:** cómo se declara en `extension.toml` un servidor que aplique a varios lenguajes (las extensiones suelen listarlos explícitamente). **Pregunta abierta a Marcos:** qué lenguajes abre a diario en Zed.
- **Zed, configuración:** probar pasar `peek.notesDirectory` por `lsp.<servidor>.initialization_options` en `settings.json`.
- **Zed, documentLink:** el precedente de *Hyperlinks* indica que funciona, pero hay que probarlo con nuestro servidor.
- **JetBrains:** dos caminos posibles: el plugin LSP4IJ (permite registrar un servidor LSP sin escribir un plugin propio) o el soporte LSP nativo de JetBrains. Investigar capacidades soportadas y versión mínima del IDE antes de decidir.
- **Marketplace:** comprobar que "Peek Notes" no esté tomado antes de publicar. Para repartir un `.vsix` interno no hace falta.

## 10. Adopción en equipo (para cuando haya MVP)

- Un `.vscode/extensions.json` commiteado con la extensión en `recommendations`, y settings compartidos en `.vscode/settings.json`.
- Un script de CI que verifique que cada `[[ID]]` del código tenga su archivo en `.peek/` (y opcionalmente avise de notas huérfanas).
- Convención de equipo: si un comentario pasa de unas 3 líneas, va a una nota.
- Piloto en un módulo con dolor real (aforo) con 2 o 3 personas durante un sprint antes de extenderlo.
- Distribución inicial como `.vsix` interno (`code --install-extension archivo.vsix`).

## 11. Fuera de alcance por ahora

Sincronización con Notion u otros servicios, edición visual de notas, panel de backlinks, soporte multi-carpeta, publicación en el Marketplace y soporte de editores distintos a VS Code, Zed y JetBrains.
