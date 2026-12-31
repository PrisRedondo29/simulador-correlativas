// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';

let mockAuth;
vi.mock('../../context/AuthContext', () => ({ useAuth: () => mockAuth }));
vi.mock('@heroui/react', () => ({
    addToast: vi.fn(),
    Modal: ({ isOpen, children }) => (isOpen ? <div role="dialog">{children}</div> : null),
    ModalContent: ({ children }) => <div>{children}</div>,
    ModalHeader: ({ children }) => <div>{children}</div>,
    ModalBody: ({ children }) => <div>{children}</div>,
    ModalFooter: ({ children }) => <div>{children}</div>,
    Button: ({ children, onPress, isDisabled }) => (
        <button type="button" disabled={isDisabled} onClick={onPress}>
            {children}
        </button>
    ),
}));

import SignOutDialog from './SignOutDialog';

const onClose = vi.fn();
const onSignedOut = vi.fn();
const setup = () => render(<SignOutDialog isOpen onClose={onClose} onSignedOut={onSignedOut} />);
const click = async (name) => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
};

describe('SignOutDialog', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuth = {
            syncState: { isOnline: true },
            saveToCloud: vi.fn().mockResolvedValue({ status: 'synced' }),
            signOut: vi.fn().mockResolvedValue({ ok: true }),
            exportBackupJson: vi.fn(),
            pendingAccountDeletion: null,
        };
    });
    afterEach(() => cleanup());

    it('cancelar no guarda ni cierra la sesión', async () => {
        setup();
        await click('Cancelar');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(mockAuth.signOut).not.toHaveBeenCalled();
        expect(mockAuth.saveToCloud).not.toHaveBeenCalled();
    });

    it('guarda primero y recién después cierra la sesión, sin forzar el descarte', async () => {
        setup();
        await click('Guardar y cerrar sesión');
        expect(mockAuth.signOut).toHaveBeenCalledWith();
        expect(mockAuth.saveToCloud.mock.invocationCallOrder[0]).toBeLessThan(
            mockAuth.signOut.mock.invocationCallOrder[0],
        );
        expect(onSignedOut).toHaveBeenCalledTimes(1);
    });

    it('si falla el guardado, la sesión sigue abierta y muestra el error', async () => {
        mockAuth.saveToCloud.mockResolvedValue({ status: 'error', message: 'Sin permisos' });
        setup();
        await click('Guardar y cerrar sesión');
        expect(mockAuth.signOut).not.toHaveBeenCalled();
        expect(screen.getByRole('alert').textContent).toBe('Sin permisos');
    });

    it('si hay un conflicto, se cierra para dejar lugar a SyncModal sin cerrar la sesión', async () => {
        mockAuth.saveToCloud.mockResolvedValue({ status: 'conflict' });
        setup();
        await click('Guardar y cerrar sesión');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(mockAuth.signOut).not.toHaveBeenCalled();
    });

    it('cerrar sin guardar pide el descarte de forma explícita', async () => {
        setup();
        await click('Cerrar sin guardar');
        expect(mockAuth.signOut).toHaveBeenCalledWith({ discardUnsynced: true });
        expect(mockAuth.saveToCloud).not.toHaveBeenCalled();
    });

    it('sin internet deshabilita el guardado y permite descargar un respaldo', async () => {
        mockAuth.syncState = { isOnline: false };
        setup();
        expect(screen.getByRole('button', { name: 'Guardar y cerrar sesión' }).disabled).toBe(true);
        await click('Descargar respaldo');
        expect(mockAuth.exportBackupJson).toHaveBeenCalledTimes(1);
    });
});
