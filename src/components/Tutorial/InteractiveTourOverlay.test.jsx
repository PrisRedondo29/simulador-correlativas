// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import InteractiveTourOverlay from './InteractiveTourOverlay';
import storageRepository from '../../services/storageRepository';
import { trackTutorial } from '../../services/analyticsService';

vi.mock('../../services/analyticsService', () => ({
    trackTutorial: vi.fn(),
}));

vi.mock('@heroui/react', () => ({
    addToast: vi.fn(),
    Button: ({ children, onPress, isDisabled }) => (
        <button type="button" onClick={onPress} disabled={isDisabled}>
            {children}
        </button>
    ),
}));

const SAMPLE_TOUR = {
    id: 'mis_materias',
    version: 1,
    title: 'Mis Materias',
    steps: [
        {
            id: 'step1',
            target: '[data-tour="btn-uno"]',
            title: 'Paso Uno',
            description: 'Descripción paso uno.',
        },
        {
            id: 'step2',
            target: '[data-tour="btn-dos"]',
            title: 'Paso Dos',
            description: 'Descripción paso dos.',
        },
    ],
};

function renderTour(tour = SAMPLE_TOUR, initialEntry = '/mis-materias') {
    return render(
        <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
                <Route
                    path="/mis-materias"
                    element={
                        <div>
                            <button type="button" data-tour="btn-uno">
                                Uno
                            </button>
                            <button type="button" data-tour="btn-dos">
                                Dos
                            </button>
                            <InteractiveTourOverlay tour={tour} ready={true} />
                        </div>
                    }
                />
            </Routes>
        </MemoryRouter>,
    );
}

