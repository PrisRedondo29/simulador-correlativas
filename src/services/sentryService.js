/**
 * @fileoverview Fachada centralizada para Diagnósticos Técnicos de Errores (Sentry Cloud US).
 * Ningún componente ni servicio externo debe importar `@sentry/react` directamente.
 *
 * Garantías de privacidad, seguridad y presupuesto ($0 / Plan Developer):
 *  - Opt-in explícito e independiente (`diagnostics === 'accepted'` en `unlu_privacy_consent:v2`).
 *  - Carga e inicialización diferida (`import('@sentry/react')` solo cuando existe consentimiento válido,
 *    DSN configurado y entorno autorizado `local | preview | production`).
 *  - No reenvía errores ocurridos antes de otorgar el consentimiento.
 *  - Revocación por generación y barreras de captura/transporte (SE-01):
 *      1. Deshabilitación síncrona inmediata (`options.enabled = false`) y rotación de `consentGeneration`.
 *      2. Barrera en `beforeSend(event, hint)` que limpia `hint.attachments` y descarta cualquier evento en procesamiento.
 *      3. Barrera en el transporte (`createConsentGatedTransport`) que verifica consentimiento y generación
 *         inmediatamente antes de invocar `fetch` (descartando tareas encoladas en el buffer de promesas)
 *         y aborta mediante `AbortController` solicitudes en vuelo al revocar.
 *      4. Reutilización del cliente en re-aceptaciones posteriores y listener único de `storage`,
 *         evitando duplicar listeners globales (`onerror`, `onunhandledrejection`, `storage`).
 *  - Sanitización estricta por catálogo cerrado (SE-02):
 *      - `exception.values[*].value` nunca transmite texto libre de excepciones; utiliza mensajes estáticos
 *        del catálogo cerrado `DIAGNOSTIC_ERROR_CATALOG` según el código y tipo de excepción validado.
 *      - `source`, `action`, `mechanism.type`, `scope` y `error_code` se validan contra catálogos cerrados.
 *      - `filename` y `abs_path` requieren pertenecer al registro de artefactos;
 *        los nombres de funciones y el componentStack se descartan.
 *      - `hint.attachments` se vacía siempre para impedir adjuntos en el envelope.
 *  - Compatibilidad con Source Maps privados (SE-03):
 *      - Preserva `frame.abs_path` sanitizado y `debug_meta.images` validando UUID de `debug_id`,
 *        `type === 'sourcemap'` y correspondencia exacta de `code_file` sanitizado.
 */

import storageRepository, { STORAGE_KEYS } from './storageRepository';
import { CURRENT_RELEASE_VERSION } from '../config/releaseNotes';
import {
    sanitizeAnalyticsPath,
    validateAnalyticsEnvironmentConfig,
} from '../utils/analyticsAttribution';

export const SENTRY_RELEASE_PREFIX = 'mi-avance-academico@';

// ─── Catálogo cerrado de códigos y mensajes estáticos (SE-02) ─────────────────
/** @type {Readonly<Record<string, string>>} */
export const DIAGNOSTIC_ERROR_CATALOG = Object.freeze({
    'app/warning': 'Technical application warning',
    'js/unhandled': 'Unhandled runtime exception',
    'js/unhandled-rejection': 'Unhandled promise rejection',
    'ui/error-boundary': 'Unhandled React ErrorBoundary render exception',
    'sync/failed': 'Cloud synchronization operation failed',
    'sync/adopt-failed': 'Remote snapshot adoption failed',
    'sync/observer-failed': 'Authentication state observer failed',
    'sync/upload-failed': 'Cloud snapshot upload failed',
    'sync/load-failed': 'Cloud snapshot load failed',
    'sync/offline': 'Synchronization attempted while offline',
    'sync/unauthenticated': 'Synchronization attempted without active session',
    'sync/account-mismatch': 'Synchronization blocked by account mismatch',
    'sync/invalid-uid': 'Synchronization blocked by invalid user identifier',
    'sync/payload-too-large': 'Synchronization payload exceeded size limit',
    'account/delete-firestore-failed': 'Account deletion failed at Firestore stage',
    'account/delete-auth-failed': 'Account deletion failed at Firebase Auth stage',
    'auth/popup-blocked': 'Authentication popup blocked by browser',
    'auth/network-request-failed': 'Authentication network request failed',
    'auth/too-many-requests': 'Authentication rate limit exceeded',
    'auth/internal-error': 'Authentication internal provider error',
    'auth/user-disabled': 'Authentication account disabled',
    'auth/account-exists-with-different-credential': 'Authentication credential conflict',
    'auth/requires-recent-login': 'Authentication requires recent login',
    'auth/user-mismatch': 'Authentication reauth user mismatch',
    'auth/user-not-found': 'Authentication user not found',
    'permission-denied': 'Firestore permission denied',
    unavailable: 'Remote service temporarily unavailable',
    'not-found': 'Requested remote document not found',
    'already-exists': 'Remote document already exists',
    'resource-exhausted': 'Remote service quota or resource exhausted',
});

export const ALLOWED_DIAGNOSTIC_ERROR_CODES = new Set(Object.keys(DIAGNOSTIC_ERROR_CATALOG));

export const ALLOWED_EXCEPTION_TYPES = new Set([
    'Error',
    'TypeError',
    'ReferenceError',
    'SyntaxError',
    'RangeError',
    'URIError',
    'EvalError',
    'DOMException',
    'AppError',
    'FirebaseError',
    'FirestoreError',
    'AuthError',
    'ChunkLoadError',
    'AbortError',
    'NetworkError',
    'QuotaExceededError',
    'SecurityError',
]);

