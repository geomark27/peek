# Usar el tipo de operación de origen

**Contexto.** `resolverAplicable()` es winner-takes-all: prioriza inspección. Con ambas operaciones abiertas podía crear el informe del tipo equivocado.

**Regla**
- Si el llamador ya conoce la operación (fila de la bandeja o informe de origen), se usa ese tipo tal cual en vez de resolverlo en backend.
- Sin contexto de origen (búsqueda manual de orden) se mantiene la resolución en backend.

**Bloqueo**
- Con tipo preseleccionado igual se consulta al backend, enviando ese tipo, para recibir `mensajeBloqueo` (p. ej. inspección finalizada) y bloquear “Crear” con el motivo concreto.
- Si la consulta falla, se mantiene el tipo preseleccionado.
