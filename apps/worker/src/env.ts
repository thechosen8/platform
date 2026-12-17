import { z } from 'zod';

export const workerEnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  HEARTBEAT_FILE: z.string().min(1).default('/tmp/worker-heartbeat'),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function loadWorkerEnv(raw: Record<string, string | undefined> = process.env): WorkerEnv {
  const result = workerEnvSchema.safeParse(raw);
  if (!result.success) {
    const keys = new Set<string>();
    for (const issue of result.error.issues) {
      const key = issue.path[0];
      if (typeof key === 'string' && key.length > 0) {
        keys.add(key);
      }
    }
    const list = keys.size > 0 ? [...keys].sort().join(', ') : 'unknown';
    console.error(`Worker startup failed: missing or invalid environment variables: ${list}`);
    process.exit(1);
  }
  return result.data;
}