export const ALLOWED_SCOPES = new Set([
    'app',
    'page',
    'auth',
    'sync',
    'storage',
    'catalog',
    'saweb',
    'pdf',
    'router',
    'global',
]);

export const ALLOWED_DIAGNOSTIC_SOURCES = new Set([
    'error-boundary',
    'client-boundary',
    'auth-context',
    'auth-observer',
    'cloud-sync',
    'storage-repo',
    'catalog-service',
    'pdf-exporter',
    'saweb-importer',
    'global-handler',
    'manual-diagnostic',
]);

export const ALLOWED_DIAGNOSTIC_ACTIONS = new Set([
    'render-crash',
    'sign-in',
    'sign-out',
    'reauthenticate',
    'delete-account',
    'upload-snapshot',
    'load-snapshot',
    'adopt-snapshot',
    'reconcile-cloud',
    'parse-pdf',
    'export-pdf',
    'storage-write',
    'unhandled-error',
    'unhandled-rejection',
    'manual-test',
]);

export const ALLOWED_MECHANISM_TYPES = new Set([
    'generic',
    'manual',
    'error_boundary',
    'onunhandledrejection',
    'onerror',
    'auto.browser.global_handlers.onerror',
    'auto.browser.global_handlers.onunhandledrejection',
    'auto.function.browser.linked_errors',
]);

// Errores puramente cosméticos o cancelaciones intencionales de usuario que no representan fallos
const IGNORED_NOISE_PATTERNS = [
    /^ResizeObserver loop completed with undelivered notifications\.?$/i,
    /^ResizeObserver loop limit exceeded\.?$/i,
    /auth\/popup-closed-by-user/i,
    /auth\/cancelled-popup-request/i,
];

const EXTENSION_URL_RE =
    /^(?:chrome-extension|moz-extension|safari-extension|safari-web-extension|ms-browser-extension):\/\//i;
const DEBUG_ID_UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAPTURE_GENERATION = Symbol('diagnostics-consent-generation');
// A private snapshot survives SDK enrichment without accepting its additional fields.
let approvedEvents = new WeakMap();

// ─── Límites locales de consumo (no garantizan una cuota global mensual) ────────
export const SENTRY_THROTTLE_WINDOW_MS = 60_000;
export const SENTRY_THROTTLE_MAX_PER_WINDOW = 5;
export const SENTRY_DEDUPE_COOLDOWN_MS = 60_000;
export const SENTRY_SESSION_MAX_EVENTS = 20;

let windowStart = Date.now();
let windowCount = 0;
let sessionCount = 0;
/** @type {Map<string, number>} */
const recentFingerprints = new Map();

// ─── Estado del cliente Sentry y control de generación (SE-01) ───────────────
/** @type {any} */
let sentrySdk = null;
/** @type {any} */
let sentryClient = null;
/** @type {Promise<any> | null} */
let sentryInitPromise = null;
let diagnosticsActive = false;
let consentGeneration = 0;
let storageListenerAttached = false;
/** @type {Set<AbortController>} */
const activeTransportAbortControllers = new Set();

/** @type {{ loadSentry?: () => Promise<any>, getEnv?: () => Record<string, any> } | null} */
let testOverrides = null;

/**
 * Inyección de dependencias para tests unitarios (sin tráfico de red real).
 * @param {{ loadSentry?: () => Promise<any>, getEnv?: () => Record<string, any> } | null} overrides
 */
export function __setSentryTestOverrides(overrides) {
    testOverrides = overrides;
}

function abortInFlightTransportRequests() {
    for (const controller of activeTransportAbortControllers) {
        try {
            controller.abort();
        } catch {
            // Ignorar errores de AbortController
        }
    }
    activeTransportAbortControllers.clear();
}

/**
 * Reinicia únicamente los contadores de ventana/sesión/huellas sin cerrar el cliente activo
 * (uso exclusivo del arnés local de validación manual en DEV — SE-05).
 */
export function __resetQaCountersOnly() {
    if (!import.meta.env.DEV || typeof window === 'undefined' ||
        !['localhost', '127.0.0.1'].includes(window.location.hostname)) return;
    windowStart = Date.now();
    windowCount = 0;
    sessionCount = 0;
    recentFingerprints.clear();
}

/**
 * Reinicia el estado interno y contadores de consumo para tests unitarios.
 */
export function __resetSentryStateForTests() {
    if (typeof window !== 'undefined' && storageListenerAttached) {
        window.removeEventListener('storage', handleStorageRevocation);
        storageListenerAttached = false;
    }
    abortInFlightTransportRequests();
    try {
        if (sentryClient?.getOptions?.()) {
            sentryClient.getOptions().enabled = false;
        }
        sentryClient?.close?.(0);
    } catch {
        // Ignorar en limpieza de tests
    }
    sentrySdk = null;
    sentryClient = null;
    sentryInitPromise = null;
    diagnosticsActive = false;
    approvedEvents = new WeakMap();
    consentGeneration += 1;
    windowStart = Date.now();
    windowCount = 0;
    sessionCount = 0;
    recentFingerprints.clear();
}

