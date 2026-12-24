/**
 * @fileoverview Arnés temporal y exclusivamente local (DEV-only) para validación manual
 * de Consentimiento Modular v2.0.0 y Diagnósticos Sentry (SE-05 / TRA-25).
 *
 * Garantías:
 *  - Solo se carga cuando `import.meta.env.DEV === true` y en hostnames locales (`localhost` / `127.0.0.1`).
 *  - Eliminado por completo del bundle de producción mediante tree-shaking de Vite (`if (import.meta.env.DEV)`).
 *  - Ningún error genera escrituras en Cloud Firestore (`app_logs` fue retirado en TRA-25).
 */

import storageRepository, { STORAGE_KEYS } from '../services/storageRepository';
import {
    acceptAllPrivacyConsent,
    getPrivacyConsentState,
    rejectAllPrivacyConsent,
    setPrivacyCategoryConsent,
    updatePrivacyConsent,
} from '../services/privacyConsentService';
import { canRunDiagnostics, resetLogThrottleForQa } from './localSentryQaHelpers';
import { logError, logWarning, resetLogThrottle } from '../services/logService';

const SYNTHETIC_SENSITIVE_MESSAGE =
    'Fallo en alumno Juan Ignacio Perez legajo 154321 DNI 42987654 materia 11071 Introducción a la Programación nota 10 email juan.perez@unlu.edu.ar token eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiJ1aWQtc2VjcmV0byJ9.sig SAWEB: HISTORIA ACADEMICA COMPLETA';

const SYNTHETIC_PAGE_CRASH_MESSAGE =
    'QA Synthetic Page ErrorBoundary Crash: alumno Juan Perez legajo 154321 nota 10';

const SYNTHETIC_APP_CRASH_MESSAGE =
    'QA Synthetic App ErrorBoundary Crash: DNI 42987654 Juan Perez';

/** @type {((scope: 'page' | 'app', message: string) => void) | null} */
let errorBoundaryTrigger = null;

/**
 * Registra el callback interno para disparar un error de renderizado controlado en ErrorBoundary.
 * @param {((scope: 'page' | 'app', message: string) => void) | null} fn
 */
export function registerQaErrorBoundaryTrigger(fn) {
    errorBoundaryTrigger = fn;
}

/**
 * Instala `window.__UNLU_QA_SENTRY__` únicamente en desarrollo local.
 */