describe('InteractiveTourOverlay', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.clearAllMocks();
        vi.useFakeTimers();
    });

    afterEach(() => {
        cleanup();
        vi.useRealTimers();
    });

    it('arranca automáticamente en la primera visita, emite start/step_view/complete con tutorial_id y persiste la versión al finalizar', () => {
        renderTour();

        expect(screen.queryByRole('dialog')).toBeNull();
        act(() => {
            vi.advanceTimersByTime(500);
        });

        expect(screen.getByRole('dialog')).toBeTruthy();
        expect(screen.getByText('Paso Uno')).toBeTruthy();
        expect(trackTutorial).toHaveBeenCalledTimes(1);
        expect(trackTutorial).toHaveBeenLastCalledWith({
            tutorialId: 'mis_materias',
            action: 'start',
            stepIndex: 0,
            stepTitle: 'Paso Uno',
        });

        fireEvent.click(screen.getByRole('button', { name: /Siguiente/i }));
        expect(screen.getByText('Paso Dos')).toBeTruthy();
        expect(trackTutorial).toHaveBeenLastCalledWith({
            tutorialId: 'mis_materias',
            action: 'step_view',
            stepIndex: 1,
            stepTitle: 'Paso Dos',
        });

        fireEvent.click(screen.getByRole('button', { name: /Finalizar/i }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(storageRepository.getTutorialVersionSeen('mis_materias')).toBe(1);
        expect(storageRepository.getTutorialPrefs().autoDisabled).toBe(false);
        expect(trackTutorial).toHaveBeenLastCalledWith({
            tutorialId: 'mis_materias',
            action: 'complete',
            stepIndex: 1,
            stepTitle: 'Paso Dos',
        });
    });

    it('diferencia "Omitir ×" / Escape (action: skip, sin desactivar guías globales) de "No volver a mostrar" (action: dismiss_permanently)', () => {
        const { unmount } = renderTour();
        act(() => {
            vi.advanceTimersByTime(500);
        });

        // 1. "Omitir ×" emite action: 'skip', marca solo este tour como visto y conserva autoDisabled: false
        fireEvent.click(screen.getByRole('button', { name: /Omitir recorrido/i }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(storageRepository.getTutorialVersionSeen('mis_materias')).toBe(1);
        expect(storageRepository.getTutorialPrefs().autoDisabled).toBe(false);
        expect(storageRepository.getTutorialPrefs().pillHidden).toBe(false);
        expect(screen.getByRole('button', { name: /^Ver tutorial$/i })).toBeTruthy();
        expect(trackTutorial).toHaveBeenCalledTimes(2);
        expect(trackTutorial).toHaveBeenLastCalledWith({
            tutorialId: 'mis_materias',
            action: 'skip',
            stepIndex: 0,
            stepTitle: 'Paso Uno',
        });

        // 2. Relanzar desde el botón "Ver tutorial" y cerrar con tecla Escape -> emite action: 'skip' sin duplicar
        fireEvent.click(screen.getByRole('button', { name: /^Ver tutorial$/i }));
        expect(screen.getByRole('dialog')).toBeTruthy();
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(trackTutorial).toHaveBeenCalledTimes(4);
        expect(trackTutorial).toHaveBeenLastCalledWith({
            tutorialId: 'mis_materias',
            action: 'skip',
            stepIndex: 0,
            stepTitle: 'Paso Uno',
        });

        // 3. Relanzar y pulsar "No volver a mostrar" -> emite action: 'dismiss_permanently' y persiste autoDisabled: true
        fireEvent.click(screen.getByRole('button', { name: /^Ver tutorial$/i }));
        fireEvent.click(screen.getByRole('button', { name: /No volver a mostrar/i }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(storageRepository.getTutorialPrefs()).toEqual({
            autoDisabled: true,
            pillHidden: true,
        });
        expect(trackTutorial).toHaveBeenCalledTimes(6);
        expect(trackTutorial).toHaveBeenLastCalledWith({
            tutorialId: 'mis_materias',
            action: 'dismiss_permanently',
            stepIndex: 0,
            stepTitle: 'Paso Uno',
        });
        unmount();
    });

    it('al abrirse vía location.state.startTour con versión aún no vista no duplica el evento start a los 450ms', () => {
        renderTour(SAMPLE_TOUR, { pathname: '/mis-materias', state: { startTour: 'mis_materias' } });
        act(() => {
            vi.advanceTimersByTime(1000);
        });
        expect(screen.getByRole('dialog')).toBeTruthy();
        expect(trackTutorial).toHaveBeenCalledTimes(1);
        expect(trackTutorial).toHaveBeenCalledWith({
            tutorialId: 'mis_materias',
            action: 'start',
            stepIndex: 0,
            stepTitle: 'Paso Uno',
        });
    });

    it('espera a que se cierre el modal abierto antes de arrancar automáticamente', () => {
        const ui = (paused) => (
            <MemoryRouter>
                <InteractiveTourOverlay tour={SAMPLE_TOUR} ready={true} autoStartPaused={paused} />
            </MemoryRouter>
        );
        const { rerender } = render(ui(true));
        act(() => {
            vi.advanceTimersByTime(1000);
        });
        expect(screen.queryByRole('dialog')).toBeNull();

        rerender(ui(false));
        act(() => {
            vi.advanceTimersByTime(500);
        });
        expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('no arranca automáticamente si ya vio la versión, pero vuelve a arrancar si sube a v2', () => {
        storageRepository.setTutorialVersionSeen('mis_materias', 1);
        const { unmount } = renderTour(SAMPLE_TOUR);

        act(() => {
            vi.advanceTimersByTime(600);
        });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('button', { name: /^Ver tutorial$/i })).toBeTruthy();

        unmount();
        renderTour({ ...SAMPLE_TOUR, version: 2 });
        act(() => {
            vi.advanceTimersByTime(600);
        });
        expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('permite desactivar guías automáticas y relanzar manualmente vía state.startTour', () => {
        renderTour();
        act(() => {
            vi.advanceTimersByTime(500);
        });

        fireEvent.click(screen.getByRole('button', { name: /No volver a mostrar/i }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(storageRepository.getTutorialPrefs().autoDisabled).toBe(true);
        expect(screen.queryByRole('button', { name: /^Ver tutorial$/i })).toBeNull();

        cleanup();
        renderTour(SAMPLE_TOUR, { pathname: '/mis-materias', state: { startTour: 'mis_materias' } });
        act(() => {
            vi.advanceTimersByTime(350);
        });
        expect(screen.getByRole('dialog')).toBeTruthy();
    });
});
