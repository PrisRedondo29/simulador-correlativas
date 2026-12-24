import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockTrackErrorGA = vi.fn();
const mockCaptureDiagnosticError = vi.fn();

vi.mock('./analyticsService', () => ({
    trackErrorGA: (...args) => mockTrackErrorGA(...args),
}));

vi.mock('./sentryService', async (importOriginal) => ({
    ...(await importOriginal()),
    captureDiagnosticError: (...args) => mockCaptureDiagnosticError(...args),
}));

import * as logServiceModule from './logService';
import {
    LOG_LEVEL,
    logError,
    logWarning,
    resetLogThrottle,
    sanitizeComponentStack,
    sanitizeLogContext,
    sanitizeLogString,
    writeLog,
} from './logService';

describe('logService - Telemetría PostHog y Sentry con sanitización PII, throttling y sin escrituras en Firestore', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetLogThrottle();
    });

    it('sanitiza emails, teléfonos y descarta campos PII del contexto', () => {
        expect(sanitizeLogString('Error para alumno@unlu.edu.ar tel +54 11 5555-4444')).toBe(
            'Error para [EMAIL] tel [PHONE]',
        );

        const clean = sanitizeLogContext({
            email: 'secreto@unlu.edu.ar',
            token: 'abc',
            displayName: 'Nombre',
            dni: '42987654',
            legajo: '154321',
            alumno: 'Juan Perez',
            materia: '11071',
            notaFinal: 10,
            rawText: 'SAWEB',
            route: '/mis-materias',
            retries: 2,
            offline: true,
            nested: { ignored: true },
        });

        expect(clean).toEqual({
            route: '/mis-materias',
            retries: 2,
            offline: true,
        });

        expect(sanitizeComponentStack('in Component tel +54 11 4444-5555')).toBe(
            'in Component tel [PHONE]',
        );
    });

    it('SE-06: envía errores a PostHog y Sentry, pero excluye logWarning de Sentry por defecto salvo reportToSentry=true con código técnico autorizado', () => {
        logError({ code: 'sync/failed', message: 'Falló para user@unlu.edu.ar at file.js:12' });
        expect(mockTrackErrorGA).toHaveBeenCalledWith({
            code: 'sync/failed',
            fatal: true,
        });
        expect(mockCaptureDiagnosticError).toHaveBeenCalledTimes(1);
        expect(mockCaptureDiagnosticError).toHaveBeenCalledWith(
            expect.objectContaining({
                level: 'error',
                errorCode: 'sync/failed',
                errorMessage: 'Falló para [EMAIL]',
            }),
        );

        mockCaptureDiagnosticError.mockClear();
        logWarning('Aviso con tel 11-4444-5555');
        expect(mockTrackErrorGA).toHaveBeenLastCalledWith({
            code: 'app/warning',
            fatal: false,
        });
        expect(mockCaptureDiagnosticError).not.toHaveBeenCalled();

        // Si se solicita explícitamente reportToSentry: true con código técnico autorizado, sí se envía
        writeLog({
            level: LOG_LEVEL.WARNING,
            errorCode: 'sync/offline',
            errorMessage: 'Advertencia técnica justificada',
            reportToSentry: true,
        });
        expect(mockCaptureDiagnosticError).toHaveBeenCalledTimes(1);
        expect(mockCaptureDiagnosticError).toHaveBeenCalledWith(
            expect.objectContaining({
                level: 'warning',
                errorCode: 'sync/offline',
            }),
        );

        mockTrackErrorGA.mockClear();
        mockCaptureDiagnosticError.mockClear();
        writeLog({ level: LOG_LEVEL.INFO, errorCode: 'info/test', errorMessage: 'Solo info' });
        expect(mockTrackErrorGA).not.toHaveBeenCalled();
        expect(mockCaptureDiagnosticError).not.toHaveBeenCalled();
    });

    it('aplica throttling (máx. 5 reportes por ventana) para evitar tormentas de errores', () => {
        for (let i = 0; i < 8; i++) {
            logError(new Error(`Error ${i}`));
        }
        expect(mockTrackErrorGA).toHaveBeenCalledTimes(5);
        expect(mockCaptureDiagnosticError).toHaveBeenCalledTimes(5);
    });

    it('no reporta advertencias genéricas o con códigos fuera del catálogo aunque tengan reportToSentry=true', () => {
        for (const errorCode of ['app/warning', 'unknown', 'JuanPerez']) {
            resetLogThrottle();
            writeLog({
                level: LOG_LEVEL.WARNING,
                errorCode,
                errorMessage: 'synthetic',
                reportToSentry: true,
            });
        }
        expect(mockCaptureDiagnosticError).not.toHaveBeenCalled();
    });

    it('no expone funciones de persistencia en Firestore tras retirar app_logs (TRA-25)', () => {
        expect('persistAppLogToFirestore' in logServiceModule).toBe(false);
        expect('sanitizeFirestoreLogContext' in logServiceModule).toBe(false);
    });
});
