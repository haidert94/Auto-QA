// next/types/global.d.ts solo declara '*.module.css' y '*.module.scss'. Las
// hojas globales que importa app/layout.tsx son .css a secas, así que no
// tienen declaración.
//
// TypeScript 5 dejaba pasar en silencio un import de efecto lateral sin tipos.
// TypeScript 7 lo marca con TS2882, y entonces el typecheck de Web falla con
// los siete imports de layout.tsx. Esta declaración es un no-op bajo 5 y lo
// que hace falta bajo 7.
declare module '*.css';
