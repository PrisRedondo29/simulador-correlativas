/**
 * @fileoverview Servicio de telemetría de errores con control de entorno,
 * throttling, sanitización de PII y despacho a PostHog (bajo consentimiento `analytics`)
 * y Sentry (bajo consentimiento `diagnostics`).
 *
 * Contratos de seguridad:
 *  - NUNCA lanza excepciones (fire-and-forget garantizado).
 *  - En DEV: imprime por consola de desarrollo con mensaje y contexto sanitizados.
 *  - En errores/advertencias: reporta el código de catálogo a PostHog (`trackErrorGA`, sujeto a consentimiento `analytics`)
 *    y envía diagnóstico técnico sanitizado a Sentry (`captureDiagnosticError`, sujeto a consentimiento `diagnostics`).
 *  - Sin persistencia de errores en Cloud Firestore (`app_logs` retirado en TRA-25).
 *  - Throttling: máx. 5 reportes por ventana de 60 s (evita inundación por bucles).
 *  - PII: elimina emails, teléfonos, tokens y campos sensibles del contexto y mensaje.
 */

import { trackErrorGA } from './analyticsService';
import { captureDiagnosticError, ALLOWED_DIAGNOSTIC_ERROR_CODES } from './sentryService';

// ─── Entorno ──────────────────────────────────────────────────────────────────
const IS_DEV = import.meta.env.DEV === true;

// ─── Niveles de log ───────────────────────────────────────────────────────────
export const LOG_LEVEL = Object.freeze({
    ERROR: /** @type {'error'} */ ('error'),
    WARNING: /** @type {'warning'} */ ('warning'),
    INFO: /** @type {'info'} */ ('info'),
});

/** @typedef {'error' | 'warning' | 'info'} LogLevel */

// ─── Throttle (máx. 5 reportes por 60 segundos) ───────────────────────────────
const THROTTLE_LIMIT = 5;
const THROTTLE_WINDOW = 60_000; // ms

const _throttle = {
    count: 0,
    windowStart: Date.now(),
};

/**
 * Resetea la ventana de throttle (utilidad para tests unitarios).
 */
export const resetLogThrottle = () => {
    _throttle.count = 0;
    _throttle.windowStart = Date.now();
};

/**
 * Devuelve true si el log puede reportarse dentro del límite de la ventana actual.
 * @returns {boolean}
 */
const canLog = () => {
    const now = Date.now();
    if (now - _throttle.windowStart >= THROTTLE_WINDOW) {
        _throttle.count = 0;
        _throttle.windowStart = now;
    }
    if (_throttle.count >= THROTTLE_LIMIT) return false;
    _throttle.count++;
    return true;
};

// ─── Sanitización de PII ──────────────────────────────────────────────────────

const PII_FIELDS = new Set([
    'email', 'phoneNumber', 'photoURL', 'displayName',
    'providerData', 'refreshToken', 'stsTokenManager',
    'accessToken', 'idToken', 'password', 'token', 'secret',
    'ip', 'ipAddress', 'creditCard', 'ssn',
    'dni', 'legajo', 'uid', 'userId', 'user_id',
    'alumno', 'nombre', 'apellido', 'materia', 'nota', 'notaFinal', 'rawText',
]);

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const PHONE_RE = /(\+?\d[\d\s\-().]{7,}\d)/g;

/**
 * Sanitiza un string: reemplaza emails y teléfonos por placeholders.
 * @param {string} str
 * @returns {string}
 */
export const sanitizeLogString = (str) =>
    String(str)
        .replace(EMAIL_RE, '[EMAIL]')
        .replace(PHONE_RE, '[PHONE]');

/**
 * Sanitiza un objeto de contexto:
 *  - Elimina campos PII por nombre
 *  - Mantiene solo primitivos (string, number, boolean) y hasta 10 claves
 *  - Sanitiza strings con regex y trunca strings largos
 *
 * @param {Record<string, unknown>} ctx
 * @returns {Record<string, string | number | boolean>}
 */
export const sanitizeLogContext = (ctx) => {
    /** @type {Record<string, string | number | boolean>} */
    const clean = {};
    let keyCount = 0;

    for (const [key, value] of Object.entries(ctx || {})) {
        if (keyCount >= 10) break;
        if (PII_FIELDS.has(key)) continue;
        if (typeof value === 'string') {
            clean[key] = sanitizeLogString(value).slice(0, 200);
            keyCount++;
        } else if (typeof value === 'number' || typeof value === 'boolean') {
            clean[key] = value;
            keyCount++;
        }
    }

    return clean;
};

/**
 * Sanitiza y recorta el componentStack de React.
 * @param {string | null | undefined} stack
 * @returns {string | null}
 */
export const sanitizeComponentStack = (stack) => {
    if (!stack || typeof stack !== 'string') return null;
    const cleaned = sanitizeLogString(stack).trim().slice(0, 950);
    return cleaned.length > 0 ? cleaned : null;
};

/**
 * Sanitiza el mensaje de error: quita emails/teléfonos y trunca el stack.
 * @param {string} msg
 * @returns {string}
 */
