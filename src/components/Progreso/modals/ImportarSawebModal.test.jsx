// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';

const mockExtractTextFromPdfFile = vi.fn();
vi.mock('../../../utils/pdfTextExtractor', () => ({
    extractTextFromPdfFile: (...args) => mockExtractTextFromPdfFile(...args),
}));

const mockTrackSawebImportFailed = vi.fn();
vi.mock('../../../services/analyticsService', () => ({
    trackSawebImportFailed: (...args) => mockTrackSawebImportFailed(...args),
}));

const mockAddToast = vi.fn();
vi.mock('@heroui/react', () => ({
    addToast: (...args) => mockAddToast(...args),
    Modal: ({ isOpen, children }) => (isOpen ? <div role="dialog">{children}</div> : null),
    ModalContent: ({ children }) => (
        <div>{typeof children === 'function' ? children(() => {}) : children}</div>
    ),
    ModalHeader: ({ children }) => <div>{children}</div>,
    ModalBody: ({ children }) => <div>{children}</div>,
    ModalFooter: ({ children }) => <div>{children}</div>,
    Chip: ({ children }) => <span>{children}</span>,
    Button: ({ children, onPress, isDisabled }) => (
        <button type="button" onClick={onPress} disabled={isDisabled}>
            {children}
        </button>
    ),
}));

import ImportarSawebModal from './ImportarSawebModal';

describe('ImportarSawebModal - Telemetría Zero-PII ante fallos de importación (B-01)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        cleanup();
    });

    it('emite trackSawebImportFailed una sola vez sin enviar nombre de archivo ni texto del PDF cuando el PDF está dañado o vacío', async () => {
        mockExtractTextFromPdfFile.mockRejectedValueOnce(new Error('Corrupt PDF 40123456.pdf'));

        const { container } = render(
            <ImportarSawebModal
                isOpen={true}
                onOpenChange={() => {}}
                plan="17.14"
                materias={[{ codigo: '11071', nombre: 'Intro', anio: 1, cuatrimestre: 1 }]}
                onApplyImport={() => {}}
            />,
        );

        const input = container.querySelector('input[type="file"]');
        const fakeFile = new File(['%PDF-corrupt'], 'Analitico_DNI_40123456.pdf', {
            type: 'application/pdf',
        });

        fireEvent.change(input, { target: { files: [fakeFile] } });

        await waitFor(() => {
            expect(mockTrackSawebImportFailed).toHaveBeenCalledTimes(1);
        });
        expect(mockTrackSawebImportFailed).toHaveBeenCalledWith({
            origin: 'mis_materias',
            errorCategory: 'pdf_read_error',
        });

        // Caso 2: PDF sin texto legible (escaneado / vacío)
        mockExtractTextFromPdfFile.mockResolvedValueOnce({ text: '   ', numPages: 1 });
        fireEvent.change(input, { target: { files: [fakeFile] } });

        await waitFor(() => {
            expect(mockTrackSawebImportFailed).toHaveBeenCalledTimes(2);
        });
        expect(mockTrackSawebImportFailed).toHaveBeenLastCalledWith({
            origin: 'mis_materias',
            errorCategory: 'empty_pdf_text',
        });

        // Caso 3: PDF con texto pero sin materias del plan detectadas (no duplica evento)
        mockExtractTextFromPdfFile.mockResolvedValueOnce({
            text: 'Documento ajeno sin códigos de materias UNLu',
            numPages: 1,
        });
        fireEvent.change(input, { target: { files: [fakeFile] } });

        await waitFor(() => {
            expect(mockTrackSawebImportFailed).toHaveBeenCalledTimes(3);
        });
        expect(mockTrackSawebImportFailed).toHaveBeenLastCalledWith({
            origin: 'mis_materias',
            errorCategory: 'no_subjects_matched',
        });
    });
});
