import { useMemo } from 'react'

const useSimuladorMaterias = (materias, progreso, cuatri, setProgreso, progresoBase, anioActual, semestreActualPlan) => {

    // Separamos la lógica en cursables y bloqueadas
    const { materiasCursables, materiasBloqueadas } = useMemo(() => {
        if (progresoBase === null || progresoBase === undefined) return { materiasCursables: [], materiasBloqueadas: [] };

        // 1. Filtramos por temporada (paridad de cuatrimestre) o actividades flexibles de tramo final,
        //    o materias ya marcadas en el cuatrimestre actual (p. ej. importadas en estado Cursando)
        const materiasCandidatas = materias.filter(m => {
            const numCuatri = Number(m.cuatrimestre);
            const esImpar = numCuatri % 2 !== 0;
            const esPar = numCuatri % 2 === 0;
            const esFlexible = Boolean(m.tesis || numCuatri > 10);

            const coincideTemporada = esFlexible || (cuatri === "1" && esImpar) || (cuatri === "2" && esPar);
            const noCursada = progresoBase[m.codigo] === "No Cursado";
            const enCursoActual = progreso?.[m.codigo] === "Cursado" && noCursada;

            return (coincideTemporada && noCursada) || enCursoActual;
        });

        const cursables = [];
        const bloqueadas = [];

        materiasCandidatas.forEach((materia) => {
            const enCursoActual = progreso?.[materia.codigo] === "Cursado" && progresoBase[materia.codigo] === "No Cursado";
            const esTesina = materia.tesis;
            let esCursable = false;
            let correlativasFaltantes = [];

            if (enCursoActual) {
                esCursable = true;
            } else if (esTesina) {
                const hayPendientes = materias.some(m =>
                    m.codigo !== materia.codigo && !m.tesis && progresoBase[m.codigo] !== "Cursado"
                );
                esCursable = !hayPendientes;
                if (!esCursable) {
                    correlativasFaltantes = ["Todas las materias previas"];
                }
            } else {
                const requeridas = [
                    ...materia.correlativas,
                    ...(materia.requisitosEspeciales?.materiasAprobadas || []),
                ];
                requeridas.forEach(codigo => {
                    if (progresoBase[codigo] !== "Cursado") {
                        const correlativa = materias.find(mat => mat.codigo === codigo);
                        correlativasFaltantes.push(correlativa?.nombre || codigo);
                    }
                });
                esCursable = correlativasFaltantes.length === 0;
            }

            if (esCursable) {
                cursables.push(materia);
            } else {
                // SÓLO agregamos a bloqueadas si es del cuatrimestre EXACTO actual
                // para evitar llenar la pantalla de advertencias de años anteriores o futuros.
                if (Number(materia.cuatrimestre) === semestreActualPlan) {
                    bloqueadas.push({
                        ...materia,
                        correlativasFaltantes
                    });
                }
            }
        });

        return { materiasCursables: cursables, materiasBloqueadas: bloqueadas };
    }, [cuatri, materias, progreso, progresoBase, semestreActualPlan])

    const cambioDeEstado = (codigoMateria) => {
        const nuevoEstado = progreso[codigoMateria] === "Cursado" ? "No Cursado" : "Cursado"
        const nuevoProgreso = { ...progreso, [codigoMateria]: nuevoEstado }
        setProgreso(nuevoProgreso)
    }

    return { cambioDeEstado, materiasCursables, materiasBloqueadas }
}

export default useSimuladorMaterias