function getEnvValues() {
    if (testOverrides?.getEnv) {
        return testOverrides.getEnv();
    }
    return {
        sentryDsn: import.meta.env.VITE_SENTRY_DSN || '',
        environment:
            import.meta.env.VITE_SENTRY_ENVIRONMENT ||
            import.meta.env.VITE_ANALYTICS_ENVIRONMENT ||
            '',
        allowedHostsEnv:
            import.meta.env.VITE_SENTRY_ALLOWED_HOSTS ||
            import.meta.env.VITE_ANALYTICS_ALLOWED_HOSTS,
        release: `${SENTRY_RELEASE_PREFIX}${CURRENT_RELEASE_VERSION}`,
        isTestEnv: import.meta.env.MODE === 'test' || Boolean(import.meta.env.VITEST),
    };
}

function resolveDiagnosticsValidation() {
    const env = getEnvValues();
    const hostname = typeof window !== 'undefined' ? window.location?.hostname : '';
    return validateAnalyticsEnvironmentConfig({
        environment: env.environment,
        hostname,
        allowedHostsEnv: env.allowedHostsEnv,
        isTestEnv: env.isTestEnv,
    });
}

/**
 * Verifica si los diagnósticos técnicos están autorizados para inicializar o enviar eventos.
 * @returns {boolean}
 */
export function canRunDiagnostics() {
    if (typeof window === 'undefined') return false;
    if (storageRepository.getDiagnosticsConsent() !== 'accepted') return false;

    const env = getEnvValues();
    if (!env.sentryDsn || typeof env.sentryDsn !== 'string' || !env.sentryDsn.trim()) {
        return false;
    }

    const validation = resolveDiagnosticsValidation();
    return validation.allowed;
}

/**
 * Sanitiza una ruta o URL de archivo de un stack frame o `code_file` de `debug_meta`:
 *  - Rechaza extensiones del navegador (`__browser_extension__`).
 *  - Elimina query strings y fragmentos hash.
 *  - Solo admite URLs del origen actual cuya ruta figure en el registro generado por Vite.
 *  - Descarta rutas de disco, orígenes externos y nombres ajenos a ese registro.
 *
 * @param {string | null | undefined} rawFilename
 * @returns {string | null}
 */
export function sanitizeStackFilename(rawFilename) {
    if (typeof rawFilename !== 'string' || !rawFilename) return null;
    if (EXTENSION_URL_RE.test(rawFilename)) return '__browser_extension__';
    try {
        const origin = window.location.origin;
        const parsed = new URL(rawFilename, origin);
        if (parsed.origin !== origin || parsed.username || parsed.password) return '<anonymous>';
        const assets = getDiagnosticAssets();
        if (!Object.hasOwn(assets, parsed.pathname)) return '<anonymous>';
        return origin + parsed.pathname;
    } catch {
        return '<anonymous>';
    }
}

