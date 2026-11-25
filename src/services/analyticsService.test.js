// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import storageRepository, { STORAGE_KEYS } from './storageRepository';
import { CURRENT_RELEASE_VERSION } from '../config/releaseNotes';
import {
    __resetAnalyticsStateForTests,
    __setAnalyticsTestOverrides,
    getAnalyticsConsent,
    getAnalyticsEnvironmentMetadata,
    handlePostHogBeforeSend,
    sanitizeEventProperties,
    setAnalyticsConsent,
    syncAnalyticsAuthUser,
    track,
    trackActiveFeatureTime,
    trackCloudSyncResult,
    trackPageView,
    trackProyeccionEgreso,
} from './analyticsService';

function createFakePostHog() {
    return {
        init: vi.fn(),
        capture: vi.fn(),
        identify: vi.fn(),
        reset: vi.fn(),
        register: vi.fn(),
        opt_out_capturing: vi.fn(),
    };
}

describe('analyticsService - PostHog Cloud EU, separación de entornos, consentimiento opt-in e identificación', () => {
    let fakePostHog;
    let loadPostHogMock;

    beforeEach(() => {
        window.localStorage.clear();
        window.sessionStorage.clear();
        window.location.href = 'http://localhost:5173/';
        __resetAnalyticsStateForTests();
        fakePostHog = createFakePostHog();
        loadPostHogMock = vi.fn(async () => ({ default: fakePostHog }));
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: 'local',
                allowedHostsEnv: '',
                deploymentBranch: 'dev',
                deploymentCommit: '6df768c',
                isTestEnv: false,
            }),
        });
    });

    afterEach(() => {
        __setAnalyticsTestOverrides(null);
        __resetAnalyticsStateForTests();
    });

    it('no inicializa PostHog ni emite eventos ni persiste identificadores antes del consentimiento opt-in', async () => {
        expect(getAnalyticsConsent()).toBe('pending');

        await trackPageView({ path: '/mis-materias', title: 'Mis Materias' });
        await track('onboarding_completed', { plan: '17.14', method: 'manual', marked_count: 3 });

        expect(loadPostHogMock).not.toHaveBeenCalled();
        expect(fakePostHog.init).not.toHaveBeenCalled();
        expect(fakePostHog.capture).not.toHaveBeenCalled();
        expect(storageRepository.getAnalyticsFirstSeen()).toBeNull();
    });

    it('al aceptar opt-in en entorno local inicializa con before_send, registra app_environment y app_version y emite $pageview sin duplicar', async () => {
        await trackPageView({ path: '/simulador', title: 'Simulador' });
        expect(fakePostHog.capture).not.toHaveBeenCalled();

        await setAnalyticsConsent('accepted');

        expect(getAnalyticsConsent()).toBe('accepted');
        expect(fakePostHog.init).toHaveBeenCalledWith(
            'phc_test_public_key',
            expect.objectContaining({
                api_host: 'https://eu.i.posthog.com',
                autocapture: false,
                disable_session_recording: true,
                enable_heatmaps: false,
                capture_pageview: false,
                capture_pageleave: false,
                capture_performance: false,
                persistence: 'localStorage',
                person_profiles: 'identified_only',
                before_send: expect.any(Function),
            }),
        );
        // Confirma que sanitize_properties deprecado fue reemplazado por before_send
        const initConfig = fakePostHog.init.mock.calls[0][1];
        expect(initConfig.sanitize_properties).toBeUndefined();

        expect(fakePostHog.register).toHaveBeenCalledWith(
            expect.objectContaining({
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: '6df768c',
                user_tenure: 'new_to_app',
                auth_state: 'anonymous',
            }),
        );
        expect(storageRepository.getAnalyticsFirstSeen()?.userTenure).toBe('new_to_app');
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'first_visit_recorded',
            expect.objectContaining({
                user_tenure: 'new_to_app',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: '6df768c',
            }),
        );
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            '$pageview',
            expect.objectContaining({
                page_path: '/simulador',
                page_title: 'Simulador',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );

        // Re-navegar a la misma ruta no duplica $pageview
        const pageviewCallsBefore = fakePostHog.capture.mock.calls.filter(
            ([name]) => name === '$pageview',
        ).length;
        await trackPageView({ path: '/simulador', title: 'Simulador' });
        const pageviewCallsAfter = fakePostHog.capture.mock.calls.filter(
            ([name]) => name === '$pageview',
        ).length;
        expect(pageviewCallsAfter).toBe(pageviewCallsBefore);
    });

    it('soporta entornos preview y production válidos e incluye app_environment y app_version sin exponer metadatos git en production', async () => {
        // 1. Entorno preview válido
        window.location.href = 'https://mi-avance-academico-git-dev-priscila.vercel.app/mis-materias';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_preview_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: 'preview',
                allowedHostsEnv: 'mi-avance-academico-*.vercel.app',
                deploymentBranch: 'dev',
                deploymentCommit: 'abcdef123456',
                isTestEnv: false,
            }),
        });

        await setAnalyticsConsent('accepted');
        await track('pdf_exported', { plan: '17.14', pdf_type: 'planilla_progreso' });

        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'pdf_exported',
            expect.objectContaining({
                plan: '17.14',
                pdf_type: 'planilla_progreso',
                app_environment: 'preview',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: 'abcdef123456',
            }),
        );

        // 2. Entorno production válido (no adjunta deployment_branch ni deployment_commit)
        __resetAnalyticsStateForTests();
        fakePostHog.capture.mockClear();
        window.location.href = 'https://mi-avance-academico.vercel.app/mis-materias';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_prod_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: 'production',
                allowedHostsEnv: 'mi-avance-academico.vercel.app,trayectoria.codesunlu.tech',
                deploymentBranch: 'main',
                deploymentCommit: '999999',
                isTestEnv: false,
            }),
        });

        expect(getAnalyticsEnvironmentMetadata()).toEqual({
            app_environment: 'production',
            app_version: CURRENT_RELEASE_VERSION,
        });

        await track('pdf_exported', { plan: '17.14', pdf_type: 'planilla_progreso' });
        const prodCallProps = fakePostHog.capture.mock.calls.find(
            ([name]) => name === 'pdf_exported',
        )?.[1];
        expect(prodCallProps).toMatchObject({
            plan: '17.14',
            app_environment: 'production',
            app_version: CURRENT_RELEASE_VERSION,
        });
        expect(prodCallProps.deployment_branch).toBeUndefined();
        expect(prodCallProps.deployment_commit).toBeUndefined();
    });

    it('bloquea inicialización ante entorno ausente, inválido, discrepancia entorno/hostname, host no autorizado o Vitest', async () => {
        // Caso A: Entorno ausente
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: '',
                allowedHostsEnv: 'localhost',
                isTestEnv: false,
            }),
        });
        await setAnalyticsConsent('accepted');
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso B: Entorno inválido
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: 'staging',
                allowedHostsEnv: 'localhost',
                isTestEnv: false,
            }),
        });
        await track('pdf_exported', { plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso C: Discrepancia entre entorno declarado (production) y hostname actual (localhost)
        window.location.href = 'http://localhost:5173/';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: 'production',
                allowedHostsEnv: 'mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        });
        await track('pdf_exported', { plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso D: Discrepancia inversa (entorno local en hostname productivo)
        window.location.href = 'https://mi-avance-academico.vercel.app/';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: 'local',
                allowedHostsEnv: 'mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        });
        await track('pdf_exported', { plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso E: Hostname no autorizado en preview
        window.location.href = 'https://clon-no-autorizado.vercel.app/';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: 'preview',
                allowedHostsEnv: 'mi-avance-academico-git-dev.vercel.app',
                isTestEnv: false,
            }),
        });
        await track('pdf_exported', { plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso F: Vitest (isTestEnv: true) bloquea siempre sin realizar llamadas de red
        window.location.href = 'http://localhost:5173/';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://eu.i.posthog.com',
                analyticsEnvironment: 'local',
                allowedHostsEnv: '',
                isTestEnv: true,
            }),
        });
        await track('pdf_exported', { plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();
    });

    it('distingue usuario histórico previo a PostHog cuando ya existía uso en localStorage', async () => {
        window.localStorage.setItem(STORAGE_KEYS.PLAN_ACTIVO, '17.14');

        await setAnalyticsConsent('accepted');

        expect(storageRepository.getAnalyticsFirstSeen()?.userTenure).toBe('returning_pre_analytics');
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'first_visit_recorded',
            expect.objectContaining({
                user_tenure: 'returning_pre_analytics',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );
    });

    it('al rechazar o revocar detiene capturas, limpia ph_* y first_seen pero conserva unlu_analytics_consent:v1', async () => {
        await setAnalyticsConsent('accepted');
        window.localStorage.setItem('ph_phc_test_public_key_posthog', '{"distinct_id":"anon-1"}');

        await setAnalyticsConsent('rejected');

        expect(fakePostHog.opt_out_capturing).toHaveBeenCalledTimes(1);
        expect(fakePostHog.reset).toHaveBeenCalledTimes(1);
        expect(window.localStorage.getItem('ph_phc_test_public_key_posthog')).toBeNull();
        expect(storageRepository.getAnalyticsFirstSeen()).toBeNull();
        expect(getAnalyticsConsent()).toBe('rejected');

        await track('pdf_exported', { plan: '17.14' });
        expect(loadPostHogMock).toHaveBeenCalledTimes(1);
    });

    it('reconcilia sesión de Firebase Auth restaurada antes de aceptar y evita fusionar cuentas distintas', async () => {
        syncAnalyticsAuthUser('uid-A');
        await setAnalyticsConsent('accepted');

        expect(fakePostHog.identify).toHaveBeenCalledWith(
            'uid-A',
            expect.objectContaining({
                auth_state: 'authenticated',
                has_google_account: true,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );

        // Cambio a otra cuenta Google uid-B en el mismo navegador -> reset() antes de identify(uid-B)
        syncAnalyticsAuthUser('uid-B');
        expect(fakePostHog.reset).toHaveBeenCalledTimes(1);
        expect(fakePostHog.identify).toHaveBeenLastCalledWith(
            'uid-B',
            expect.objectContaining({
                auth_state: 'authenticated',
                has_google_account: true,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );

        // Logout -> reset() pero mantiene preferencia de consentimiento
        syncAnalyticsAuthUser(null);
        expect(fakePostHog.reset).toHaveBeenCalledTimes(2);
        expect(getAnalyticsConsent()).toBe('accepted');
    });

    it('elimina propiedades PII prohibidas, sanitiza URLs y preserva $set/$set_once e inyección de entorno en before_send', () => {
        const sanitized = sanitizeEventProperties({
            plan: '17.14',
            uid: 'secret-uid',
            email: 'alumno@unlu.edu.ar',
            dni: '40123456',
            nota: 9,
            search_term: 'analisis',
            $current_url: 'https://mi-avance-academico.vercel.app/simulador?dni=123&utm_source=ig',
            $set: {
                auth_state: 'authenticated',
                has_google_account: true,
                email: 'leak@unlu.edu.ar',
            },
            $set_once: {
                first_plan: '17.14',
                dni: '12345678',
            },
        });

        expect(sanitized).toEqual({
            plan: '17.14',
            $current_url: 'https://mi-avance-academico.vercel.app/simulador?utm_source=ig',
            $set: {
                auth_state: 'authenticated',
                has_google_account: true,
            },
            $set_once: {
                first_plan: '17.14',
            },
        });

        const processedEvent = handlePostHogBeforeSend({
            uuid: '018f0000-0000-7000-8000-000000000001',
            event: '$identify',
            timestamp: '2026-11-25T15:00:00.000Z',
            properties: {
                token: 'phc_test_public_key',
                distinct_id: 'uid-A',
                $anon_distinct_id: 'anon-uuid-1',
                $device_id: 'dev-uuid-1',
                email: 'forbidden@unlu.edu.ar',
                $set: {
                    auth_state: 'authenticated',
                    has_google_account: true,
                    nombre: 'Secreto',
                },
            },
            $set: {
                auth_state: 'authenticated',
                has_google_account: true,
                dni: '40111222',
                legajo: '123456',
            },
            $set_once: {
                initial_tenure: 'new_to_app',
                correo: 'secret@unlu.edu.ar',
            },
        });

        expect(processedEvent).toEqual({
            uuid: '018f0000-0000-7000-8000-000000000001',
            event: '$identify',
            timestamp: '2026-11-25T15:00:00.000Z',
            properties: {
                token: 'phc_test_public_key',
                distinct_id: 'uid-A',
                $anon_distinct_id: 'anon-uuid-1',
                $device_id: 'dev-uuid-1',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: '6df768c',
                $set: {
                    auth_state: 'authenticated',
                    has_google_account: true,
                },
            },
            $set: {
                auth_state: 'authenticated',
                has_google_account: true,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: '6df768c',
            },
            $set_once: {
                initial_tenure: 'new_to_app',
            },
        });
    });

    it('verifica contrato completo de first_visit_recorded, first_action_completed (único entre recargas), feature_active_time, simulator_completed y cloud_sync_result con metadatos de entorno', async () => {
        await setAnalyticsConsent('accepted');

        // 1. first_visit_recorded emitido una única vez
        const firstVisitCalls = () =>
            fakePostHog.capture.mock.calls.filter(([name]) => name === 'first_visit_recorded');
        expect(firstVisitCalls()).toHaveLength(1);

        // 2. simulator_completed dispara first_action_completed una única vez
        await trackProyeccionEgreso({
            plan: '17.14',
            semestres_totales: 8,
            anio_proyeccion: 2029,
            isTransition: false,
        });
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'simulator_completed',
            expect.objectContaining({
                plan: '17.14',
                semesters_total: 8,
                projected_year: 2029,
                is_transition: false,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );
        expect(
            fakePostHog.capture.mock.calls.filter(([name]) => name === 'first_action_completed'),
        ).toHaveLength(1);

        // Simular recarga de página: first_visit_recorded y first_action_completed NO se repiten
        __resetAnalyticsStateForTests();
        await setAnalyticsConsent('accepted');
        await trackProyeccionEgreso({
            plan: '17.14',
            semestres_totales: 9,
            anio_proyeccion: 2030,
            isTransition: true,
        });
        expect(firstVisitCalls()).toHaveLength(1);
        expect(
            fakePostHog.capture.mock.calls.filter(([name]) => name === 'first_action_completed'),
        ).toHaveLength(1);

        // 3. feature_active_time y cloud_sync_result sin PII y con metadatos obligatorios
        await trackActiveFeatureTime({
            route: '/simulador',
            feature: 'simulador',
            activeSeconds: 42,
        });
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'feature_active_time',
            expect.objectContaining({
                route: '/simulador',
                feature: 'simulador',
                active_seconds: 42,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );

        await trackCloudSyncResult({ result: 'synced', origin: 'manual' });
        await trackCloudSyncResult({
            result: 'conflict_resolved',
            resolution: 'use_remote',
            origin: 'manual',
        });
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'cloud_sync_result',
            expect.objectContaining({
                result: 'synced',
                origin: 'manual',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'cloud_sync_result',
            expect.objectContaining({
                result: 'conflict_resolved',
                resolution: 'use_remote',
                origin: 'manual',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );
    });
});
