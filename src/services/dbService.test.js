import { describe, expect, it, vi } from 'vitest';
import { commitAcademicBundleTransaction } from './dbService';
import { createEmptyAcademicBundle } from '../utils/Sync/syncStateMachine';

describe('dbService - control de sesión en transacciones académicas', () => {
    it('no ejecuta transaction.set si la sesión termina mientras espera transaction.get', async () => {
        let sessionActive = true;
        const transactionSet = vi.fn();
        const transactionGet = vi.fn(async () => {
            sessionActive = false;
            return {
                exists: () => false,
                data: () => undefined,
            };
        });
        const runTransactionFn = vi.fn(async (_db, updateFunction) =>
            updateFunction({ get: transactionGet, set: transactionSet }),
        );
        const result = await commitAcademicBundleTransaction(
            'uid-A',
            createEmptyAcademicBundle(),
            {
                expectedRevision: 0,
                email: 'a@unlu.edu.ar',
                canCommit: () => sessionActive,
                deps: {
                    runTransactionFn,
                    docFn: (_db, collection, id) => ({ collection, id }),
                    firestoreDb: {},
                    serverTimestampFn: () => 'timestamp',
                },
            },
        );

        expect(runTransactionFn).toHaveBeenCalledOnce();
        expect(transactionGet).toHaveBeenCalledOnce();
        expect(transactionSet).not.toHaveBeenCalled();
        expect(result.status).toBe('error');
        expect(result.code).toBe('sync/session-ended');
    });
});
