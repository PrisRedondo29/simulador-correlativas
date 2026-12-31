// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

const planData = vi.hoisted(() => ({ cargandoPlan: false }));

vi.mock('@heroui/react', () => ({
    Spinner: () => <span>Cargando</span>,
    useDisclosure: () => {
        const [isOpen, setIsOpen] = React.useState(false);
        const onOpen = React.useCallback(() => setIsOpen(true), []);
        return { isOpen, onOpen, onOpenChange: setIsOpen };
    },
}));
vi.mock('../context/PlanContext', () => ({
    useActivePlan: () => ({ plan: '17.14', setPlan: vi.fn() }),
    usePlanCapabilities: () => ({ policy: { carrera: 'Sistemas' } }),
}));
vi.mock('../hooks/usePlanData', () => ({
    default: () => ({
        materias: [{ codigo: '1' }],
        progreso: {},
        progresoDetalles: {},
        cargandoPlan: planData.cargandoPlan,
    }),
}));
vi.mock('../hooks/Progreso/useProgresoDashboard', () => ({
    default: function useProgresoDashboard() {
        const [isSawebImportOpen, setOpen] = React.useState(false);
        const onSawebImportOpen = React.useCallback(() => setOpen(true), []);
        return {
            kpis: {},
            expandedYears: [],
            yearGroups: [],
            isSawebImportOpen,
            onSawebImportOpen,
            onSawebImportOpenChange: setOpen,
        };
    },
}));
vi.mock('../components/Progreso/ProgresoTotal', () => ({ default: () => null }));
vi.mock('../components/Progreso/ProgresoSearchFilters', () => ({ default: () => null }));
vi.mock('../components/Progreso/MateriasList', () => ({ default: () => null }));
vi.mock('../components/Progreso/MateriaContextPanel', () => ({ default: () => null }));
vi.mock('../components/Progreso/LeyendaEstados', () => ({ default: () => null }));
vi.mock('../components/Progreso/modals/PlanSelectionModal', () => ({ default: () => null }));
vi.mock('../components/Tutorial/InteractiveTourOverlay', () => ({
    default: ({ autoStartPaused }) => (
        <span data-testid="tour">{autoStartPaused ? 'en pausa' : 'habilitado'}</span>
    ),
}));
vi.mock('../components/Progreso/modals/ImportarSawebModal', () => ({
    default: ({ isOpen, onOpenChange }) =>
        isOpen ? (
            <div role="dialog" aria-label="SAWeb">
                <button type="button" onClick={() => onOpenChange(false)}>Cerrar</button>
            </div>
        ) : null,
}));
vi.mock('../components/Progreso/modals/ExportarPlanillaPDFModal', () => ({
    default: ({ isOpen, onOpenChange }) =>
        isOpen ? (
            <div role="dialog" aria-label="PDF">
                <button type="button" onClick={() => onOpenChange(false)}>Cerrar</button>
            </div>
        ) : null,
}));

import Progreso from './Progreso';

function StateSpy() {
    return <span data-testid="state">{JSON.stringify(useLocation().state)}</span>;
}

const ui = (state) => (
    <MemoryRouter initialEntries={[{ pathname: '/mis-materias', state }]}>
        <StateSpy />
        <Progreso />
    </MemoryRouter>
);

describe('Progreso - accesos directos por location.state', () => {
    beforeEach(() => {
        planData.cargandoPlan = false;
    });
    afterEach(cleanup);

    it.each([
        ['openSawebImport', 'SAWeb'],
        ['openExportPdf', 'PDF'],
    ])('%s abre solo su modal, limpia el pedido y no reaparece al cerrarlo', (key, dialogName) => {
        render(ui({ [key]: true, soloIncompletas: true }));

        expect(screen.getAllByRole('dialog')).toHaveLength(1);
        expect(screen.getByRole('dialog', { name: dialogName })).toBeTruthy();
        expect(JSON.parse(screen.getByTestId('state').textContent)).toEqual({ soloIncompletas: true });
        expect(screen.getByTestId('tour').textContent).toBe('en pausa');

        fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByTestId('tour').textContent).toBe('habilitado');
    });

    it('espera a que cargue el plan antes de abrir la planilla PDF', () => {
        planData.cargandoPlan = true;
        const { rerender } = render(ui({ openExportPdf: true }));
        expect(screen.queryByRole('dialog')).toBeNull();

        planData.cargandoPlan = false;
        rerender(ui({ openExportPdf: true }));
        expect(screen.getByRole('dialog', { name: 'PDF' })).toBeTruthy();
    });

    it('sin pedido en el estado no abre ningún modal', () => {
        render(ui(null));
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
