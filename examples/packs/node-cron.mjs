/** lay-packs/node-cron.mjs - jobs scheduled with node-cron: cron.schedule('0 2 * * *', handler) */
export default {
  name: 'node-cron',
  version: '1.0.0',
  description: 'Jobs scheduled with node-cron',

  // cheap: does this repo use it at all?
  detect: (ctx) => ({ applies: ctx.hasDependency('node-cron'), reason: 'node-cron dependency' }),

  extract(ctx, emit) {
    const { ts } = ctx; // use the parser lay gives you; never build a Program
    emit.nodeStyle('scheduler', { label: 'schedule', glyph: 'cron', color: '#b58900' });

    for (const file of ctx.sourceFiles) {
      const sf = ctx.ast(file);
      if (!sf) continue;
      let anonymous = 0; // ids must not contain line numbers, so count instead
      ctx.walk(sf, (node) => {
        if (!ts.isCallExpression(node) || ctx.calleeText(node) !== 'cron.schedule') return;
        const [when, handler] = node.arguments;
        // Only a literal or a const: a template with run-time parts would come back with "*" for them,
        // which looks like a real cron field. Say nothing rather than guess.
        if (!when || !handler || !(ts.isStringLiteralLike(when) || ts.isIdentifier(when))) return;
        const schedule = ctx.staticString(sf, when);
        if (!schedule) return;

        const evidence = ctx.evidenceAt(sf, node);
        const name = ts.isIdentifier(handler) ? handler.text : `inline-${++anonymous}`;

        // the job: anchored on its function so that everything the function does belongs to it
        const declared = sf.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
        const at = declared ? ctx.evidenceAt(sf, declared.name) : evidence;
        const job = emit.node({
          kind: 'function',
          key: `${file}#${name}`,
          name,
          file,
          line: at.line,
          entity: declared ? ctx.entityAt(file, at.line) : undefined,
        });

        const timer = emit.node({ kind: 'scheduler', key: `${file}#${name}`, name: schedule, file, line: evidence.line, attrs: { schedule } });
        emit.link({ kind: 'triggers', from: timer, to: job, evidence: [evidence] });
      });
    }
  },
};
