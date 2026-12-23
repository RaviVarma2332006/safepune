// Node module-resolution hook so dev scripts can load apps/web .ts sources
// directly (Node type stripping): maps the tsconfig alias `@/x` to
// apps/web/x(.ts|.tsx|/index.ts) and adds missing .ts extensions to
// relative imports. Used by scripts/check-auth-flow.mjs only.
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function withExtension(base) {
  for (const candidate of [`${base}.ts`, `${base}.tsx`, base, path.join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) {
    const file = withExtension(path.join(WEB_ROOT, specifier.slice(2)));
    if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    const target = path.resolve(parentDir, specifier);
    if (!existsSync(target)) {
      const file = withExtension(target);
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
