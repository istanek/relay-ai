// Fault injection is restricted to the two checker adapters. All process
// containment, operation journaling, SQLite and verification code stay real.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === '../tools/workspace' && /\/(?:verification|projectChecks)\.ts$/.test(context.parentURL ?? ''))
    return { url: new URL('./verification-termination-workspace.mjs', import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
}
