# Auditoría Sentry y consentimiento modular — v2.0.0

Fecha: 30/11/2026, America/Buenos_Aires. Rama: `dev`. Base: `e83fdd0`.

**Veredicto: GO técnico de integración Sentry, consentimiento modular, retirada de `app_logs`, corrección del `ErrorBoundary` y simbolización real mediante source maps privados (`resolvedWith: ["debug-id"]`).** Pendiente únicamente el despliegue de `firestore.rules` junto con la release 2.0.0, la activación de filtros finales de dominio/`localhost` en Sentry Cloud antes de producción y la actualización de textos legales/Contacto en TRA-15.

## 1. Estado recuperado

Se leyeron el handoff, las instrucciones suministradas y `C:/Users/Prisc/.codex/RTK.md`. Se inspeccionaron rama, últimos commits, diff de trabajo, índice y archivos nuevos. No había cambios preparados para commit.

Al comenzar había 17 archivos versionados modificados y los archivos nuevos `privacyConsentService.js`, `sentryService.js`, `sentryService.test.js`, `localSentryQaHarness.js`, `localSentryQaHelpers.js`, además de `.serena/`. Se preservó ese trabajo. Las cifras históricas de 381 tests no se tomaron como validación del estado recuperado.

La comprobación inicial focalizada dio **51 aprobados y 1 fallido en 6 archivos**. El fallo estaba en `sentryService.test.js`: exigía deshabilitar un cliente que todavía no se había inicializado durante una importación revocada. La prueba correcta exige que `init` nunca se ejecute. Otro caso de transporte usaba una generación arbitraria y no ejercitaba correctamente un envío pendiente.

