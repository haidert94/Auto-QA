# Modelo de evaluación de calidad
**Separar preparación de calidad real.** No equiparar porcentaje de pruebas exitosas con ausencia de defectos.

## IPA — Índice de preparación para automatización (0–100)
Pesos iniciales orientativos: aplicación/autorización 15, documentación funcional 30, accesos/permisos 20, datos/preparación 20, alcance/seguridad 15. Adaptar criterios no aplicables al contexto y documentar la normalización. Sin autorización/alcance seguro, estado BLOQUEADO aunque la puntuación sea alta. Una casilla marcada solo prueba disponibilidad declarada, no calidad documental validada. Guardar evidencia y explicación por criterio.

## ICSP — Índice de calidad de suite de pruebas (0–100)
Pesos iniciales: cobertura de requisitos verificables 30%, calidad de aserciones 25%, estabilidad/reproducibilidad 20%, cobertura de escenarios/roles 15%, trazabilidad/evidencias 10%. Solo calcular con evidencia real; indicar NO EVALUABLE cuando faltan ejecuciones o denominadores confiables.

## Reporte
Mostrar: requisitos conocidos y verificables; cubiertos/no cubiertos; escenarios creados, ejecutados, aprobados, fallidos y bloqueados; resultados por rol; severidad y confianza de hallazgos; referencias a evidencias; limitaciones; preguntas de aclaración y acciones prioritarias. Diferenciar defecto confirmado de sospecha, fallo de test y falta de especificación.

## Trazabilidad
Cada aserción debe enlazar a un requisito/criterio validado o marcarse explícitamente como chequeo exploratorio. Versionar las evaluaciones y sus fuentes.

## Motores deterministas de diagnóstico y estabilidad
Estos subsistemas alimentan el ICSP (estabilidad/reproducibilidad y calidad de aserciones) y el Reporte (severidad/confianza de hallazgos, diferenciar defecto de fallo de test). Son **reglas deterministas, versionadas y revisables, no IA**. Están implementados pero **NO validados sobre datos reales**: solo contra semillas diminutas de ground truth (`scripts/medicion/fixtures`). No afirmar eficacia probada; cualquier umbral de esta sección es **propuesta a validar**, no logro alcanzado.

### Clasificación de fallos
Cada `TestResult` fallido recibe una categoría —`product`, `test`, `environment`, `data`, `infra`, `unknown`— con confianza 0..1 y las señales que la respaldan. Motor versionado `autoqa-diagnosis@1`. Esto materializa la distinción que el Reporte exige entre **defecto confirmado, sospecha, fallo de test y falta de especificación**: solo `product` (con confianza suficiente) debe contar como señal de defecto del producto; `test`/`data` apuntan a la suite o a los insumos, y `environment`/`infra` a ruido externo. Decisión de diseño intencional: un **5xx se clasifica como `environment`**, no como `product` (respaldado por los seeds de ground truth), para no inflar el conteo de defectos con caídas del SUT. El `engine` se persiste para poder re-diagnosticar runs antiguos sin confundir reglas nuevas con viejas.

### Flakiness y cuarentena
El tracker (`autoqa-flakiness@1`) mantiene por escenario un estado `ACTIVE`/`QUARANTINED`/`RECOVERING` y un score de inestabilidad calculado por los *flips* en la ventana reciente (ordenada por `createdAt`). Los fallos `environment`/`infra` se **excluyen** del cálculo por ser ruido externo: el score refleja inestabilidad propia del caso, no caídas del SUT o del worker. Un escenario en cuarentena señala baja reproducibilidad y **degrada el eje de estabilidad del ICSP**; su aprobado o fallido debe reportarse como no confiable hasta recuperarse, no promediarse sin anotación.

### Reparación recomendada
El registry (`autoqa-repair@1`) mapea el diagnóstico a una estrategia sugerida (reintento, worker fresco, regeneración de datos, revisión manual). **Hoy solo recomienda: `automatable=false`, la auto-reparación está apagada** y el runner ejecuta un único intento. La recomendación se publica junto al resultado para revisión humana; no debe presentarse como corrección aplicada ni descontarse del conteo de fallos.

### Release gate
Evaluador determinista que consulta un CI consume IPA, ICSP, tasa de fallo, escenarios en cuarentena y hallazgos `critical` de axe contra umbrales por proyecto. Separa **umbral no definido** (check saltado) de **métrica no evaluable** (p. ej. ICSP sin ejecuciones: queda `inconclusive` y no rompe el gate por defecto), en línea con el criterio de marcar NO EVALUABLE antes que inventar denominadores. Los umbrales son **propuestas de aceptación a validar**, no mínimos ya justificados.

### Accesibilidad y baselines
- **Accesibilidad**: integración de axe-core (`@axe-core/playwright`) con reglas ignorables por proyecto; los hallazgos `critical` entran como insumo del release gate y como hallazgos con severidad en el Reporte.
- **Baselines** visual y semántico por `(scenario, environment)`. El baseline **visual requiere aprobación manual**: una diferencia contra un baseline no aprobado es sospecha, no defecto confirmado, y así debe reportarse.

## Cálculo del IPA local

| Criterio | Puntos |
| --- | --- |
| Aplicación y autorización | 5 por registro completo de identificación y 10 por autorización declarada en todos los entornos. |
| Documentación | 5 por al menos un archivo cargado, 10 por texto procesado, 5 por requisitos con criterios explícitos verificables y 10 por revisión de una versión procesada. |
| Accesos y permisos | 15 por modos y matrices declarados, 5 por referencias de cuentas de prueba. Peso 0 si todos los entornos son públicos. |
| Datos de prueba | 10 por datos sintéticos o semillas y 10 por estrategia de limpieza en todos los entornos. |
| Alcance | 15 si todas las URL base están dentro del alcance permitido y fuera de las exclusiones. |

El cálculo divide los puntos entre los pesos aplicables, multiplica por 100 y redondea al entero más cercano. La autorización ausente, el alcance incompleto o un proyecto archivado dejan el resultado en **Bloqueado** aunque tenga puntos disponibles. Las referencias de acceso, la autorización y el alcance se evalúan como declaraciones registradas. Los recuentos de cargados, procesados y validados son acumulativos para las versiones vigentes. El estado declarado identifica un registro sin archivo cargado.

**Verificable** indica que el análisis encontró un requisito explícito con un criterio asociado que no quedó pendiente. Una revisión manual valida el documento y su versión. Los hallazgos inferidos, ambiguos o contradictorios conservan su estado pendiente. Cada análisis conserva una evaluación con sus señales y fuentes. La consulta muestra el IPA actualizado con las revisiones y los datos guardados del proyecto.

