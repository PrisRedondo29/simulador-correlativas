// @vitest-environment happy-dom
/**
 * Reglas del Plan 17.14 contrastadas con la norma (TRA-36):
 * Res. HCS 260/24 (p. 13 y Anexo VI), Res. HCS 836/24, Disp. S.A. 395/24 y Res. HCS 89/2025.
 * Todos los historiales son sintéticos.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import sistemasPlanes from './sistemas.json';
import equivalencias from './equivalencias.json';
import useSimuladorMaterias from '../hooks/Simulador/useSimuladorMaterias';
import { homologarProgresoSimulado1713A1714 } from '../hooks/Simulador/useSimuladorEstado';
import { aplicarCambioEstado, evaluarElegibilidadMateria } from '../utils/Progreso/materiaStateMachine';
import { augmentProgresoWithOptativas } from '../utils/Plan/equivalenciasUtils';
import { parseSawebTexts } from '../utils/sawebParser';
import tituloIntermedioUtils from '../utils/Progreso/tituloIntermedioUtils';
import {
    evaluarElegibilidadActual,
    evaluarTransicionCompleta,
    obtenerPeriodoAcademico,
} from '../utils/Transicion/transicionUtils';

const materias1713 = sistemasPlanes.find((p) => p.plan_numero === '17.13').materias;
const materias1714 = sistemasPlanes.find((p) => p.plan_numero === '17.14').materias;
const m14 = (codigo) => materias1714.find((m) => m.codigo === codigo);
const estados = (codigos, estado = 'Aprobado') => Object.fromEntries(codigos.map((c) => [c, estado]));
const codigos = (materias) => materias.map((m) => m.codigo);

const evaluar = (progreso, extra = {}) =>
    evaluarTransicionCompleta({
        progreso, materias1713, materias1714, equivalenciasData: equivalencias, anioAnalisis: 2026, ...extra,
    });
const elegir = (progreso, extra = {}) =>
    evaluarElegibilidadActual({
        progreso, materias1713, materias1714, equivalenciasData: equivalencias,
        anioActual: 2026, cuatrimestreActual: 1, ...extra,
    });

afterEach(cleanup);

describe('Correlativas del tramo final (Disp. S.A. 395/24)', () => {
    it('Taller de Tesina pide solo las tres materias del IX cuatrimestre', () => {
        expect([...m14('11091').correlativas].sort()).toEqual(['11289', '11292', '14033']);
    });
});

describe('Competencias acreditadas para iniciar la Licenciatura (Res. HCS 260/24, p. 13)', () => {
    const codigosAnalista = new Set(
        codigos(tituloIntermedioUtils.getMateriasIntermedio('17.14', materias1714)),
    );
    const licenciatura = materias1714.filter((m) => !codigosAnalista.has(m.codigo) && !m.tesis);

    it('todas las materias de Licenciatura las exigen y las de Analista no', () => {
        expect(licenciatura.length).toBeGreaterThan(0);
        for (const m of materias1714.filter((x) => !x.tesis)) {
            expect([m.codigo, m.requisitosEspeciales?.materiasAprobadas]).toEqual([
                m.codigo,
                codigosAnalista.has(m.codigo) ? undefined : ['19054', '39553'],
            ]);
        }
    });

    it.each(['19054', '39553'])('Mis Materias bloquea 21257 si falta acreditar %s', (falta) => {
        const progreso = { ...estados(codigos(materias1714)), [falta]: 'Regular', 21257: 'Disponible' };
        const res = evaluarElegibilidadMateria(m14('21257'), progreso, materias1714);
        expect(res.puedeCursar).toBe(false);
        expect(res.requisitosEspecialesFaltantes[0].mensaje).toContain(
            materias1714.find((m) => m.codigo === falta).nombre,
        );
        const luego = aplicarCambioEstado(progreso, materias1714, falta, 'Aprobado').nuevoProgreso;
        expect(evaluarElegibilidadMateria(m14('21257'), luego, materias1714).puedeCursar).toBe(true);
    });

    it('el Simulador tampoco deja cursar 21257 sin Inglés', () => {
        const base = { ...estados(codigos(materias1714), 'Cursado'), 39553: 'No Cursado', 21257: 'No Cursado' };
        const { result } = renderHook(() =>
            useSimuladorMaterias(materias1714, base, '2', () => {}, base, 2026, 10),
        );
        expect(codigos(result.current.materiasCursables)).not.toContain('21257');
        expect(result.current.materiasBloqueadas.find((m) => m.codigo === '21257').correlativasFaltantes)
            .toEqual([m14('39553').nombre]);
    });
});

describe('Equivalencias directas (Res. HCS 260/24, Anexo VI)', () => {
    it.each([
        ['11289', { 11089: 'Aprobado' }, {}],
        ['14034', { 41408: 'Aprobado' }, {}],
        ['21279', { OP1: 'Aprobado' }, { OP1: { codigoOptativa: '21420' } }],
    ])('reconoce %s sin confirmación', (destino, progreso, progresoDetalles) => {
        const res = evaluar(progreso, { progresoDetalles });
        expect(codigos(res.avance1714.listaAprobadas)).toContain(destino);
        const aug = augmentProgresoWithOptativas(progreso, progresoDetalles);
        const sim = homologarProgresoSimulado1713A1714(aug.progreso, materias1714, equivalencias, aug);
        expect(sim.progreso1714[destino]).toBe('Cursado');
    });

    it.each([
        ['14029', { 11085: 'Aprobado' }],
        ['AO-1714', estados(['OP1', 'OP2', 'OP3'])],
        ['TES-1714', { 11095: 'Aprobado' }],
    ])('%s no se reconoce sola: manda a consultar', (destino, progreso) => {
        const res = evaluar(progreso);
        expect(codigos(res.avance1714.listaAprobadas)).not.toContain(destino);
        const aviso = res.equivalenciasPorConfirmar.find((e) => e.targetCode === destino);
        expect(aviso.message).toBe('No es directa · consultá con la Coordinación de la Carrera');
    });

    it('conserva las optativas cursadas dentro del propio 17.14 al importar SAWeb', () => {
        const texto = (plan) => `
correspondientes a la carrera de LIC.EN SISTEMAS DE INFORMACION, Plan ${plan}:
11811 R-ROBOTICA APLICADA (OPT.) 8(OCHO) 0640-010 15-12-2026
11809 P-COMPILADORES (OPT.) 9(NUEVE) 0628-069 25-06-2026
11812 P-BIOINFORMATICA (OPTATIVA) 10(DIEZ) 0650-001 10-03-2027
        `;
        expect(parseSawebTexts(texto('1714'), materias1714).progreso['AO-1714']).toBe('Aprobado');
        expect(parseSawebTexts(texto('1713'), materias1714).progreso['AO-1714']).not.toBe('Aprobado');
    });
});

describe('Cambio de Plan', () => {
    it('B1: no ofrece la Tesina de ningún plan mientras falten materias', () => {
        for (const anioAnalisis of [2026, 2028, 2029]) {
            const res = evaluar({ 11071: 'Aprobado' }, { anioAnalisis });
            expect(codigos(res.avance1713.materiasCursables)).not.toContain('11095');
            expect(codigos(res.avance1714.materiasCursables)).not.toContain('TES-1714');
        }
        const casi = { ...estados(codigos(materias1713)), 11095: 'Disponible' };
        expect(codigos(evaluar(casi).avance1713.materiasCursables)).toEqual(['11095']);
    });

    it('B2: en el 17.13 alcanza con la correlativa regular para cursar', () => {
        const progreso = estados(['11081'], 'Regular');
        expect(codigos(evaluar(progreso).avance1713.materiasCursables)).toContain('11083');
        expect(codigos(evaluar({}).avance1713.materiasCursables)).not.toContain('11083');
    });

    it('B3: si en este cuatrimestre no hay oferta, propone el próximo y no uno pasado', () => {
        for (const m of materias1713) {
            const progreso = estados(codigos(materias1713.filter((x) => Number(x.cuatrimestre) <= Number(m.cuatrimestre))));
            for (const anioActual of [2026, 2027, 2028, 2029, 2030]) {
                const res = elegir(progreso, { anioActual, cuatrimestreActual: 2 });
                expect(res.anioHabilitado * 10 + res.cuatrimestreHabilitado).toBeGreaterThanOrEqual(anioActual * 10 + 2);
            }
        }
    });

    it('B3: en diciembre el segundo cuatrimestre ya pasó', () => {
        expect(obtenerPeriodoAcademico(new Date(2026, 4, 10))).toEqual({ anio: 2026, cuatrimestre: 1 });
        expect(obtenerPeriodoAcademico(new Date(2026, 8, 10))).toEqual({ anio: 2026, cuatrimestre: 2 });
        expect(obtenerPeriodoAcademico(new Date(2026, 11, 28))).toEqual({ anio: 2027, cuatrimestre: 1 });
    });

    it('B4: cuenta y lista solo las materias del cuatrimestre anunciado', () => {
        const res = elegir(estados(['11071', '21056', '11072']));
        expect(res.puedeCambiarseHoy).toBe(true);
        expect(res.materiasHabilitadas.length).toBeGreaterThan(0);
        const paridad = res.cuatrimestreHabilitado % 2;
        expect(res.materiasHabilitadas.every((m) => Number(m.cuatrimestre) % 2 === paridad)).toBe(true);
        expect(res.resultadoHoy.avance1714.materiasCursables.length).toBeGreaterThan(res.materiasHabilitadas.length);
        expect(res.recomendacionCorta).toContain(`${res.materiasHabilitadas.length} materia`);
    });

    it('B5: con el 17.13 completo dice que no hace falta cambiarse', () => {
        const res = elegir(estados(codigos(materias1713)));
        expect(res.planOrigenCompleto).toBe(true);
        expect(res.puedeCambiarseHoy).toBe(false);
        expect(res.mensajePrincipal).toBe('Ya completaste el Plan 17.13: no necesitás cambiarte.');
    });
});
