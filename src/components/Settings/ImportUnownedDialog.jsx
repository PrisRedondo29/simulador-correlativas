import React from 'react';
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Button } from '@heroui/react';
import PropTypes from 'prop-types';

/** Confirmación para importar un respaldo que no dice a qué cuenta pertenece. */
export default function ImportUnownedDialog({ isOpen, onConfirm, onCancel }) {
    return (
        <Modal
            isOpen={isOpen}
            onClose={onCancel}
            placement="center"
            backdrop="blur"
            hideCloseButton
            classNames={{
                base: 'bg-white dark:bg-[#161D24] border border-[#E2E8F0] dark:border-[#2A3540] rounded-2xl',
            }}
        >
            <ModalContent>
                <ModalHeader className="text-base font-bold text-[#1E293B] dark:text-[#F1F5F9]">
                    Este respaldo no tiene una cuenta asociada
                </ModalHeader>
                <ModalBody>
                    <p className="text-sm text-[#475569] dark:text-[#CBD5E1] leading-relaxed">
                        Se exportó sin iniciar sesión o con una versión anterior. Si lo importás, reemplaza
                        el avance de este dispositivo. Antes guardamos una copia.
                    </p>
                </ModalBody>
                <ModalFooter>
                    <Button variant="light" onPress={onCancel} className="font-semibold text-xs h-10 rounded-xl">
                        Cancelar
                    </Button>
                    <Button
                        color="primary"
                        onPress={onConfirm}
                        className="font-semibold text-xs h-10 rounded-xl bg-[#005A36] dark:bg-[#2E8B63] text-white"
                    >
                        Importar
                    </Button>
                </ModalFooter>
            </ModalContent>
        </Modal>
    );
}

ImportUnownedDialog.propTypes = {
    isOpen: PropTypes.bool.isRequired,
    onConfirm: PropTypes.func.isRequired,
    onCancel: PropTypes.func.isRequired,
};
