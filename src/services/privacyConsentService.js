/**
 * @fileoverview Orquestador centralizado de consentimiento modular de privacidad (v2.0.0).
 * Separa las decisiones de privacidad del usuario de la inicialización/revocación de cada proveedor:
 *  - `analytics`: Analítica de uso del producto (PostHog Cloud US).
 *  - `diagnostics`: Diagnósticos técnicos de errores (Sentry Cloud US).
 *
 * Garantías:
 *  - Fuente única de persistencia en `storageRepository` (`unlu_privacy_consent:v2`).
 *  - Ambas categorías desactivadas mientras no exista autorización explícita (`'accepted'`).
 *  - Aceptación histórica de PostHog v1 (`unlu_analytics_consent:v1 === 'accepted'`) NO autoriza Sentry
 *    y requiere renovación informada en v2.0.0.
 *  - Rechazo histórico v1 (`unlu_analytics_consent:v1 === 'rejected'`) se respeta para ambas categorías.
 */

import storageRepository from './storageRepository';
import { syncAnalyticsConsentState } from './analyticsService';
import { syncDiagnosticsConsentState } from './sentryService';

/** @typedef {import('../types/domain').PrivacyConsentCategory} PrivacyConsentCategory */
/** @typedef {import('../types/domain').PrivacyConsentStatus} PrivacyConsentStatus */
/** @typedef {import('../types/domain').PrivacyConsentCategories} PrivacyConsentCategories */
/** @typedef {import('../types/domain').PrivacyConsentState} PrivacyConsentState */

/**
 * Devuelve el estado completo y versionado del consentimiento modular.
 * @returns {PrivacyConsentState}
 */
export function getPrivacyConsentState() {
    return storageRepository.getPrivacyConsent();
}

/**
 * Indica si existe alguna categoría pendiente de decisión explícita para mostrar el banner inicial.
 * @returns {boolean}
 */
export function isPrivacyConsentBannerPending() {
    return storageRepository.isPrivacyConsentPending();
}

/**
 * Obtiene el estado de consentimiento de una categoría (`'analytics' | 'diagnostics'`).
 * @param {PrivacyConsentCategory} category
 * @returns {PrivacyConsentStatus}
 */
export function getCategoryConsent(category) {
    return storageRepository.getCategoryConsent(category);
}

/**
 * Actualiza ambas categorías o un subconjunto y sincroniza inmediatamente los proveedores.
 * @param {Partial<PrivacyConsentCategories>} categories
 * @returns {Promise<PrivacyConsentState>}
 */
export async function updatePrivacyConsent(categories) {
    storageRepository.setPrivacyConsent(categories);
    const nextState = storageRepository.getPrivacyConsent();

    await Promise.all([
        syncAnalyticsConsentState(nextState.categories.analytics),
        syncDiagnosticsConsentState(nextState.categories.diagnostics),
    ]);

    return nextState;
}

/**
 * Activa ambas categorías (`Aceptar todo`).
 * @returns {Promise<PrivacyConsentState>}
 */
export function acceptAllPrivacyConsent() {
    return updatePrivacyConsent({
        analytics: 'accepted',
        diagnostics: 'accepted',
    });
}

/**
 * Desactiva ambas categorías (`Rechazar todo`).
 * @returns {Promise<PrivacyConsentState>}
 */
export function rejectAllPrivacyConsent() {
    return updatePrivacyConsent({
        analytics: 'rejected',
        diagnostics: 'rejected',
    });
}

/**
 * Actualiza una única categoría desde Configuración y sincroniza su proveedor correspondiente.
 * @param {PrivacyConsentCategory} category
 * @param {'accepted' | 'rejected'} status
 * @returns {Promise<PrivacyConsentState>}
 */
export async function setPrivacyCategoryConsent(category, status) {
    if (status !== 'accepted' && status !== 'rejected') {
        return storageRepository.getPrivacyConsent();
    }

    storageRepository.setCategoryConsent(category, status);
    const nextState = storageRepository.getPrivacyConsent();

    if (category === 'analytics') {
        await syncAnalyticsConsentState(nextState.categories.analytics);
    } else if (category === 'diagnostics') {
        await syncDiagnosticsConsentState(nextState.categories.diagnostics);
    }

    return nextState;
}

/**
 * Inicializa de forma diferida únicamente los proveedores que ya cuenten con consentimiento válido
 * persistido en el navegador al arrancar la aplicación.
 * @returns {Promise<void>}
 */
export async function initializeConsentedProviders() {
    const state = storageRepository.getPrivacyConsent();
    if (state.categories.diagnostics === 'accepted') {
        await syncDiagnosticsConsentState('accepted');
    }
}
