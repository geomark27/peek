# Peek Notes

> See beyond the code.

Mueve los comentarios largos a notas Markdown y deja en el código solo una referencia corta.

```ts
// [[AFORO-M2-03]] Usar el tipo de origen; no resolverlo en backend
const TIPO_PRESELECCIONADO = ...
```

El detalle vive en `.peek/AFORO-M2-03.md`, versionado junto al código.

## Uso

| Acción | Resultado |
|---|---|
| Pasar el mouse sobre `[[ID]]` | Muestra la nota como Markdown |
| Ctrl/Cmd + clic sobre `[[ID]]` | Abre `.peek/ID.md` |
| `[[ID]]` sin archivo | El hover avisa "Nota no encontrada" |

- El ID lleva al menos un guion: `[[AFORO-M2-03]]`, `[[PEEK-7f3a]]`.
- Se resuelve por nombre exacto de archivo: en Linux/WSL `[[aforo-m2-03]]` no encuentra `AFORO-M2-03.md`.

## Configuración

| Setting | Por defecto | Descripción |
|---|---|---|
| `peek.notesDirectory` | `.peek` | Carpeta de notas, relativa a la raíz de cada carpeta del workspace |