const sanitizeMessage = (msg) =>
    sanitizeLogString(String(msg))
        .replace(/\s+at\s+.+/g, '')
        .trim()
        .slice(0, 500);

/**
 * Extrae propiedades seguras de un error `unknown`.
 * @param {unknown} err
 * @returns {{ code: string, message: string }}
 */
const extractErrorInfo = (err) => {
    if (err && typeof err === 'object') {
        const record = /** @type {{ code?: unknown, message?: unknown }} */ (err);
        return {
            code: typeof record.code === 'string' ? record.code : 'js/unhandled',
            message: typeof record.message === 'string' ? record.message : String(err),
        };
    }
    return { code: 'js/unhandled', message: String(err) };
};

// ─── Escritura interna ────────────────────────────────────────────────────────

/**
 * Imprime en consola de desarrollo con nivel correcto.
 * SOLO se ejecuta en DEV.
 * @param {LogLevel} level
 * @param {string} errorCode
 * @param {string} errorMessage
 * @param {Record<string, string | number | boolean>} context
 */
const devLog = (level, errorCode, errorMessage, context) => {
    const prefix = `[LogService:${level.toUpperCase()}] ${errorCode}`;
    if (level === LOG_LEVEL.ERROR) { console.error(prefix, errorMessage, context); return; }
    if (level === LOG_LEVEL.WARNING) { console.warn(prefix, errorMessage, context); return; }
    console.info(prefix, errorMessage, context);
};

// ─── API pública ──────────────────────────────────────────────────────────────

/**
 * Registra un evento de telemetría de error o advertencia en PostHog (bajo consentimiento `analytics`)
 * y en Sentry (bajo consentimiento `diagnostics`).
 * Fire-and-forget garantizado: nunca lanza excepciones ni persiste errores en Firestore.
 *
 * @param {{
 *   level?:          LogLevel,
 *   errorCode?:      string,
 *   errorMessage?:   string,
 *   error?:          unknown,
 *   route?:          string,
 *   componentStack?: string | null,
 *   reportToSentry?: boolean,
 *   context?:        Record<string, unknown>,
 * }} params
 * @returns {void}
 */
export const writeLog = ({
    level = LOG_LEVEL.ERROR,
    errorCode = 'unknown',
    errorMessage = 'Sin detalle',
    error = null,
    route = typeof window !== 'undefined' ? (window.location?.pathname ?? '/') : '/',
    componentStack = null,
    reportToSentry,
    context = {},
}) => {
    if (!canLog()) return;

    const cleanMessage = sanitizeMessage(errorMessage) || 'Sin detalle';
    const cleanContext = sanitizeLogContext({ ...context, route });

    if (level !== LOG_LEVEL.INFO) {
        try {
            trackErrorGA({
                code: errorCode,
                fatal: level === LOG_LEVEL.ERROR,
            });
        } catch {
            // Silencio garantizado: el log nunca debe romper la UX.
        }

        // SE-06: Solo enviamos a Sentry errores reales (LOG_LEVEL.ERROR) o advertencias técnicas
        // explícitamente marcadas con reportToSentry: true y código técnico distinto de 'app/warning'
        const shouldSendToSentry = level === LOG_LEVEL.ERROR
            ? reportToSentry !== false
            : level === LOG_LEVEL.WARNING && reportToSentry === true &&
              errorCode !== 'app/warning' && ALLOWED_DIAGNOSTIC_ERROR_CODES.has(errorCode);

        if (shouldSendToSentry) {
            try {
                void captureDiagnosticError({
                    error,
                    level: level === LOG_LEVEL.WARNING ? LOG_LEVEL.WARNING : LOG_LEVEL.ERROR,
                    errorCode,
                    errorMessage: cleanMessage,
                    route,
                    componentStack,
                    context: cleanContext,
                });
            } catch {
                // Silencio garantizado
            }
        }
    }

    if (IS_DEV) {
        devLog(level, errorCode, cleanMessage, cleanContext);
    }
};

/**
 * Shorthand para loguear errores desde bloques `catch` o `ErrorBoundary`.
 * Extrae solo `code` y `message` del error — nunca el objeto completo sin sanitizar.
 *
 * @param {unknown} err
 * @param {{
 *   route?: string,
 *   errorCode?: string,
 *   componentStack?: string | null,
 *   reportToSentry?: boolean,
 *   context?: Record<string, unknown>,
 * }} [opts]
 * @returns {void}
 */
export const logError = (err, opts = {}) => {
    const { code, message } = extractErrorInfo(err);
    const { errorCode: overrideCode, ...restOpts } = opts;
    writeLog({
        level: LOG_LEVEL.ERROR,
        errorCode: overrideCode || code,
        errorMessage: message,
        error: err,
        ...restOpts,
    });
};

/**
 * Shorthand para advertencias no críticas.
 *
 * @param {string} message
 * @param {{ route?: string, errorCode?: string, reportToSentry?: boolean, context?: Record<string, unknown> }} [opts]
 * @returns {void}
 */
export const logWarning = (message, opts = {}) => {
    writeLog({
        level: LOG_LEVEL.WARNING,
        errorCode: 'app/warning',
        errorMessage: message,
        ...opts,
    });
};
