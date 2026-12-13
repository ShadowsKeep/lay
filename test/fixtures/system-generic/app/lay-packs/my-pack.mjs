/** A local pack: one node per exported function of the api package, with what it needs to run. */
export default {
  name: 'my-pack',
  description: 'exported api handlers',
  detect: (ctx) => ({ applies: ctx.hasDependency('@supabase/supabase-js'), reason: 'uses supabase' }),
  extract(ctx, emit) {
    for (const file of ctx.glob('apps/api/src/**/*.ts')) {
      const sf = ctx.ast(file);
      ctx.walk(sf, (node) => {
        if (!ctx.ts.isFunctionDeclaration(node) || !node.name) return;
        const evidence = ctx.evidenceAt(sf, node.name);
        emit.node({
          kind: 'function',
          key: `${file}#${node.name.text}`,
          name: node.name.text,
          file,
          line: evidence.line,
          entity: ctx.entityAt(file, evidence.line),
        });
      });
    }
  },
};
