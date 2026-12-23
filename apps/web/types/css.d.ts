/**
 * Plain stylesheet side-effect imports (`import './globals.css'`).
 * Next's own types only declare `*.module.css`; with TypeScript's
 * noUncheckedSideEffectImports (on in newer TS / some editors) a plain
 * `.css` import would otherwise be reported as unresolved. The module has
 * no exports, so a default/named import from a plain .css file still fails.
 */
declare module '*.css' {}
