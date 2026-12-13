/** Records what a pack can see under the configured scope. */
export default {
  name: 'probe',
  detect: () => true,
  extract(ctx, emit) {
    emit.node({
      kind: 'config',
      key: 'seen',
      name: 'seen',
      attrs: {
        sources: [...ctx.sourceFiles],
        files: ctx.glob('**/*'),
        packages: ctx.packages.map((p) => p.dir),
        secretText: ctx.readText('secret/c.ts') ?? '(not readable)',
        deployText: ctx.readText('deploy/docker-compose.yml') === undefined ? 'no' : 'yes',
      },
    });
  },
};
