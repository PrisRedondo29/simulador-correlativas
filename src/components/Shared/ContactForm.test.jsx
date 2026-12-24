// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockSend = vi.fn();
const mockAddToast = vi.fn();

vi.mock('@emailjs/browser', () => ({
    default: { send: (...args) => mockSend(...args) },
}));

vi.mock('../../context/AuthContext', () => ({
    useAuth: () => ({ user: { uid: 'user-123' } }),
}));

vi.mock('@heroui/react', () => ({
    addToast: (...args) => mockAddToast(...args),
    Card: ({ children, className }) => <div className={className}>{children}</div>,
    CardBody: ({ children, className }) => <div className={className}>{children}</div>,
    Form: React.forwardRef(({ children, onSubmit, className }, ref) => (
        <form ref={ref} onSubmit={onSubmit} className={className}>{children}</form>
    )),
    Input: ({ name, label, type = 'text', isRequired, autoComplete, autoCorrect, autoCapitalize, spellCheck }) => (
        <div>
            <label htmlFor={`input-${name}`}>{label}</label>
            <input id={`input-${name}`} name={name} type={type} required={Boolean(isRequired)} autoComplete={autoComplete}
                autoCorrect={autoCorrect} autoCapitalize={autoCapitalize} spellCheck={spellCheck} />
        </div>
    ),
    Textarea: ({ name, label, isRequired }) => (
        <div><label htmlFor={`textarea-${name}`}>{label}</label><textarea id={`textarea-${name}`} name={name} required={Boolean(isRequired)} /></div>
    ),
    Button: ({ children, type = 'button', isLoading, 'aria-describedby': ariaDescribedBy, endContent }) => (
        <button type={type} disabled={Boolean(isLoading)} aria-describedby={ariaDescribedBy}>{children}{endContent}</button>
    ),
}));

import ContactForm from './ContactForm';

describe('ContactForm - consentimientos opcionales para EmailJS', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockSend.mockResolvedValue({ status: 200 });
    });

    afterEach(cleanup);

    it('inicia ambas opciones desmarcadas y permite enviar solo el mensaje básico', async () => {
        render(<MemoryRouter><ContactForm /></MemoryRouter>);

        const diagnostics = screen.getByRole('checkbox', { name: /Compartir datos técnicos/i });
        const uid = screen.getByRole('checkbox', { name: /Compartir mi UID de Firebase/i });
        expect(diagnostics.checked).toBe(false);
        expect(uid.checked).toBe(false);
        expect(screen.getByText(/Si activás esta opción, se compartirán vía EmailJS/i)).toBeTruthy();
        expect(screen.getByText(/Si iniciaste sesión y activás esta opción, se incluirá tu UID/i)).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Aviso legal y privacidad' }).getAttribute('href')).toBe('/legal');

        await submitMessage('Consulta general');
        expect(mockSend.mock.calls[0][2].message).toBe('Consulta general');
        expect(mockSend.mock.calls[0][2]).toEqual({ user_name: 'Ana', user_email: 'ana@ejemplo.com', message: 'Consulta general' });
    });

    it('incluye solo diagnóstico cuando se acepta esa opción', async () => {
        render(<MemoryRouter><ContactForm /></MemoryRouter>);
        fireEvent.click(screen.getByRole('checkbox', { name: /Compartir datos técnicos/i }));
        await submitMessage('No funciona la exportación');

        const message = mockSend.mock.calls[0][2].message;
        expect(message).toContain('Información técnica para diagnóstico');
        expect(message).toContain('Navegador:');
        expect(message).not.toContain('UID de Firebase');
        expect(message).not.toContain('user-123');
    });

    it('incluye solo el UID cuando se acepta esa opción', async () => {
        render(<MemoryRouter><ContactForm /></MemoryRouter>);
        fireEvent.click(screen.getByRole('checkbox', { name: /Compartir mi UID de Firebase/i }));
        await submitMessage('Consulta sobre mi cuenta');

        expect(mockSend.mock.calls[0][2].message).toBe('Consulta sobre mi cuenta\n\nUID de Firebase: user-123');
        expect(mockSend.mock.calls[0][2].message).not.toContain('Navegador:');
    });

    it('incluye ambos datos solo cuando se aceptan ambas opciones', async () => {
        render(<MemoryRouter><ContactForm /></MemoryRouter>);
        fireEvent.click(screen.getByRole('checkbox', { name: /Compartir datos técnicos/i }));
        fireEvent.click(screen.getByRole('checkbox', { name: /Compartir mi UID de Firebase/i }));
        await submitMessage('Reporte con contexto');

        const message = mockSend.mock.calls[0][2].message;
        expect(message).toContain('Información técnica para diagnóstico');
        expect(message).toContain('Navegador:');
        expect(message).toContain('UID de Firebase: user-123');
    });
});

async function submitMessage(message) {
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'ana@ejemplo.com' } });
    fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: message } });
    fireEvent.click(screen.getByRole('button', { name: /Enviar mensaje/i }));
    await waitFor(() => expect(mockSend).toHaveBeenCalled());
}
