# specs-generados

Aquí van los 30 specs que **genera AutoQA** para la app objetivo, uno por flujo
y con el nombre del flujo: `login-credenciales-validas.spec.ts`, etc. Los
nombres los fija `scripts/medicion/fixtures/exp1-l3.tienda-pedal.json`.

Está vacío a propósito. No escribas specs a mano aquí: lo que mide el
Experimento 1 es si el **modelo** escribe un test que atrapa un bug sembrado, y
un spec nuestro daría un L3 perfecto y falso — el bucle cerrado que Exp 1b
documenta y que por eso no cuenta para el porcentaje del junior.

Mientras falten, `medicion:l3` clasifica cada flujo como `L0-` («no parsea»),
que es lo correcto: todavía no hay nada que medir.

## Cómo se llenan

1. Registrar la app objetivo como proyecto en AutoQA, con el entorno apuntando
   al origen del manifiesto y **la escritura autorizada** (sin eso el spec
   aborta cada POST y ningún formulario llega a enviarse).
2. Subir `scripts/medicion/fixtures/tienda-pedal-requisitos.csv` en Documentación
   y requisitos. Declara «Funcional web» por fila.
3. Generar los casos y exportar los specs con arnés a esta carpeta, renombrando
   cada uno al id de su flujo.
4. Correr la medición:

   ```
   npm.cmd run medicion:l3 -- scripts/medicion/fixtures/exp1-l3.tienda-pedal.json
   ```

5. Revisar cada spec a mano y anotar `editedLines` en el manifiesto. L4 no se
   puede inferir de una corrida: lo aporta quien revisaría el spec antes de
   mergearlo.

Ver `docs/EXPERIMENTS_MEDICION.md` para el protocolo y para las tres
restricciones del producto que condicionan la corrida.