export function installLocalSentryQaHarness() {
    if (!import.meta.env.DEV || typeof window === 'undefined') return null;
    const host = window.location?.hostname || '';
    if (host !== 'localhost' && host !== '127.0.0.1') return null;

    const api = {
        /**
         * Devuelve el estado actual de consentimiento y diagnósticos.
         */
        getState() {
            return {
                privacyConsent: getPrivacyConsentState(),
                legacyV1: window.localStorage.getItem(STORAGE_KEYS.ANALYTICS_CONSENT),
                canRunDiagnostics: canRunDiagnostics(),
                pathname: window.location.pathname,
            };
        },

        /**
         * Configura ambas categorías o una individual.
         * @param {{ analytics?: 'accepted' | 'rejected' | 'pending', diagnostics?: 'accepted' | 'rejected' | 'pending' }} categories
         */
        async setConsent(categories) {
            return updatePrivacyConsent(categories);
        },

        /**
         * Cambia una sola categoría ('analytics' | 'diagnostics').
         * @param {'analytics' | 'diagnostics'} category
         * @param {'accepted' | 'rejected'} status
         */
        async setCategory(category, status) {
            return setPrivacyCategoryConsent(category, status);
        },

        async acceptAll() {
            return acceptAllPrivacyConsent();
        },

        async rejectAll() {
            return rejectAllPrivacyConsent();
        },

        /**
         * Simula un estado legacy `unlu_analytics_consent:v1` eliminando el registro v2
         * para probar la migración en caliente o tras recargar la página.
         * @param {'accepted' | 'rejected' | null} legacyStatus
         */
        async simulateLegacyV1(legacyStatus) {
            await rejectAllPrivacyConsent();
            storageRepository.remove(STORAGE_KEYS.PRIVACY_CONSENT);
            if (legacyStatus === 'accepted' || legacyStatus === 'rejected') {
                storageRepository.setRaw(STORAGE_KEYS.ANALYTICS_CONSENT, legacyStatus);
            } else {
                storageRepository.remove(STORAGE_KEYS.ANALYTICS_CONSENT);
            }
            return this.getState();
        },

        /**
         * Reinicia las ventanas locales de throttling/deduplicación para poder ejecutar casos consecutivos en QA.
         */
        resetThrottles() {
            resetLogThrottle();
            resetLogThrottleForQa();
            return true;
        },

        /**
         * 1. Captura manual vía `logError` con payload sintético sensible.
         */
        triggerManualError() {
            this.resetThrottles();
            const err = new TypeError(SYNTHETIC_SENSITIVE_MESSAGE);
            logError(err, {
                errorCode: 'sync/upload-failed',
                route: '/simulador?dni=42987654&legajo=154321&token=secreto#privado',
                context: {
                    scope: 'sync',
                    source: 'cloud-sync',
                    action: 'upload-snapshot',
                    offline: false,
                    retries: 1,
                    dni: '42987654',
                    legajo: '154321',
                    alumno: 'Juan Ignacio Perez',
                    materia: '11071 - Introducción a la Programación',
                    notaFinal: 10,
                },
            });
            return 'Disparado: logError manual con PII sintética';
        },

        /**
         * 2. Advertencia no crítica vía `logWarning` (verifica SE-06: NO debe enviarse a Sentry).
         */
        triggerWarning() {
            this.resetThrottles();
            logWarning(`Advertencia no crítica con PII: ${SYNTHETIC_SENSITIVE_MESSAGE}`, {
                route: '/mis-materias?dni=42987654',
            });
            return 'Disparado: logWarning (SE-06: no debe generar evento en Sentry)';
        },

        /**
         * 3. Excepción global no manejada (`window.onerror` -> `globalHandlersIntegration`).
         */
        triggerGlobalError() {
            this.resetThrottles();
            setTimeout(() => {
                throw new ReferenceError(`Uncaught global error: ${SYNTHETIC_SENSITIVE_MESSAGE}`);
            }, 10);
            return 'Disparado: Excepción global asíncrona (window.onerror en 10ms)';
        },

        /**
         * 4. Promesa rechazada no manejada (`unhandledrejection` -> `globalHandlersIntegration`).
         */
        triggerUnhandledRejection() {
            this.resetThrottles();
            setTimeout(() => {
                Promise.reject(
                    new Error(`Unhandled rejection: ${SYNTHETIC_SENSITIVE_MESSAGE}`),
                );
            }, 10);
            return 'Disparado: Promise.reject no manejado (unhandledrejection en 10ms)';
        },

        /**
         * 5. Error de renderizado en `ErrorBoundary`.
         * @param {'page' | 'app'} [scope]
         */
        triggerErrorBoundary(scope = 'page') {
            this.resetThrottles();
            if (typeof errorBoundaryTrigger === 'function') {
                const resolvedScope = scope === 'app' ? 'app' : 'page';
                const message =
                    resolvedScope === 'app'
                        ? SYNTHETIC_APP_CRASH_MESSAGE
                        : SYNTHETIC_PAGE_CRASH_MESSAGE;
                errorBoundaryTrigger(resolvedScope, message);
                return `Disparado: ErrorBoundary (scope="${resolvedScope}")`;
            }
            return 'ErrorBoundary trigger no disponible en esta vista';
        },
    };

    // @ts-ignore — Propiedad global exclusiva de diagnóstico local en DEV
    window.__UNLU_QA_SENTRY__ = api;
    return api;
}
