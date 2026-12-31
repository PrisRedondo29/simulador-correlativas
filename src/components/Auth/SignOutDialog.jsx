import React, { useState } from 'react';
import {
    Modal,
    ModalBody,
    ModalContent,
    ModalFooter,
    ModalHeader,
    Button,
    addToast,
} from '@heroui/react';
import PropTypes from 'prop-types';
import { useAuth } from '../../context/AuthContext';

/**
 * Aviso previo al cierre de sesión cuando hay cambios que todavía no están en la nube.
 * Mientras la persona no elija, no se cierra la sesión ni se borra nada.
 */
export default function SignOutDialog({ isOpen, onClose, onSignedOut }) {
    const { syncState, saveToCloud, signOut, exportBackupJson, pendingAccountDeletion } = useAuth();
    const [busyAction, setBusyAction] = useState(null);
    const [error, setError] = useState(null);
    const isOffline = !syncState.isOnline;

    const close = () => {
        setError(null);
        onClose();
    };

    const finish = () => {
        close();
        onSignedOut();
    };

    const handleSaveAndSignOut = async () => {
        setBusyAction('save');
        setError(null);
        try {
            const saved = await saveToCloud();
            if (saved.status === 'conflict') {
                // SyncModal toma la posta: la sesión sigue abierta hasta resolverlo.
                close();
                return;
            }
            if (saved.status !== 'synced') {
                setError(
                    saved.message || 'No se pudo guardar en la nube. La sesión sigue abierta y no se borró nada.',
                );
                return;
            }
            const res = await signOut();
            if (res.ok) finish();
            else setError('Hay cambios nuevos sin guardar. La sesión sigue abierta y no se borró nada.');
        } catch {
            setError('No se pudo guardar en la nube. La sesión sigue abierta y no se borró nada.');
        } finally {
            setBusyAction(null);
        }
    };

    const handleDiscard = async () => {
        setBusyAction('discard');
        try {
            await signOut({ discardUnsynced: true });
            finish();
        } finally {
            setBusyAction(null);
        }
    };

    const handleExport = () => {
        exportBackupJson();
        addToast({
            title: 'Respaldo descargado',
            description: 'Se exportó el archivo JSON con todos tus planes, notas y Mi Agenda.',
            color: 'success',
        });
    };

    return (
        <Modal
            isOpen={isOpen}
            onClose={close}
            placement="center"
            backdrop="blur"
            isDismissable={!busyAction}
            hideCloseButton
            classNames={{
                base: 'bg-white dark:bg-[#161D24] border border-[#E2E8F0] dark:border-[#2A3540] rounded-2xl',
            }}
        >
            <ModalContent>
                <ModalHeader className="text-base font-bold text-[#1E293B] dark:text-[#F1F5F9]">
                    Tenés cambios sin guardar en la nube
                </ModalHeader>
                <ModalBody className="space-y-2">
                    <p className="text-sm text-[#475569] dark:text-[#CBD5E1] leading-relaxed">
                        Al cerrar sesión se borra la copia de este dispositivo. Si no los guardás, esos
                        cambios se pierden.
                    </p>
                    {isOffline && (
                        <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                            Ahora no tenés conexión. Podés descargar un respaldo o cancelar y guardar más tarde.
                        </p>
                    )}
                    <button
                        type="button"
                        onClick={handleExport}
                        className="self-start inline-flex items-center gap-1.5 text-xs font-semibold text-[#005A36] dark:text-[#6EE7B7] hover:underline py-1 cursor-pointer"
                    >
                        <i className="fa-solid fa-download text-[11px]" aria-hidden="true" />
                        Descargar respaldo
                    </button>
                    {error && (
                        <div
                            role="alert"
                            className="text-xs rounded-xl px-3 py-2 bg-[#FEE2E2]/80 dark:bg-[#2D1619] text-[#991B1B] dark:text-[#FCA5A5] border border-[#FECACA] dark:border-[#7F1D1D]/60"
                        >
                            {error}
                        </div>
                    )}
                </ModalBody>
                <ModalFooter className="flex-col sm:flex-row gap-2">
                    <Button
                        variant="light"
                        isDisabled={Boolean(busyAction)}
                        onPress={close}
                        className="w-full sm:w-auto font-semibold text-xs h-10 rounded-xl"
                    >
                        Cancelar
                    </Button>
                    <Button
                        variant="flat"
                        color="danger"
                        isDisabled={Boolean(busyAction)}
                        isLoading={busyAction === 'discard'}
                        onPress={handleDiscard}
                        className="w-full sm:w-auto font-semibold text-xs h-10 rounded-xl"
                    >
                        Cerrar sin guardar
                    </Button>
                    {!pendingAccountDeletion && (
                        <Button
                            color="primary"
                            isDisabled={Boolean(busyAction) || isOffline}
                            isLoading={busyAction === 'save'}
                            onPress={handleSaveAndSignOut}
                            className="w-full sm:w-auto font-semibold text-xs h-10 rounded-xl bg-[#005A36] dark:bg-[#2E8B63] text-white"
                        >
                            Guardar y cerrar sesión
                        </Button>
                    )}
                </ModalFooter>
            </ModalContent>
        </Modal>
    );
}

SignOutDialog.propTypes = {
    isOpen: PropTypes.bool.isRequired,
    onClose: PropTypes.func.isRequired,
    onSignedOut: PropTypes.func.isRequired,
};
