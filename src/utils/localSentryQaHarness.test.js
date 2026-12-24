// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import storageRepository, { STORAGE_KEYS } from '../services/storageRepository';
import { installLocalSentryQaHarness, registerQaErrorBoundaryTrigger } from './localSentryQaHarness';
import { logError, logWarning } from '../services/logService';

vi.mock('../services/logService', () => ({ logError: vi.fn(), logWarning: vi.fn(), resetLogThrottle: vi.fn() }));

describe('Local Sentry QA harness', () => {
    beforeEach(() => {
        window.localStorage.clear();
        window.location.href = 'http://localhost:5173/';
        delete window.__UNLU_QA_SENTRY__;
        vi.stubEnv('DEV', true);
        vi.clearAllMocks();
    });
    afterEach(() => {
        registerQaErrorBoundaryTrigger(null);
        delete window.__UNLU_QA_SENTRY__;
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });
    it('is unavailable in production, preview and nonlocal development', () => {
        vi.stubEnv('DEV', false);
        expect(installLocalSentryQaHarness()).toBeNull();
        vi.stubEnv('DEV', true);
        window.location.href = 'https://preview.vercel.app/';
        expect(installLocalSentryQaHarness()).toBeNull();
        expect(window.__UNLU_QA_SENTRY__).toBeUndefined();
    });
    it('implements category decisions, reinstallation and legacy migration without academic mutations', async () => {
        storageRepository.setRaw(STORAGE_KEYS.PLAN_ACTIVO, '17.14');
        const qa = installLocalSentryQaHarness();
        expect(qa).toBe(window.__UNLU_QA_SENTRY__);
        expect(qa.getState().privacyConsent.categories).toEqual({ analytics: 'pending', diagnostics: 'pending' });
        await qa.acceptAll();
        expect(qa.getState().privacyConsent.categories).toEqual({ analytics: 'accepted', diagnostics: 'accepted' });
        await qa.setCategory('diagnostics', 'rejected');
        expect(qa.getState().privacyConsent.categories).toEqual({ analytics: 'accepted', diagnostics: 'rejected' });
        await qa.setConsent({ analytics: 'rejected', diagnostics: 'accepted' });
        expect(installLocalSentryQaHarness().getState().privacyConsent.categories).toEqual({ analytics: 'rejected', diagnostics: 'accepted' });
        await qa.rejectAll();
        expect(qa.getState().privacyConsent.categories).toEqual({ analytics: 'rejected', diagnostics: 'rejected' });
        await qa.simulateLegacyV1('accepted');
        expect(qa.getState().privacyConsent.categories).toEqual({ analytics: 'pending', diagnostics: 'pending' });
        await qa.simulateLegacyV1('rejected');
        expect(qa.getState().privacyConsent.categories).toEqual({ analytics: 'rejected', diagnostics: 'rejected' });
        expect(storageRepository.getRaw(STORAGE_KEYS.PLAN_ACTIVO)).toBe('17.14');
    });
    it('manual/error-boundary/warning triggers use synthetic data without database persistence flags', () => {
        const trigger = vi.fn();
        registerQaErrorBoundaryTrigger(trigger);
        const qa = installLocalSentryQaHarness();
        qa.triggerManualError();
        expect(logError).toHaveBeenCalledWith(
            expect.any(TypeError),
            expect.objectContaining({
                errorCode: 'sync/upload-failed',
                context: expect.objectContaining({ scope: 'sync', source: 'cloud-sync', action: 'upload-snapshot' }),
            }),
        );
        expect(logError.mock.calls[0][1].persistToDatabase).toBeUndefined();
        qa.triggerWarning();
        expect(logWarning).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ route: '/mis-materias?dni=42987654' }));
        qa.triggerErrorBoundary('page');
        qa.triggerErrorBoundary('app');
        expect(trigger.mock.calls).toEqual([
            ['page', 'QA Synthetic Page ErrorBoundary Crash: alumno Juan Perez legajo 154321 nota 10'],
            ['app', 'QA Synthetic App ErrorBoundary Crash: DNI 42987654 Juan Perez'],
        ]);
    });
    it('schedules a global exception and rejected promise', () => {
        const callbacks = [];
        vi.spyOn(globalThis, 'setTimeout').mockImplementation(fn => { callbacks.push(fn); return 1; });
        const reject = vi.spyOn(Promise, 'reject').mockReturnValue(Promise.resolve());
        const qa = installLocalSentryQaHarness();
        qa.triggerGlobalError();
        qa.triggerUnhandledRejection();
        expect(callbacks).toHaveLength(2);
        expect(callbacks[0]).toThrow(ReferenceError);
        callbacks[1]();
        expect(reject).toHaveBeenCalledWith(expect.any(Error));
    });
});
