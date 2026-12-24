import { describe, expect, it } from 'vitest';
import {
    createSessionClearSignal,
    getSessionClearDisposition,
    parseSessionClearSignal,
} from './sessionClearSignal';

describe('sessionClearSignal - recepción entre identidades', () => {
    it('un receptor con Firebase B conserva B ante una señal de cambio A→B', () => {
        const signal = parseSessionClearSignal(
            createSessionClearSignal({
                reason: 'identity-change',
                previousUid: 'uid-A',
                targetUid: 'uid-B',
            }),
        );

        // Dos receptores aislados pueden observar estados locales distintos al llegar la señal.
        const tabAlreadyOnB = getSessionClearDisposition(signal, {
            firebaseUid: 'uid-B',
            memoryUid: 'uid-B',
        });
        const tabStillOnA = getSessionClearDisposition(signal, {
            firebaseUid: 'uid-B',
            memoryUid: 'uid-A',
        });

        expect(tabAlreadyOnB).toBe('preserve-current');
        expect(tabStillOnA).toBe('adopt-current');
    });

    it('un logout de A invalida A, pero conserva una sesión Firebase B válida', () => {
        const signal = parseSessionClearSignal(
            createSessionClearSignal({ reason: 'logout', previousUid: 'uid-A' }),
        );

        expect(getSessionClearDisposition(signal, {
            firebaseUid: 'uid-A',
            memoryUid: 'uid-A',
        })).toBe('invalidate-previous');
        expect(getSessionClearDisposition(signal, {
            firebaseUid: 'uid-B',
            memoryUid: 'uid-B',
        })).toBe('preserve-current');
    });
});
