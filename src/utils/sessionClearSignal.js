const SESSION_CLEAR_SIGNAL_VERSION = 1;
const SESSION_CLEAR_REASONS = new Set(['logout', 'identity-change']);
export const SESSION_CLEAR_SIGNAL_KEY_PREFIX = 'unlu_session_cleared:v1:';
let signalSequence = 0;

function createSignalId() {
    signalSequence += 1;
    const randomId =
        typeof globalThis.crypto?.randomUUID === 'function'
            ? globalThis.crypto.randomUUID()
            : `${Math.random().toString(36).slice(2)}-${signalSequence}`;
    return `${randomId}-${signalSequence}`;
}

/**
 * @param {{ reason: 'logout' | 'identity-change', previousUid?: string | null, targetUid?: string | null }} signal
 */
export function createSessionClearSignal({ reason, previousUid = null, targetUid = null }) {
    if (!SESSION_CLEAR_REASONS.has(reason)) {
        throw new Error('Motivo de limpieza de sesión inválido.');
    }

    return JSON.stringify({
        version: SESSION_CLEAR_SIGNAL_VERSION,
        signalId: createSignalId(),
        reason,
        previousUid,
        targetUid,
    });
}

/** @param {unknown} rawSignal */
export function parseSessionClearSignal(rawSignal) {
    if (typeof rawSignal !== 'string') return null;
    try {
        const signal = JSON.parse(rawSignal);
        if (
            !signal ||
            signal.version !== SESSION_CLEAR_SIGNAL_VERSION ||
            typeof signal.signalId !== 'string' ||
            !SESSION_CLEAR_REASONS.has(signal.reason) ||
            (signal.previousUid !== null && typeof signal.previousUid !== 'string') ||
            (signal.targetUid !== null && typeof signal.targetUid !== 'string')
        ) {
            return null;
        }
        return signal;
    } catch {
        return null;
    }
}

export function getSessionClearSignalStorageKey(signalId) {
    return `${SESSION_CLEAR_SIGNAL_KEY_PREFIX}${signalId}`;
}

/**
 * Firebase's current identity is authoritative when storage events race auth events.
 * A signal for A must preserve any already-authenticated identity other than A.
 */
/**
 * @param {{ reason: 'logout' | 'identity-change', previousUid: string | null, targetUid: string | null } | null} signal
 * @param {{ firebaseUid?: string | null, memoryUid?: string | null }} [session]
 * @returns {'ignore' | 'preserve-current' | 'adopt-current' | 'invalidate-previous'}
 */
export function getSessionClearDisposition(signal, { firebaseUid = null, memoryUid = null } = {}) {
    if (!signal) return 'ignore';

    if (signal.reason === 'identity-change' && firebaseUid === signal.targetUid && firebaseUid) {
        return memoryUid === firebaseUid ? 'preserve-current' : 'adopt-current';
    }

    if (firebaseUid && firebaseUid !== signal.previousUid) {
        return memoryUid === firebaseUid ? 'preserve-current' : 'adopt-current';
    }

    return 'invalidate-previous';
}