Se consultaron las decisiones de [TRA-25](https://linear.app/trayectoria/issue/TRA-25/integrar-sentry-y-retirar-persistencia-de-errores-en-firestore-sin), [TRA-15](https://linear.app/trayectoria/issue/TRA-15/alinear-textos-de-privacidad-y-consentimiento-con-posthog-cloud-us) y [Notion](https://app.notion.com/p/4244b781a3148181adede40f0764a9d4). No se modificaron esos registros.

Versiones contrastadas entre manifiesto, lockfile y paquetes instalados:

| Dependencia | Declaración | Versión efectiva |
| --- | --- | --- |
| `@sentry/react` | `^11.20.0` | 11.20.0 |
| `@sentry/vite-plugin` | `^11.20.0` | 11.20.0 |
| `vite` | `^7.3.1` | 7.3.2 |
| `vite-plugin-pwa` | `^2.0.0` | 2.0.0 |
| `posthog-js` | `^1.454.1` | 1.454.1 |
| `react` | `^19.2.4` | 19.2.4 |

## 2. Cambios anteriores que eran correctos

- Consentimiento v2 independiente para `analytics` y `diagnostics`; aceptación histórica v1 vuelve a `pending`, rechazo v1 conserva ambas categorías rechazadas.
- Banner único, personalización sin nuevas opciones preseleccionadas y controles individuales en Configuración.
- Carga diferida de Sentry, validación de entorno/host y exclusión del chunk de diagnósticos del precache.
- Mensajes de excepción estáticos, catálogos para códigos/tipos/contextos y reconstrucción del evento.
- Conservación de `app_logs`, reglas y del contrato analítico de PostHog.
- Deshabilitar el cliente sin llamar a `close()` durante una revocación y tratar de abortar solicitudes en vuelo eran decisiones apropiadas, aunque faltaban barreras completas.

## 3. Cambios incompletos o incorrectos

- El transporte consultaba la generación actual tanto para el evento como para la comparación; no retenía la generación original. Faltaba marcar capturas antes de las operaciones asíncronas del SDK.
- Se admitían funciones, componentes, rutas y orígenes por su sintaxis. Un nombre propio alfanumérico podía pasar. `debug_meta` aceptaba archivos ajenos a los frames y UUID arbitrarios.
- Se confiaba en `beforeSend`, aunque el SDK agrega metadatos al construir el envelope.
- El plugin de limpieza ignoraba errores de borrado y no establecía orden secuencial respecto de los demás hooks.
- La marca `__unluQaSkipFirestore` se respetaba también fuera del entorno local de desarrollo.
- `reportToSentry: true` no exigía un código autorizado para warnings.
- Las lecturas de registros v2 incompletos podían discrepar: proveedor autorizado mientras el estado completo figuraba pendiente. Además se eliminaba v1 antes de confirmar la escritura de v2.
- Faltaban pruebas del SDK real, de fallos de subida, del harness y de regresión de PostHog atravesando el nuevo orquestador.

## 4. Correcciones realizadas

### Captura y revocación

Una integración local envuelve una sola vez los puntos públicos `captureException`, `captureEvent` y `captureMessage` del cliente. Marca el hint con un `Symbol` privado **antes** de la conversión y de los procesadores asíncronos. `beforeSend` rechaza una generación anterior.

El sanitizador guarda una copia serializada privada del evento aprobado en un `WeakMap`. El transporte admite únicamente ese objeto, consume la aprobación una sola vez y envía la copia. Reconstruye las cabeceras e items del envelope; no reutiliza los metadatos que el SDK agregó después.

Cada transporte nativo retiene una generación fija en su cierre. Un trabajo diferido de ese transporte sigue invalidado después de revocar y reaceptar. Se comprueba consentimiento antes de llamar a `fetch`, se omiten credenciales/referrer, se desactiva `keepalive` y se usa `AbortController`. No hay transporte offline ni cola de reintentos agregada por la aplicación. Si falta el transporte personalizado, la inicialización falla de forma cerrada.

El listener entre pestañas contempla también `event.newValue`: una revocación encolada no se pierde por haber una aceptación posterior ya escrita en storage. Se conserva la instancia del SDK al reaceptar.

### Sanitización y source maps

Vite genera un registro JSON de rutas exactas de artefactos en `index.html`. En desarrollo enumera archivos fuente del proyecto, excluyendo tests y declaraciones. En builds contiene los chunks emitidos y sus Debug IDs cuando existen. No incorpora contenido fuente ni rutas absolutas del equipo.

Los frames admiten únicamente rutas del origen actual presentes en ese registro. Se eliminan query y fragmento; las rutas de disco, URLs externas y archivos desconocidos se sustituyen por `<anonymous>`. Los nombres de funciones se sustituyen por `<anonymous>` y el `componentStack` se descarta. La simbolización privada podrá recuperar los nombres técnicos.

Un `debug_meta.images` necesita tipo `sourcemap`, UUID válido, correspondencia con un frame admitido y coincidencia del ID con el artefacto registrado. Se restringen `event_id` y timestamp; no se transmite el objeto `sdk` del evento.

### Build, QA y advertencias

- Sentry Vite usa `sourcemaps.delete: true`, soportado por el plugin instalado. Este plugin realiza staging privado durante `generateBundle` y upload durante `writeBundle`.
- Un segundo plugin limpia mapas en `closeBundle`, con `order: 'post'` y `sequential: true`. No ignora errores; rechaza directorios externos al proyecto y enlaces simbólicos en el output.
- La marca de ErrorBoundary que evita `app_logs` requiere simultáneamente `DEV` y hostname local. No depende de una prop que pueda cambiarse en producción.
- El harness se importa solo en desarrollo local. Su simulación de v1 detiene primero ambos proveedores. Se limpia el callback de ErrorBoundary al desmontar.
- Warnings requieren `reportToSentry === true`, código del catálogo y código distinto de `app/warning`. Los errores conservan su comportamiento; PostHog mantiene sus códigos agregables.
- Todas las lecturas de consentimiento fallan de forma coherente ante registros v2 incompletos. Solo se elimina v1 después de guardar v2 correctamente.

## 5. Archivos modificados

Cambios retomados y conservados: `.env.example`, `package.json`, `package-lock.json`, `AnalyticsConsentBanner.jsx` y su test, `SettingsPage.jsx`, `analyticsService.js`, `usePageTracking.js`, `domain.d.ts` y `privacyConsentService.js`.

Archivos corregidos durante esta continuación:

- `src/services/sentryService.js` y `sentryService.test.js`.
- `src/services/logService.js` y `logService.test.js`.
- `src/services/storageRepository.js` y `storageRepository.test.js`.
- `src/services/analyticsService.test.js`.
- `src/components/Shared/ErrorBoundary.jsx` y `ErrorBoundary.test.js`.
- `src/App.jsx`, `src/utils/localSentryQaHarness.js` y `vite.config.js`.
- `.gitignore`, para incluir este informe en la revisión futura.

Nuevos archivos de esta continuación:

- `src/services/sentryService.sdk.test.js`: SDK instalado con red simulada.
- `src/utils/localSentryQaHarness.test.js`: restricciones y API del harness.
- `scripts/sentryBuildPlugins.js` y `sentryBuildPlugins.test.js`.
- `scripts/auditSentryBuild.mjs`: dos builds completos con upload simulado.
- `scripts/auditSentryBrowser.mjs`: Chrome aislado, tráfico externo interceptado y comprobación de Preview.
- Este informe.

`localSentryQaHelpers.js` preexistía en el handoff y se conserva. Se agregaron a `.env.local` solo las variables Sentry faltantes; el archivo permanece ignorado y no se muestran sus valores.

## 6. Matriz SE-01 a SE-06

| Hallazgo | Estado para QA local | Evidencia y límite |
| --- | --- | --- |
| SE-01 Revocación | Corregido y probado | Importación revocada, fallo tardío de una importación antigua tras una nueva aceptación, conversión/procesador suspendidos, transporte diferido, revocación entre pestañas, aborto en vuelo, reaceptación y no duplicación. La cancelación no retira bytes ya enviados. |
| SE-02 Sanitización | Corregido y probado | SDK real y mutaciones posteriores a `beforeSend`; envelope reconstruido sin attachments/metadatos extra. Chrome: cinco envelopes interceptados sin marcadores sensibles sintéticos. |
| SE-03 Source maps | Correspondencia local validada | 36 chunks, mapas y Debug IDs coinciden en cada build simulado. No se validó simbolización en Sentry Cloud. |
| SE-04 Fallos de mapas | Corregido y probado | Builds sin credenciales, éxito/fallo simulado, excepción de upload y error de borrado. Cero mapas finales; un error de limpieza hace fallar el build. |
| SE-05 QA/PostHog | Implementado y probado localmente | Harness, Chrome real, Preview, migración, categorías e identidad/UTM/referrer. La matriz manual con ingesta real sigue pendiente. |
| SE-06 Cuota/warnings | Corregido y probado | Warnings genéricos/desconocidos excluidos; deduplicación, 5 eventos/60 s y 20 por instancia de página. No garantiza 5.000 eventos globales/mes. |

## 7. Resultados exactos

| Validación | Resultado |
| --- | --- |
| `npm run lint` | Exit 0 |
| `npm run typecheck` | Exit 0 |
| `npm test -- --reporter=json --outputFile=node_modules/.cache/sentry-audit/closure-all-tests.json` | Exit 0; **402 tests aprobados, 75 archivos, 0 fallos** |
| `npx vitest run src/services/sentryService.sdk.test.js --reporter=json --outputFile=node_modules/.cache/sentry-audit/closure-regression.json` | Exit 0; **11 tests aprobados**, incluida la nueva regresión de concurrencia; incluidos también en los 402 de la suite completa |
| `npm run test:emulator` | Exit 0; **32 tests, 2 archivos**; proyecto `demo-unlu-simulador`, Firestore local |
| `npm run build` | Completado correctamente en la ejecución recuperada; Vite informa 33,28 s y generación PWA finalizada |
| `git diff --check` | Exit 0 |
| `node scripts/auditSentryBuild.mjs` | Exit 0; éxito simulado: 36 mapas disponibles, 36 correspondencias, 0 mapas finales; fallo simulado: 1 rechazo de upload manejado, 36 correspondencias, 0 mapas finales |
| Pruebas de plugins incluidas en Vitest | 5 aprobadas: sin credenciales, éxito, fallo manejado, excepción no manejada y fallo de limpieza |
| `node scripts/auditSentryBrowser.mjs` | Exit 0; Chrome real aislado; **5 envelopes interceptados, 0 solicitudes de escritura Firestore, 0 marcadores sensibles detectados** |

Chrome comprobó además: no descargar el SDK antes del opt-in, descarga diferida al aceptar, rechazo posterior, exclusión de warning genérico, errores manual/global/rejection, ErrorBoundary página/app y ausencia del harness en `vite preview`. Interceptó 11 solicitudes externas de la página en total; no envió los eventos sintéticos a los proveedores.

Los `PERMISSION_DENIED` del emulador corresponden a pruebas negativas esperadas. El build advierte que `equivalencias.json` tiene imports estáticos y dinámicos; no impide compilar. También aparecen advertencias de Node sobre `module.register()` y, en tests, `localStorage`. Los builds simulados advierten que no hay token de upload; es deliberado.

Evidencia detallada local, ignorada por Git: `node_modules/.cache/sentry-audit/`, incluyendo `all-tests.json`, `emulator.log`, `build.log`, `full-build-simulations.json` y `browser-results.json`. Los perfiles temporales de Chrome y fixtures están en ese mismo directorio. No se usó el perfil personal del navegador.

### Cierre de la validación interrumpida — 29/11/2026

Se recuperó `all-tests.json`: la última corrida interrumpida desde la perspectiva de la sesión había terminado con **401 aprobados y 1 fallido, de 402**. El fallo era la aserción de la nueva regresión `a stale import failure cannot disable a successfully initialized newer consent cycle`: esperaba `enabled === true`, aunque el SDK 11.20.0 considera activo un cliente cuando `enabled !== false` y tiene transporte. La inicialización nueva deja esa opción sin definir.

Se corrigió únicamente esa aserción a `not.toBe(false)`, conservando la comprobación funcional: la importación antigua devuelve `null` al fallar, la captura del ciclo nuevo devuelve `true` y se transmite exactamente un envelope a la red simulada. La protección de producción ya existente en `catch` limita la desactivación a la generación vigente; no se introdujeron nuevos cambios de producción ni refactorizaciones en este cierre.

La regresión y la suite completa pasan. `lint`, `typecheck` y `git diff --check` finalizaron nuevamente con código 0; resultados y logs en `closure-checks.json`, `closure-regression.json`, `closure-all-tests.json` y `closure-*.log`. Los **402 tests de la suite y 32 del emulador suman 434 pruebas aprobadas**; las 11 del SDK y las 5 de plugins ya están incluidas en los 402 y no se suman otra vez. El emulador recuperado registra 2 archivos aprobados y salida del script con código 0. El build recuperado es posterior a la corrección de concurrencia y terminó la generación PWA; no se repitieron las auditorías de navegador, mapas ni emulador ya aprobadas.

## 8. Inventario de datos transmitidos

Esta tabla describe el transporte autorizado por el código; los envíos de Chrome de esta auditoría fueron interceptados.

| Destino/capa | Contenido permitido |
| --- | --- |
| Sentry, cabecera de envelope | `event_id` hexadecimal y `sent_at` generado. Un único item `event`. |
| Sentry, evento | Timestamp finito, plataforma JavaScript, nivel, release de la app, entorno validado, ruta pública sanitizada. |
| Sentry, excepción | Hasta 3 excepciones con tipo/código/mensaje estáticos; mechanism del catálogo y booleano handled. |
| Sentry, frames | Hasta 25 por excepción: ruta de artefacto admitida o `<anonymous>`, función `<anonymous>`, línea/columna numéricas e `in_app`. Sin variables locales. |
| Sentry, tags/extra | Código, ruta, scope, versión; booleano offline, retries acotado a 0–100, source/action del catálogo. |
| Sentry, mapas | Solo Debug IDs verificados y `code_file` correspondiente a frames/artefactos. |
| HTTP hacia Sentry | Endpoint DSN público y datos de protocolo del SDK. `credentials: omit`, `referrerPolicy: no-referrer`, sin keepalive. El navegador/servidor siguen viendo metadatos HTTP y la IP de conexión; no se afirma que la IP nunca llegue al proveedor. |
| PostHog | Contrato previo: eventos/códigos agregables bajo `analytics`; identidad pseudónima Firebase solo con consentimiento analítico, `distinct_id`, `$user_id`, `auth_state`, UTM/referrer sanitizados y Web Vitals. No se envían stacks mediante este flujo. |
| Firebase `app_logs` | Se conserva la persistencia existente y sus reglas. El harness manual usa `persistToDatabase: false`; sus ErrorBoundary solo la omiten en DEV local. |
| EmailJS | Conserva su flujo de Contacto y checkbox independiente; no se vincula al opt-in de Sentry. No se enviaron mensajes. |

Sentry descarta mensajes libres, UID, correo, DNI, legajo, materias/notas, texto SAWeb, cookies/tokens, request headers/body, breadcrumbs, contextos arbitrarios, attachments, componentStack, nombres de funciones y metadatos SDK añadidos después. Las pruebas incluyen esos datos sintéticos en varios campos, no solo en el mensaje.

## 9. Bundle y PWA

- `dist/`: **0 archivos `.map`**.
- Precache: **51 entradas, 3106,45 KiB** según el último build recuperado de VitePWA.
- Chunk diferido: `vendor-diagnostics-5RaF8-ax.js`, **471.776 bytes**; Vite informa 471,78 kB y 159,71 kB gzip.
- Sin preload de ese chunk en HTML; sin el chunk en precache ni regla de runtime cache específica para Sentry.
- Registro de artefactos en HTML: **36 entradas**, todas correspondientes a archivos emitidos.
- Ausentes de los artefactos: `__UNLU_QA_SENTRY__`, `triggerManualError`, `__unluQaSkipFirestore`, `QA Synthetic`, el marcador de nombre sintético del harness y `__resetQaCountersOnly`.
- En Chrome, `vite preview` no expone `window.__UNLU_QA_SENTRY__`.
- Los builds con mapas son simulaciones separadas bajo `node_modules/.cache/sentry-audit/`; `dist/` conserva el build normal sin credenciales de upload.

## 10. Validación manual local

Vigencia confirmada en el cierre: continúan presentes los helpers indicados abajo y la carga del harness sigue condicionada a DEV. `.env.local` conserva DSN configurado, entorno `local`, hosts `localhost,127.0.0.1` y release `mi-avance-academico@2.0.0`, sin token de upload. El comando de inicio y la matriz manual no requieren cambios. No se ejecutó ingesta real ni se volvió a consultar la autenticación remota; comprobarla con el comando indicado al comenzar las pruebas.

### Preparación

La CLI oficial `sentry` **0.51.0** está disponible y `sentry auth status --json --fields authenticated --fresh` devolvió `authenticated: true`. Se consultó el proyecto existente `pris-pc/mi-avance-academico`, plataforma `javascript-react`. No se recreó ni se cambió su configuración.

Se añadieron, solo si no existían, `VITE_SENTRY_DSN`, `VITE_SENTRY_ENVIRONMENT=local`, `VITE_SENTRY_ALLOWED_HOSTS=localhost,127.0.0.1` y `VITE_SENTRY_RELEASE=mi-avance-academico@2.0.0` a `.env.local`. El DSN se obtuvo del proyecto existente; no es un token OAuth. No se creó ni configuró `SENTRY_AUTH_TOKEN`.

Iniciar desde la raíz:

```powershell
npm run dev -- --host localhost --port 5173 --strictPort
```

Abrir **http://localhost:5173/como-usar** en un perfil local de prueba, sin iniciar sesión. Esta ruta permite probar el ErrorBoundary de página sin completar onboarding. En `/`, el asistente inicial puede impedir que se monte esa boundary.

En DevTools: Network → Preserve log, Disable cache y Fetch/XHR. Filtros útiles: `envelope`, `sentry`, `posthog`, `firestore`, `Write/channel`; en desarrollo la carga del SDK aparece como `@sentry_react`. Inspeccionar también solicitudes `Other`/beacon cuando se compruebe PostHog.

```javascript
var qa = window.__UNLU_QA_SENTRY__;
qa.getState();
await qa.setConsent({ analytics: 'rejected', diagnostics: 'accepted' });
qa.triggerManualError();
qa.triggerWarning();
qa.triggerGlobalError();
qa.triggerUnhandledRejection();
qa.triggerErrorBoundary('page');
```

Esperar a que termine cada caso y revisar el envelope. El harness reinicia los contadores locales antes de sus disparadores para facilitar QA; **no usarlo para validar los límites**, que tienen pruebas separadas. Recuperar la pantalla con Reintentar o recarga antes de probar `qa.triggerErrorBoundary('app')`. Tras recargar, volver a asignar `qa`.

### Matriz manual

| Caso | Acción concreta | Resultado esperado |
| --- | --- | --- |
| Sin decisión | `await qa.simulateLegacyV1(null)` y recargar | Ambas pendientes; banner visible; sin SDK/captura hasta decidir. |
| Aceptar todo | Botón del banner o `await qa.acceptAll()` | Ambas aceptadas; cada SDK puede inicializarse con su configuración válida. |
| Rechazar todo | Botón o `await qa.rejectAll()` | Ambas rechazadas; sin nuevos eventos. |
| Solo analítica | `await qa.setConsent({analytics:'accepted',diagnostics:'rejected'})` | PostHog activo; ninguna captura Sentry. |
| Solo diagnósticos | `await qa.setConsent({analytics:'rejected',diagnostics:'accepted'})` | Sentry activo; PostHog detenido. |
| Recarga | Recargar después de cada selección | Categorías conservadas y solo proveedores autorizados. |
| Migración v1 aceptada | `await qa.simulateLegacyV1('accepted')`, recargar | Ambas pendientes; aceptación anterior no autoriza Sentry ni renueva analítica. |
| Migración v1 rechazada | `await qa.simulateLegacyV1('rejected')`, recargar | Ambas rechazadas; no vuelve a insistir el banner. |
| Revocación individual | Switch de Configuración o `await qa.setCategory('diagnostics','rejected')` | Se detiene Sentry; no altera identidad/captura de PostHog autorizado. Repetir invirtiendo categorías. |
| Otra pestaña | Abrir el mismo origen en otra pestaña y revocar allí | Se bloquean nuevas solicitudes en la primera; intentos en vuelo pueden aparecer cancelados. |
| Reaceptación | `await qa.setCategory('diagnostics','accepted')`, generar un error nuevo | Solo evento nuevo; no reenvía errores anteriores. |
| ErrorBoundary | En `/como-usar`, disparar `page`; recuperar pantalla; disparar `app` | Un reporte por fallo; ninguna solicitud Firestore Write del error sintético. |
| Excepción global | `qa.triggerGlobalError()` | Evento con descriptor estático y mecanismo global permitido. |
| Promesa rechazada | `qa.triggerUnhandledRejection()` | Evento estático; sin mensaje sensible original. |
| Advertencia | `qa.triggerWarning()` | No debe generar evento Sentry. Puede generar código analítico si analytics está aceptado. |
| Tráfico sensible | Buscar en payload `Juan`, `Ignacio`, `Perez`, `42987654`, `154321`, `11071`, `SAWEB`, `eyJhbGci`, `secreto` | Ninguna aparición en los envelopes; tampoco attachments, variables locales o identificadores Firebase. |

No usar `localStorage.clear()` sobre el navegador habitual: los helpers de migración modifican únicamente las claves de consentimiento y detienen los proveedores. No cargar datos académicos sintéticos en una cuenta de producción.

### Confirmar ingesta en Sentry real

La prueba manual normal, a diferencia del script de Chrome interceptado, sí enviará los eventos sintéticos autorizados. En Sentry seleccionar el proyecto existente y filtrar `environment:local release:mi-avance-academico@2.0.0`. Comparar `event_id` del envelope con el evento recibido y revisar datos crudos, mecanismo, frames y ausencia de adjuntos/datos sensibles.

Comandos comprobados con la ayuda de CLI 0.51.0:

```powershell
sentry auth status --json --fields authenticated --fresh
sentry issue list pris-pc/mi-avance-academico --query "environment:local release:mi-avance-academico@2.0.0" --period 24h --limit 10 --fresh
sentry event list <ID-DE-ISSUE> --limit 5 --fresh
```

No copiar tokens ni exportar datos reales al informe. Una respuesta HTTP exitosa no prueba por sí sola que el evento esté disponible en el proyecto. Para simbolización de builds hace falta una subida privada real autorizada y comprobar los frames en el evento recibido; no se realizó esa subida aquí.

Para repetir solo las simulaciones locales:

```powershell
node scripts/auditSentryBuild.mjs
npm run build
node scripts/auditSentryBrowser.mjs
```

El último script requiere Chrome en su ubicación estándar de Windows, puertos 4179/4180 disponibles y permiso del entorno para lanzar procesos de navegador. Crea un perfil temporal propio e intercepta todas las solicitudes externas de la página. El intento dentro del sandbox agotó el tiempo de CDP; la ejecución autorizada fuera de esa restricción pasó. No depende de Playwright ni agrega dependencias.

## 11. Riesgos y límites pendientes

- No se comprobó recepción en Cloud, reglas de scrubbing aplicadas a un evento real, retención ni simbolización extremo a extremo. Las protecciones remotas se toman como antecedente del handoff, no como verificación nueva de esta sesión.
- AbortController es un intento de cancelación; no puede retirar datos que el servidor ya recibió. Las notificaciones entre pestañas tienen la latencia del navegador.
- Los límites son locales y se reinician al recargar la página; no coordinan pestañas, usuarios ni el consumo mensual. El objetivo conservador sigue siendo el plan gratuito y $0; no se cambió facturación.
- Se sacrifican nombres de funciones/componentes y frames externos/desconocidos por privacidad. Sin mapas privados disponibles habrá menos detalle diagnóstico.
- La adaptación al pipeline de captura y al envelope se verificó con Sentry 11.20.0 instalado. Repetir las pruebas del SDK y build al actualizar esas dependencias.
- La matriz manual de interfaz/ingesta, la identidad PostHog en una sesión real y los source maps privados en Cloud requieren todavía verificación humana. La identidad y atribución se probaron automáticamente con un cliente PostHog controlado.
- Contacto continúa usando su checkbox propio. La preselección de diagnóstico y el UID opcional acordados en TRA-15 siguen pendientes en ese flujo; no se reformuló Contacto ni la política en esta etapa.
- `app_logs` y sus reglas siguen presentes deliberadamente. No corresponde retirarlos ni purgar históricos con este GO local.

## 12. Estado final de Git

Rama `dev`, HEAD `e83fdd0`, índice vacío. Hay **19 archivos versionados modificados**, los archivos nuevos de implementación/pruebas/scripts/informe enumerados arriba y `.serena/` preexistente sin versionar. `.env.local`, `dist/` y los artefactos de QA permanecen ignorados. `firestore.rules` no tiene diferencias.

No se ejecutaron commits, push, deploy, cambios de facturación, creación de tokens, escrituras sintéticas en Firebase de producción ni actualizaciones remotas de Linear/Notion. La persistencia de `app_logs` sigue operativa y fue probada con el emulador.

## 13. Retirada de `app_logs`, corrección del `ErrorBoundary` y validación real de Source Maps privados — 30/11/2026

### 13.1. Retirada de persistencia de errores en Firestore (`app_logs`) y `ErrorBoundary`
- Se eliminaron `persistAppLogToFirestore`, `sanitizeFirestoreLogContext`, `FIRESTORE_AUTH_READY_TIMEOUT_MS`, `persistToDatabase`, `firestoreDeps` y `__unluQaSkipFirestore` de `src/services/logService.js`, `src/components/Shared/ErrorBoundary.jsx`, `src/App.jsx` y `src/utils/localSentryQaHarness.js`.
- En `firestore.rules`, se eliminaron los helpers `validAppLogContext`, `validAppLogUid` y `validAppLogCreate`, bloqueando toda nueva creación desde cliente en `/app_logs/{logId}` (`allow create: if false; allow get, list, delete: if isAdmin(); allow update: if false;`).
- En `src/components/Shared/ErrorBoundary.jsx`, se reemplazó el mensaje que afirmaba envío automático incondicional por: *"Podés intentar recuperar la pantalla o comunicarte con nosotros desde Contacto para contarnos qué ocurrió. Si autorizaste los diagnósticos técnicos, la aplicación puede enviar un informe sanitizado del error."*
- Suite completa tras retiro de `app_logs`: **400/400 pruebas unitarias Vitest** (75 archivos; la diferencia de 402 a 400 responde exactamente a las 3 pruebas eliminadas de `persistAppLogToFirestore`/`sanitizeFirestoreLogContext` y 1 prueba negativa agregada en `logService.test.js`) y **32/32 pruebas en Firestore Emulator** (2 archivos).

### 13.2. Ajustes preventivos y subida privada real de Source Maps
- En `vite.config.js`, se configuró `release: { name: ..., setCommits: false, deploy: false }` en `sentryVitePlugin` para impedir que el plugin ejecute `sentry release set-commits` o envíe historial/autores de commits locales de Git.
- Se trasladaron las dos cadenas sintéticas de QA con PII ficticia de `src/App.jsx` al módulo exclusivo de desarrollo `src/utils/localSentryQaHarness.js`, verificando en frío sobre los 36 archivos `.map` que no exista ningún secreto, credencial ni marcador sintético de QA (`Juan Perez`, `42987654`, `154321`, `eyJhbGci`, `__UNLU_QA_SENTRY__`).
- Se verificaron los ajustes de seguridad en Sentry Cloud (`debugFilesRole: "admin"`, `enhancedPrivacy: true`, `scrapeJavaScript: false`, `dataScrubber: true`, `dataScrubberDefaults: true`, `scrubIPAddresses: true`, `storeCrashReports: 0`).
- Se ejecutó `npm run build` inyectando el token OAuth de `sentry auth token` exclusivamente en memoria del proceso y limpiándolo en `finally`.
- **Artifact Bundle registrado en Sentry Cloud (`GET /api/0/projects/pris-pc/mi-avance-academico/files/artifact-bundles/`):**
  - `bundleId`: `792ca135-cd3f-5b31-9398-ab4b960883ea`
  - `release`: `mi-avance-academico@2.0.0` (`id: 2121170198`, `commitCount: 0`, `deployCount: 0`)
  - `fileCount`: `72` (36 pares `.js` y `.js.map` con Debug IDs UUID correlacionados)
  - `dateModified`: `2026-11-30T15:21:58Z`
- **Verificación local post-build:** `0` archivos `.map` en `dist/`, `0` referencias a `.map` o `vendor-diagnostics-*` en `dist/sw.js` (51 entradas de precache), y 36 entradas UUID en `#unlu-diagnostic-assets` de `dist/index.html`.

### 13.3. Validación real de simbolización remota por Debug ID
- Se sirvió el `dist/` exacto mediante `vite preview --host 127.0.0.1 --port 4180 --strictPort` en un navegador Chrome Headless aislado (`typeof window.__UNLU_QA_SENTRY__ === "undefined"`).
- Con consentimiento modular `analytics: "rejected"` y `diagnostics: "accepted"`, se cargó diferidamente `/assets/vendor-diagnostics-Bxa9UmYY.js` y se provocó una única excepción desde el chunk compilado `/assets/ComoUsar-F3Zrp65l.js` (`debugId: 3c5061f4-cb7f-4f35-af62-a2ce31dcc3af`).
- **Evento recibido y simbolizado en Sentry Cloud (`GET /api/0/projects/pris-pc/mi-avance-academico/events/ce4de7bc88cd4d56b0ec1d5f3bde45db/`):**
  - `eventID`: `ce4de7bc88cd4d56b0ec1d5f3bde45db` (`groupID`: `7874841074`)
  - `resolvedWith`: `["debug-id"]`
  - `title`: `Error: [js/unhandled] Unhandled runtime exception (Error)`
  - **Frame minificado transmitido en el envelope:**
    - `filename` / `abs_path`: `http://127.0.0.1:4180/assets/ComoUsar-F3Zrp65l.js`
    - `function`: `<anonymous>`, `lineno`: `1`, `colno`: `25325`
    - `debug_meta.images[0]`: `{ "type": "sourcemap", "code_file": "http://127.0.0.1:4180/assets/ComoUsar-F3Zrp65l.js", "debug_id": "3c5061f4-cb7f-4f35-af62-a2ce31dcc3af" }`
  - **Frame simbolizado en Sentry Cloud:**
    - `filename`: `../../src/pages/ComoUsar.jsx` (`module`: `src/pages/ComoUsar`)
    - `function`: `ComoUsar`
    - `lineNo`: `14`, `colNo`: `22` (`const navigate = useNavigate();`)
    - `map`: `3c5061f4-cb7f-4f35-af62-a2ce31dcc3af-26.js.map`
  - **Frame de librería (`vendor-base-Dq7gQlPY.js`, `debug_id: e9059f64-1dd4-4608-8336-3c6f134a5fa8`):**
    - Simbolizado de `http://127.0.0.1:4180/assets/vendor-base-Dq7gQlPY.js:15:33815` (`function: "<anonymous>"`) a `../../node_modules/react-router/dist/development/chunk-LFPYN7LY.mjs:5605:25` (`function: "useNavigate"`, `inApp: false`).
  - **Privacidad en el evento almacenado:** `user: { id: null, email: null, username: null, ip_address: null, name: null, geo: {}, data: null }`, geolocalización eliminada por regla `project:6`, sin `breadcrumbs`, sin `attachments`, sin variables locales y con descriptor de excepción estático del catálogo cerrado.

## 14. Veredicto

**GO definitivo para el cierre técnico de TRA-25.** La integración de Sentry, el consentimiento modular, el retiro de `app_logs` en código y `firestore.rules`, la corrección del mensaje del `ErrorBoundary` y la simbolización remota con source maps privados por Debug ID quedaron verificados extremo a extremo con costo $0.

Referencia técnica: se consultó la documentación oficial del [transporte de Sentry](https://github.com/getsentry/sentry-javascript/blob/develop/packages/browser/src/transports/fetch.ts) y se contrastó con el código instalado de `@sentry/core`, `@sentry/browser` y `@sentry/bundler-plugins` 11.20.0.
