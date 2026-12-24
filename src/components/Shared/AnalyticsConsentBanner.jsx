import React, { useEffect, useState } from 'react';
import { Button, Switch } from '@heroui/react';
import { Link } from 'react-router-dom';
import {
    acceptAllPrivacyConsent,
    getPrivacyConsentState,
    isPrivacyConsentBannerPending,
    rejectAllPrivacyConsent,
    updatePrivacyConsent,
} from '../../services/privacyConsentService';
import { subscribeStorageChanges } from '../../services/storageRepository';

/**
 * Banner discreto y no bloqueante para consentimiento modular opt-in v2.0.0:
 *  - `analytics`: Analítica de uso del producto (PostHog Cloud US).
 *  - `diagnostics`: Diagnósticos técnicos de errores (Sentry).
 *
 * Principios UX y privacidad:
 *  - Se muestra mientras alguna categoría esté en `'pending'`.
 *  - Ofrece con igual jerarquía visual de acción: "Aceptar todo", "Rechazar todo" y "Personalizar preferencias".
 *  - Al abrir "Personalizar preferencias", ninguna categoría sin autorización previa aparece preseleccionada.
 */
export default function AnalyticsConsentBanner() {
    const [consentState, setConsentState] = useState(() => getPrivacyConsentState());
    const [isPending, setIsPending] = useState(() => isPrivacyConsentBannerPending());
    const [isCustomizing, setIsCustomizing] = useState(false);
    const [customSelection, setCustomSelection] = useState(() => ({
        analytics: consentState.categories.analytics === 'accepted',
        diagnostics: consentState.categories.diagnostics === 'accepted',
    }));
    const [isSaving, setIsSaving] = useState(false);

    useEffect(() => {
        return subscribeStorageChanges(() => {
            const nextState = getPrivacyConsentState();
            setConsentState(nextState);
            setIsPending(isPrivacyConsentBannerPending());
            setCustomSelection({
                analytics: nextState.categories.analytics === 'accepted',
                diagnostics: nextState.categories.diagnostics === 'accepted',
            });
        });
    }, []);

    if (!isPending) return null;

    const handleAcceptAll = async () => {
        if (isSaving) return;
        setIsSaving(true);
        try {
            const next = await acceptAllPrivacyConsent();
            setConsentState(next);
            setIsPending(false);
            setIsCustomizing(false);
        } finally {
            setIsSaving(false);
        }
    };

    const handleRejectAll = async () => {
        if (isSaving) return;
        setIsSaving(true);
        try {
            const next = await rejectAllPrivacyConsent();
            setConsentState(next);
            setIsPending(false);
            setIsCustomizing(false);
        } finally {
            setIsSaving(false);
        }
    };

    const handleSaveCustom = async () => {
        if (isSaving) return;
        setIsSaving(true);
        try {
            const next = await updatePrivacyConsent({
                analytics: customSelection.analytics ? 'accepted' : 'rejected',
                diagnostics: customSelection.diagnostics ? 'accepted' : 'rejected',
            });
            setConsentState(next);
            setIsPending(false);
            setIsCustomizing(false);
        } finally {
            setIsSaving(false);
        }
    };

    const handleToggleCustomize = () => {
        if (!isCustomizing) {
            // Sin preselección manipulativa: solo aparece activo lo que ya tuviese consentimiento v2 explícito
            setCustomSelection({
                analytics: consentState.categories.analytics === 'accepted',
                diagnostics: consentState.categories.diagnostics === 'accepted',
            });
        }
        setIsCustomizing((prev) => !prev);
    };

    return (
        <aside
            aria-label="Preferencias de privacidad y telemetría opcional"
            className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-5 sm:w-[430px] z-40 rounded-2xl bg-white dark:bg-[#161D24] border border-[#E2E8F0] dark:border-[#2A3540] shadow-lg p-4 flex flex-col gap-3"
        >
            <div className="flex items-start gap-2.5">
                <span className="w-8 h-8 rounded-xl bg-[#ECFDF5] dark:bg-[#102A20] text-[#005A36] dark:text-[#6EE7B7] border border-[#A7F3D0] dark:border-[#1E4D38] flex items-center justify-center shrink-0">
                    <i className="fa-solid fa-shield-halved text-xs" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-xs font-bold text-[#1E293B] dark:text-[#F1F5F9] leading-snug">
                        Preferencias de privacidad y mejoras (v2.0.0)
                    </p>
                    <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
                        Podés elegir por separado si autorizás analítica de uso (PostHog Cloud US) y diagnósticos técnicos de errores (Sentry). Al revocar una opción se detienen futuras capturas, pero no se elimina lo ya enviado. Podés cambiarlo en Configuración o leer el{' '}
                        <Link to="/legal" className="font-semibold text-[#005A36] dark:text-[#6EE7B7] hover:underline">
                            Aviso legal y privacidad
                        </Link>
                        .
                    </p>
                </div>
            </div>

            {isCustomizing && (
                <div
                    role="group"
                    aria-label="Categorías de consentimiento opcional"
                    className="rounded-xl bg-[#F8FAFC] dark:bg-[#1E2730] border border-[#E2E8F0] dark:border-[#2A3540] p-3 flex flex-col gap-2.5"
                >
                    <div className="flex items-start justify-between gap-3">
                        <div className="space-y-0.5 min-w-0">
                            <p className="text-xs font-semibold text-[#1E293B] dark:text-[#F1F5F9]">
                                Analítica de uso (PostHog US)
                            </p>
                            <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] leading-snug">
                                Mide navegación general, uso de funciones y rendimiento Web Vitals para mejorar la experiencia.
                            </p>
                        </div>
                        <Switch
                            size="sm"
                            color="success"
                            aria-label="Activar analítica de uso"
                            isSelected={customSelection.analytics}
                            isDisabled={isSaving}
                            onValueChange={(checked) =>
                                setCustomSelection((prev) => ({ ...prev, analytics: checked }))
                            }
                        />
                    </div>

                    <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2A3540] flex items-start justify-between gap-3">
                        <div className="space-y-0.5 min-w-0">
                            <p className="text-xs font-semibold text-[#1E293B] dark:text-[#F1F5F9]">
                                Diagnósticos técnicos (Sentry)
                            </p>
                            <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] leading-snug">
                                Envía reportes técnicos sanitizados cuando ocurre un fallo inesperado para poder corregirlo.
                            </p>
                        </div>
                        <Switch
                            size="sm"
                            color="success"
                            aria-label="Activar diagnósticos técnicos"
                            isSelected={customSelection.diagnostics}
                            isDisabled={isSaving}
                            onValueChange={(checked) =>
                                setCustomSelection((prev) => ({ ...prev, diagnostics: checked }))
                            }
                        />
                    </div>
                </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <Button
                    size="sm"
                    variant="light"
                    isDisabled={isSaving}
                    onPress={handleToggleCustomize}
                    className="h-8 px-2.5 text-xs font-medium text-[#475569] dark:text-[#CBD5E1]"
                >
                    {isCustomizing ? 'Ocultar opciones' : 'Personalizar preferencias'}
                </Button>

                <div className="flex items-center gap-2 ml-auto">
                    <Button
                        size="sm"
                        variant="bordered"
                        isDisabled={isSaving}
                        onPress={handleRejectAll}
                        className="h-8 px-3 text-xs font-semibold rounded-xl border-[#CBD5E1] dark:border-[#334155] text-[#334155] dark:text-[#CBD5E1]"
                    >
                        Rechazar todo
                    </Button>
                    {isCustomizing ? (
                        <Button
                            size="sm"
                            color="primary"
                            isLoading={isSaving}
                            onPress={handleSaveCustom}
                            className="h-8 px-3.5 text-xs font-semibold rounded-xl bg-[#005A36] dark:bg-[#2E8B63] text-white"
                        >
                            Guardar selección
                        </Button>
                    ) : (
                        <Button
                            size="sm"
                            color="primary"
                            isLoading={isSaving}
                            onPress={handleAcceptAll}
                            className="h-8 px-3.5 text-xs font-semibold rounded-xl bg-[#005A36] dark:bg-[#2E8B63] text-white"
                        >
                            Aceptar todo
                        </Button>
                    )}
                </div>
            </div>
        </aside>
    );
}
