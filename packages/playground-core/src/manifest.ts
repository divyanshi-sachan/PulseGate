import { z } from 'zod';

/** What one leasable set owns (written by scripts/gen-sandbox-config.ts). No id appears in two sets. */
const setSchema = z.strictObject({
  id: z.string().min(1),
  lane: z.int().min(1),
  generation: z.int().min(1),
  pathPrefix: z.string().startsWith('/'),
  routes: z.array(z.string()).length(5),
  upstreams: z.array(z.string()).length(2),
  targets: z.array(z.strictObject({ upstream: z.string(), id: z.string() })).length(4),
  client: z.string(),
});

export const manifestSchema = z.strictObject({
  version: z.literal(1),
  lanes: z.int().min(1),
  generations: z.int().min(1),
  sets: z.array(setSchema).min(1),
});

export type SetManifest = z.infer<typeof setSchema>;
export type Manifest = z.infer<typeof manifestSchema>;