function getDiagnosticAssets() {
    try {
        const parsed = JSON.parse(document.getElementById('unlu-diagnostic-assets')?.textContent || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

/**
 * Construye un mensaje estático y seguro de catálogo cerrado para `exception.values[*].value` (SE-02).
 * Nunca incluye texto libre del error original, impidiendo por diseño que nombres propios,
 * legajos sin prefijo, materias, notas o fragmentos de SAWeb salgan del navegador.
 *
 * @param {string | null | undefined} _rawMessage
 * @param {string} [fallbackCode]
 * @param {string} [exceptionType]
 * @returns {string}
 */
export function sanitizeDiagnosticMessage(_rawMessage, fallbackCode = 'js/unhandled', exceptionType = 'Error') {
    const safeCode = ALLOWED_DIAGNOSTIC_ERROR_CODES.has(fallbackCode)
        ? fallbackCode
        : 'js/unhandled';
    const safeType = ALLOWED_EXCEPTION_TYPES.has(exceptionType) ? exceptionType : 'Error';
    const catalogDescription = DIAGNOSTIC_ERROR_CATALOG[safeCode] || DIAGNOSTIC_ERROR_CATALOG['js/unhandled'];

    return `[${safeCode}] ${catalogDescription} (${safeType})`;
}

/**
 * Descarta el stack de componentes: displayName no demuestra procedencia segura.
 * Los mapas privados pueden recuperar nombres técnicos de los frames aceptados.
 *
 * @param {string | null | undefined} _rawComponentStack
 * @returns {string | null}
 */
export function sanitizeDiagnosticComponentStack(_rawComponentStack) {
    void _rawComponentStack;
    // Component names can be user-controlled (displayName); source maps recover technical names.
    return null;
}

/**
 * Sanitiza el nombre de función de un frame del stack trace.
 * @param {unknown} _rawFn
 * @returns {string}
 */
export function sanitizeStackFunctionName(_rawFn) {
    void _rawFn;
    // Syntax is not provenance. Never transmit a function name from an exception.
    return '<anonymous>';
}

/**
 * Sanitiza una lista de frames de stacktrace bajo lista permitida de campos.
 * Preserva tanto `filename` como `abs_path` sanitizados para mantener correspondencia
 * exacta con `debug_meta.images[*].code_file` (SE-03).
 *
 * @param {any[]} rawFrames
 * @returns {{ abortedByExtension: boolean, frames: Array<Record<string, any>>, allowedCodeFiles: Map<string, string> }}
 */
function sanitizeStacktraceFrames(rawFrames) {
    /** @type {Map<string, string>} */
    const allowedCodeFiles = new Map();
    if (!Array.isArray(rawFrames) || rawFrames.length === 0) {
        return { abortedByExtension: false, frames: [], allowedCodeFiles };
    }

    const cleanFrames = [];
    for (const frame of rawFrames.slice(-25)) {
        if (!frame || typeof frame !== 'object') continue;
        const rawFile = typeof frame.filename === 'string' ? frame.filename : '';
        const rawAbs = typeof frame.abs_path === 'string' ? frame.abs_path : '';

        const safeFile = sanitizeStackFilename(rawFile || rawAbs);
        const safeAbs = sanitizeStackFilename(rawAbs || rawFile);
        if (safeFile === '__browser_extension__' || safeAbs === '__browser_extension__') {
            return { abortedByExtension: true, frames: [], allowedCodeFiles };
        }

        const resolvedFile = safeFile || '<anonymous>';
        const resolvedAbs = safeAbs || resolvedFile;

        if (rawFile) allowedCodeFiles.set(rawFile, resolvedFile);
        if (rawAbs) allowedCodeFiles.set(rawAbs, resolvedAbs);
        allowedCodeFiles.set(resolvedFile, resolvedFile);
        allowedCodeFiles.set(resolvedAbs, resolvedAbs);

        /** @type {Record<string, any>} */
        const cleanFrame = {
            filename: resolvedFile,
            abs_path: resolvedAbs,
            function: sanitizeStackFunctionName(frame.function),
            in_app: typeof frame.in_app === 'boolean' ? frame.in_app : true,
        };

        if (typeof frame.lineno === 'number' && Number.isFinite(frame.lineno) && frame.lineno >= 0) {
            cleanFrame.lineno = Math.trunc(frame.lineno);
        }
        if (typeof frame.colno === 'number' && Number.isFinite(frame.colno) && frame.colno >= 0) {
            cleanFrame.colno = Math.trunc(frame.colno);
        }

        cleanFrames.push(cleanFrame);
    }

    return { abortedByExtension: false, frames: cleanFrames, allowedCodeFiles };
}

/**
 * Sanitiza y valida `event.debug_meta.images` (SE-03) para permitir la simbolización con source maps privados
 * sin exponer rutas locales crudas ni metadatos arbitrarios.
 *
 * @param {any} rawDebugMeta
 * @param {Map<string, string>} allowedCodeFiles
 * @returns {{ images: Array<{ type: 'sourcemap', code_file: string, debug_id: string }> } | undefined}
 */
export function sanitizeDebugMeta(rawDebugMeta, allowedCodeFiles = new Map()) {
    const rawImages = rawDebugMeta?.images;
    if (!Array.isArray(rawImages) || rawImages.length === 0) return undefined;

    /** @type {Array<{ type: 'sourcemap', code_file: string, debug_id: string }>} */
    const cleanImages = [];
    const seenPairs = new Set();

    for (const img of rawImages.slice(0, 25)) {
        if (!img || typeof img !== 'object') continue;
        if (img.type !== 'sourcemap') continue;
        const rawDebugId = typeof img.debug_id === 'string' ? img.debug_id.trim() : '';
        if (!DEBUG_ID_UUID_RE.test(rawDebugId)) continue;

        const rawCodeFile = typeof img.code_file === 'string' ? img.code_file.trim() : '';
        if (!rawCodeFile) continue;

        const mappedCodeFile =
            allowedCodeFiles.get(rawCodeFile);
        if (
            !mappedCodeFile ||
            mappedCodeFile === '__browser_extension__' ||
            mappedCodeFile === '<anonymous>'
        ) {
            continue;
        }

        // IDs must come from the emitted artifact registry, not merely have UUID syntax.
        const assetDebugId = getDiagnosticAssets()[new URL(mappedCodeFile).pathname];
        if (assetDebugId !== rawDebugId.toLowerCase()) continue;
        const normalizedDebugId = rawDebugId.toLowerCase();
        const dedupeKey = `${mappedCodeFile}|${normalizedDebugId}`;
        if (seenPairs.has(dedupeKey)) continue;
        seenPairs.add(dedupeKey);

        cleanImages.push({
            type: 'sourcemap',
            code_file: mappedCodeFile,
            debug_id: normalizedDebugId,
        });
    }

    return cleanImages.length > 0 ? { images: cleanImages } : undefined;
}

/**
 * Verifica y registra los límites locales de consumo (deduplicación, ventana de 60s y tope de sesión).
 * @param {string} fingerprint
 * @returns {boolean}
 */
function checkAndRecordQuota(fingerprint) {
    const now = Date.now();

    if (sessionCount >= SENTRY_SESSION_MAX_EVENTS) {
        return false;
    }

    if (now - windowStart >= SENTRY_THROTTLE_WINDOW_MS) {
        windowStart = now;
        windowCount = 0;
    }

    if (windowCount >= SENTRY_THROTTLE_MAX_PER_WINDOW) {
        return false;
    }

    for (const [key, ts] of recentFingerprints.entries()) {
        if (now - ts >= SENTRY_DEDUPE_COOLDOWN_MS) {
            recentFingerprints.delete(key);
        }
    }

    const lastSeen = recentFingerprints.get(fingerprint);
    if (lastSeen !== undefined && now - lastSeen < SENTRY_DEDUPE_COOLDOWN_MS) {
        return false;
    }

    recentFingerprints.set(fingerprint, now);
    windowCount += 1;
    sessionCount += 1;
    return true;
}

/**
 * Hook `beforeSend` con política estricta de LISTA PERMITIDA y catálogos cerrados (SE-02 / SE-03).
 *  - Vacía `hint.attachments` para que `sendEvent` nunca agregue adjuntos al envelope.
 *  - Reemplaza cualquier texto libre de excepción por descriptores estáticos de catálogo.
 *  - Preserva `debug_meta.images` validado y alineado con `frame.abs_path` / `frame.filename`.
 *
 * @param {any} event
 * @param {any} [hint]
 * @returns {any | null}
 */
export function handleSentryBeforeSend(event, hint) {
    try {
        if (hint && typeof hint === 'object') {
            if (Array.isArray(hint.attachments)) {
                hint.attachments.length = 0;
            } else {
                hint.attachments = [];
            }
        }

        if (!event || typeof event !== 'object' || !canRunDiagnostics()) {
            return null;
        }

        // No permitir transacciones, replays, profiles, logs ni check-ins
        if (event.type && event.type !== 'error') {
            return null;
        }

        const validation = resolveDiagnosticsValidation();
        if (!validation.allowed || !validation.environment) {
            return null;
        }

        const env = getEnvValues();
        const rawCode =
            typeof event.tags?.error_code === 'string'
                ? event.tags.error_code
                : typeof event.extra?.errorCode === 'string'
                  ? event.extra.errorCode
                  : 'js/unhandled';
        const safeErrorCode = ALLOWED_DIAGNOSTIC_ERROR_CODES.has(rawCode)
            ? rawCode
            : 'js/unhandled';

        const rawScope =
            typeof event.tags?.scope === 'string'
                ? event.tags.scope
                : typeof event.extra?.scope === 'string'
                  ? event.extra.scope
                  : 'app';
        const safeScope = ALLOWED_SCOPES.has(rawScope) ? rawScope : 'app';

        const rawRoute =
            typeof event.tags?.route === 'string'
                ? event.tags.route
                : typeof event.extra?.route === 'string'
                  ? event.extra.route
                  : typeof window !== 'undefined'
                    ? window.location?.pathname
                    : '/';
        const safeRoute = sanitizeAnalyticsPath(rawRoute) || '/404';

        // Procesar y sanitizar excepciones
        const rawExceptions = event.exception?.values;
        const cleanExceptions = [];
        /** @type {Map<string, string>} */
        const allAllowedCodeFiles = new Map();

        if (Array.isArray(rawExceptions) && rawExceptions.length > 0) {
            for (const ex of rawExceptions.slice(0, 3)) {
                if (!ex || typeof ex !== 'object') continue;
                const rawVal = typeof ex.value === 'string' ? ex.value : '';
                if (IGNORED_NOISE_PATTERNS.some((re) => re.test(rawVal))) {
                    return null;
                }

                const rawType = typeof ex.type === 'string' ? ex.type.trim() : 'Error';
                const safeType = ALLOWED_EXCEPTION_TYPES.has(rawType) ? rawType : 'Error';

                const rawMechanismType =
                    typeof ex.mechanism?.type === 'string' ? ex.mechanism.type.trim() : 'generic';
                const safeMechanismType = ALLOWED_MECHANISM_TYPES.has(rawMechanismType)
                    ? rawMechanismType
                    : 'generic';
                const isUnhandledRejection =
                    safeMechanismType === 'onunhandledrejection' ||
                    safeMechanismType === 'auto.browser.global_handlers.onunhandledrejection';
                const effectiveCodeForEx =
                    safeErrorCode === 'js/unhandled' && isUnhandledRejection
                        ? 'js/unhandled-rejection'
                        : safeErrorCode;

                const safeValue = sanitizeDiagnosticMessage(rawVal, effectiveCodeForEx, safeType);

                const { abortedByExtension, frames, allowedCodeFiles } = sanitizeStacktraceFrames(
                    ex.stacktrace?.frames,
                );
                if (abortedByExtension) {
                    return null;
                }
                for (const [k, v] of allowedCodeFiles.entries()) {
                    allAllowedCodeFiles.set(k, v);
                }

                /** @type {Record<string, any>} */
                const cleanEx = {
                    type: safeType,
                    value: safeValue,
                    mechanism: {
                        type: safeMechanismType,
                        handled:
                            typeof ex.mechanism?.handled === 'boolean'
                                ? ex.mechanism.handled
                                : true,
                    },
                };

                if (frames.length > 0) {
                    cleanEx.stacktrace = { frames };
                }

                cleanExceptions.push(cleanEx);
            }
        } else if (typeof event.message === 'string') {
            if (IGNORED_NOISE_PATTERNS.some((re) => re.test(event.message))) {
                return null;
            }
            cleanExceptions.push({
                type: 'Error',
                value: sanitizeDiagnosticMessage(event.message, safeErrorCode, 'Error'),
                mechanism: { type: 'generic', handled: true },
            });
        } else {
            return null;
        }

        if (cleanExceptions.length === 0) {
            return null;
        }

        const primaryEx = cleanExceptions[0];
        const topFrame = primaryEx.stacktrace?.frames?.at(-1);
        const fingerprintKey = `${safeErrorCode}|${primaryEx.type}|${primaryEx.value}|${topFrame?.filename || ''}:${topFrame?.lineno || 0}:${topFrame?.colno || 0}`;

        if (!checkAndRecordQuota(fingerprintKey)) {
            return null;
        }

        const safeLevel =
            event.level === 'warning' || event.level === 'fatal' ? event.level : 'error';

        /** @type {Record<string, any>} */
        const cleanExtra = {};
        const safeComponentStack = sanitizeDiagnosticComponentStack(
            event.extra?.componentStack,
        );
        if (safeComponentStack) {
            cleanExtra.componentStack = safeComponentStack;
        }
        if (typeof event.extra?.offline === 'boolean') {
            cleanExtra.offline = event.extra.offline;
        }
        if (
            typeof event.extra?.retries === 'number' &&
            Number.isFinite(event.extra.retries)
        ) {
            cleanExtra.retries = Math.min(100, Math.max(0, Math.trunc(event.extra.retries)));
        }
        if (
            typeof event.extra?.source === 'string' &&
            ALLOWED_DIAGNOSTIC_SOURCES.has(event.extra.source)
        ) {
            cleanExtra.source = event.extra.source;
        }
        if (
            typeof event.extra?.action === 'string' &&
            ALLOWED_DIAGNOSTIC_ACTIONS.has(event.extra.action)
        ) {
            cleanExtra.action = event.extra.action;
        }

        const cleanDebugMeta = sanitizeDebugMeta(event.debug_meta, allAllowedCodeFiles);

        const origin =
            typeof window !== 'undefined' && window.location?.origin
                ? window.location.origin
                : '';

        // Objeto reconstruido estrictamente por allowlist (sin user, sin breadcrumbs, sin contexts, sin sdkProcessingMetadata)
        /** @type {Record<string, any>} */
        const allowedEvent = {
            ...(typeof event.event_id === 'string' && /^[a-f0-9]{32}$/.test(event.event_id) ? { event_id: event.event_id } : {}),
            ...(typeof event.timestamp === 'number' && Number.isFinite(event.timestamp) ? { timestamp: event.timestamp } : {}),
            platform: 'javascript',
            level: safeLevel,
            release: String(env.release || `${SENTRY_RELEASE_PREFIX}${CURRENT_RELEASE_VERSION}`),
            environment: validation.environment,
            transaction: safeRoute,
            exception: {
                values: cleanExceptions,
            },
            tags: {
                error_code: safeErrorCode,
                route: safeRoute,
                scope: safeScope,
                app_version: CURRENT_RELEASE_VERSION,
            },
            request: {
                url: origin ? `${origin}${safeRoute}` : safeRoute,
            },
            ...(cleanDebugMeta ? { debug_meta: cleanDebugMeta } : {}),
            ...(Object.keys(cleanExtra).length > 0 ? { extra: cleanExtra } : {}),
        };

        approvedEvents.set(allowedEvent, {
            generation: consentGeneration,
            json: JSON.stringify(allowedEvent),
        });
        return allowedEvent;
    } catch {
        // Fail-closed: si cualquier paso de sanitización lanza un error, descartamos el evento
        return null;
    }
}

/**
 * Crea una fábrica de transporte con barrera de consentimiento y generación inmediatamente
 * antes del envío de red (`fetch`), garantizando que ningún evento encolado en el buffer
 * del SDK se transmita si el usuario revocó el consentimiento (SE-01).
 *
 * @param {any} sdk
 * @returns {((options: any) => any) | undefined}
 */
export function createConsentGatedTransportFactory(sdk) {
    if (typeof sdk?.makeFetchTransport !== 'function') return undefined;
    return function makeConsentGatedTransport(transportOptions) {
        let transportGeneration = -1;
        let innerTransport;
        const nativeFetch = window.fetch.bind(window);
        const permitted = (generation) =>
            diagnosticsActive && generation === consentGeneration && canRunDiagnostics();

        return {
            send(envelope) {
                if (!permitted(consentGeneration) || !Array.isArray(envelope?.[1])) {
                    return Promise.resolve({});
                }
                // Accept only events previously approved by our sanitizer. SDK-added metadata,
                // trace headers, attachments, sessions, logs and all other items are discarded.
                const items = [];
                for (const [header, event] of envelope[1]) {
                    const approved = event && approvedEvents.get(event);
                    if (header?.type !== 'event' || !approved ||
                        !permitted(approved.generation)) continue;
                    approvedEvents.delete(event);
                    const snapshot = JSON.parse(approved.json);
                    if (!snapshot.event_id) continue;
                    items.push([{ type: 'event' }, snapshot]);
                }
                if (items.length !== 1) return Promise.resolve({});
                const generation = consentGeneration;
                if (!innerTransport || transportGeneration !== generation) {
                    transportGeneration = generation;
                    // Each native transport closes over the originating generation. A deferred
                    // task from an older transport remains blocked even after reacceptance.
                    innerTransport = sdk.makeFetchTransport(transportOptions, async (url, init) => {
                        if (!permitted(generation)) return new Response(null, { status: 200 });
                        const controller = new AbortController();
                        activeTransportAbortControllers.add(controller);
                        try {
                            if (!permitted(generation)) return new Response(null, { status: 200 });
                            return await nativeFetch(url, {
                                ...init,
                                signal: controller.signal,
                                credentials: 'omit',
                                referrerPolicy: 'no-referrer',
                                keepalive: false,
                            });
                        } finally {
                            activeTransportAbortControllers.delete(controller);
                        }
                    });
                }
                return innerTransport.send([{
                    event_id: items[0][1].event_id,
                    sent_at: new Date().toISOString(),
                }, items]);
            },
            flush(timeout) {
                return permitted(transportGeneration) && innerTransport
                    ? innerTransport.flush(timeout) : Promise.resolve(true);
            },
        };
    };
}

/** Stamp public capture entry points before SDK async conversion/processors run. */
function consentBoundaryIntegration() {
    return {
        name: 'UnluConsentBoundary',
        setup(client) {
            for (const [method, hintIndex] of [
                ['captureException', 1], ['captureEvent', 1], ['captureMessage', 2],
            ]) {
                const original = client[method].bind(client);
                client[method] = (...args) => {
                    if (!diagnosticsActive || !canRunDiagnostics()) return undefined;
                    args[hintIndex] = { ...args[hintIndex], [CAPTURE_GENERATION]: consentGeneration };
                    return original(...args);
                };
            }
        },
    };
}

function handleStorageRevocation(event) {
    if (event.key === null) return stopDiagnostics();
    if (event.key === STORAGE_KEYS.PRIVACY_CONSENT) {
        // Read the event as well as storage: a newer acceptance can already be in storage
        // when a queued cross-tab revocation notification is finally delivered.
        let status;
        try { status = JSON.parse(event.newValue)?.categories?.diagnostics; } catch { /* fail closed */ }
        if (status !== 'accepted' || storageRepository.getDiagnosticsConsent() !== 'accepted') stopDiagnostics();
    } else if (event.key === STORAGE_KEYS.ANALYTICS_CONSENT &&
        storageRepository.getDiagnosticsConsent() !== 'accepted') stopDiagnostics();
}

function ensureStorageListenerAttached() {
    if (typeof window === 'undefined' || storageListenerAttached) return;
    window.addEventListener('storage', handleStorageRevocation);
    storageListenerAttached = true;
}

/**
 * Inicializa `@sentry/react` de manera diferida únicamente si el usuario otorgó
 * consentimiento explícito para diagnósticos (`diagnostics === 'accepted'`).
 * Si el cliente ya fue inicializado previamente en la misma sesión y luego revocado,
 * lo reactiva (`options.enabled = true`) sin volver a llamar a `sdk.init()` para
 * no registrar listeners globales duplicados (SE-01).
 *
 * @returns {Promise<any | null>}
 */
export async function ensureSentryInitialized() {
    if (!canRunDiagnostics()) return null;
    ensureStorageListenerAttached();

    if (diagnosticsActive && sentrySdk && sentryClient) {
        return sentrySdk;
    }

    // Re-aceptación tras revocación en la misma sesión: reactivar cliente existente sin duplicar listeners
    if (sentrySdk && sentryClient) {
        const options = sentryClient.getOptions?.();
        if (options) {
            options.enabled = true;
        }
        diagnosticsActive = true;
        return sentrySdk;
    }

    if (sentryInitPromise) return sentryInitPromise;

    const generation = consentGeneration;
    const env = getEnvValues();
    const validation = resolveDiagnosticsValidation();
    if (!validation.allowed || !validation.environment) return null;

    sentryInitPromise = Promise.resolve().then(async () => {
        try {
            const mod = testOverrides?.loadSentry
                ? await testOverrides.loadSentry()
                : await import('@sentry/react');
            if (generation !== consentGeneration || !canRunDiagnostics()) return null;

            const sdk = mod?.default ?? mod;
            if (!sdk || typeof sdk.init !== 'function') return null;

            // Si durante la espera ya existía cliente reutilizable
            if (sentryClient) {
                const opts = sentryClient.getOptions?.();
                if (opts) opts.enabled = true;
                sentrySdk = sdk;
                diagnosticsActive = true;
                return sdk;
            }

            const integrations = [consentBoundaryIntegration()];
            if (typeof sdk.globalHandlersIntegration === 'function') {
                integrations.push(
                    sdk.globalHandlersIntegration({
                        onerror: true,
                        onunhandledrejection: true,
                    }),
                );
            }
            if (typeof sdk.dedupeIntegration === 'function') {
                integrations.push(sdk.dedupeIntegration());
            }
            if (typeof sdk.linkedErrorsIntegration === 'function') {
                integrations.push(sdk.linkedErrorsIntegration());
            }

            const customTransport = createConsentGatedTransportFactory(sdk);
            if (!customTransport) return null;

            const client = sdk.init({
                dsn: env.sentryDsn.trim(),
                release: String(env.release || `${SENTRY_RELEASE_PREFIX}${CURRENT_RELEASE_VERSION}`),
                environment: validation.environment,
                sendDefaultPii: false,
                defaultIntegrations: false,
                integrations,
                transport: customTransport,
                tracesSampleRate: 0,
                replaysSessionSampleRate: 0,
                replaysOnErrorSampleRate: 0,
                profilesSampleRate: 0,
                maxBreadcrumbs: 0,
                attachStacktrace: true,
                sendClientReports: false,
                autoSessionTracking: false,
                enableLogs: false,
                beforeSend: (event, hint) => {
                    if (!diagnosticsActive || hint?.[CAPTURE_GENERATION] !== consentGeneration) return null;
                    return handleSentryBeforeSend(event, hint);
                },
                beforeBreadcrumb: () => null,
            });

            const resolvedClient = client ?? sdk.getClient?.() ?? null;
            if (!resolvedClient) throw new Error('Diagnostics client initialization failed');

            if (generation !== consentGeneration || !canRunDiagnostics()) {
                try {
                    const opts = resolvedClient?.getOptions?.();
                    if (opts) opts.enabled = false;
                } catch {
                    // Ignorar desactivación tras revocación concurrente
                }
                sentrySdk = sdk;
                sentryClient = resolvedClient;
                diagnosticsActive = false;
                return null;
            }

            sentrySdk = sdk;
            sentryClient = resolvedClient;
            diagnosticsActive = true;
            return sdk;
        } catch {
            // A stale import can reject after a newer consent cycle initialized successfully.
            if (generation === consentGeneration) {
                diagnosticsActive = false;
                const failedClient = sentryClient;
                if (failedClient?.getOptions?.()) failedClient.getOptions().enabled = false;
            }
            return null;
        } finally {
            if (generation === consentGeneration) {
                sentryInitPromise = null;
            }
        }
    });

    return sentryInitPromise;
}

/**
 * Revoca de inmediato la captura y transmisión de diagnósticos a Sentry (SE-01).
 *  1. Incrementa `consentGeneration` e invalida cualquier inicialización o evento en curso.
 *  2. Desactiva síncronamente `client.getOptions().enabled = false` (sin llamar a `flush`, que
 *     en `@sentry/core` drenaría los eventos pendientes hacia la red en lugar de descartarlos).
 *  3. Aborta cualquier solicitud `fetch` en vuelo creada por el transporte de Sentry.
 */
export function stopDiagnostics() {
    consentGeneration += 1;
    sentryInitPromise = null;
    diagnosticsActive = false;
    abortInFlightTransportRequests();

    const activeClient = sentryClient ?? sentrySdk?.getClient?.();
    try {
        const options = activeClient?.getOptions?.();
        if (options) {
            options.enabled = false;
        }
    } catch {
        // Silencio garantizado
    }
}

/**
 * Sincroniza el estado de Sentry con la preferencia actual de diagnósticos.
 * @param {'accepted' | 'rejected' | 'pending'} status
 */
export async function syncDiagnosticsConsentState(status) {
    if (status === 'accepted') {
        await ensureSentryInitialized();
        return;
    }
    stopDiagnostics();
}

/**
 * Captura un error técnico de forma controlada y sanitizada cuando el consentimiento
 * de diagnósticos ya estaba activo en el momento en que ocurrió el error.
 * Nunca encola ni reenvía errores ocurridos antes de otorgar el consentimiento.
 *
 * @param {{
 *   error?: unknown,
 *   level?: 'error' | 'warning',
 *   errorCode?: string,
 *   errorMessage?: string,
 *   route?: string,
 *   componentStack?: string | null,
 *   context?: Record<string, unknown>,
 * }} payload
 * @returns {Promise<boolean>}
 */
export async function captureDiagnosticError(payload = {}) {
    if (!canRunDiagnostics()) return false;

    const generation = consentGeneration;
    const sdk = await ensureSentryInitialized();
    if (!sdk || !diagnosticsActive || generation !== consentGeneration || !canRunDiagnostics()) {
        return false;
    }

    try {
        const rawCode = typeof payload.errorCode === 'string' ? payload.errorCode : 'js/unhandled';
        const safeCode = ALLOWED_DIAGNOSTIC_ERROR_CODES.has(rawCode) ? rawCode : 'js/unhandled';
        const safeRoute = sanitizeAnalyticsPath(payload.route) || '/404';
        const rawScope =
            typeof payload.context?.scope === 'string' ? payload.context.scope : 'app';
        const safeScope = ALLOWED_SCOPES.has(rawScope) ? rawScope : 'app';

        let exceptionToCapture;
        if (payload.error instanceof Error) {
            // Evitar doble captura si el mismo objeto Error ya fue reportado manualmente
            if (/** @type {any} */ (payload.error).__unluSentryCaptured) {
                return false;
            }
            try {
                Object.defineProperty(payload.error, '__unluSentryCaptured', {
                    value: true,
                    enumerable: false,
                    configurable: true,
                });
            } catch {
                // Objeto Error congelado
            }
            exceptionToCapture = payload.error;
        } else {
            const rawType =
                payload.error &&
                typeof payload.error === 'object' &&
                'name' in payload.error &&
                typeof (/** @type {any} */ (payload.error).name) === 'string' &&
                ALLOWED_EXCEPTION_TYPES.has(/** @type {any} */ (payload.error).name)
                    ? /** @type {any} */ (payload.error).name
                    : 'Error';
            const safeMsg = sanitizeDiagnosticMessage(
                payload.errorMessage,
                safeCode,
                rawType,
            );
            exceptionToCapture = new Error(safeMsg);
            exceptionToCapture.name = rawType;
        }

        const captureContext = {
            level: payload.level === 'warning' ? 'warning' : 'error',
            tags: {
                error_code: safeCode,
                route: safeRoute,
                scope: safeScope,
            },
            extra: {
                errorCode: safeCode,
                route: safeRoute,
                scope: safeScope,
                ...(payload.componentStack ? { componentStack: payload.componentStack } : {}),
                ...(typeof payload.context?.offline === 'boolean'
                    ? { offline: payload.context.offline }
                    : {}),
                ...(typeof payload.context?.retries === 'number'
                    ? { retries: payload.context.retries }
                    : {}),
                ...(typeof payload.context?.source === 'string' &&
                ALLOWED_DIAGNOSTIC_SOURCES.has(payload.context.source)
                    ? { source: payload.context.source }
                    : {}),
                ...(typeof payload.context?.action === 'string' &&
                ALLOWED_DIAGNOSTIC_ACTIONS.has(payload.context.action)
                    ? { action: payload.context.action }
                    : {}),
            },
        };

        if (typeof sdk.captureException === 'function') {
            if (!diagnosticsActive || generation !== consentGeneration || !canRunDiagnostics()) {
                return false;
            }
            sdk.captureException(exceptionToCapture, captureContext);
            return true;
        }
        return false;
    } catch {
        return false;
    }
}
