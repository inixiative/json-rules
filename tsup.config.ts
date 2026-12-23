import { node } from '@inixiative/config/tsup';

export default node({
  entry: ['index.ts'],
  minify: true,
  treeshake: true,
  // Date libraries and field-map are externalized; es-toolkit is bundled so the published
  // artifact keeps a minimal runtime dependency set across ESM and CJS consumers.
  external: [
    // One copy across the building blocks, so its branded types and readers are the same ones.
    '@inixiative/field-map',
    '@date-fns/tz',
    'date-fns',
  ],
});
