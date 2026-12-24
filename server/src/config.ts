import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../.env');

dotenv.config({ path: rootEnvPath });

const envSchema = z.object({
  DATABASE_URL: z.string().min(1).optional(),
  TEST_DATABASE_URL: z.string().min(1).optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_MODEL: z.string().optional(),
  LLM_MODEL_FAST: z.string().default('gemini-3.5-flash-lite'),
  LLM_MODEL_SMART: z.string().default('gemini-3.5-flash-lite'),
  SESSION_SECRET: z.string().optional(),
  PUBLIC_BASE_URL: z.string().default('http://localhost:3000'),
  PORT: z.coerce.number().int().positive().default(3000),
  SIM_STEP_SECONDS: z.coerce.number().int().positive().default(30),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  ENFORCE_OPEN_HOURS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  WEATHER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  WEATHER_OVERRIDE: z.string().optional(),
  EVAL_BASE_URL: z.string().default('http://localhost:3000'),
  NODE_ENV: z.string().default('development'),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(): AppConfig {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.DATABASE_URL && cfg.TEST_DATABASE_URL && cfg.DATABASE_URL === cfg.TEST_DATABASE_URL) {
    throw new Error('DATABASE_URL and TEST_DATABASE_URL must point to different databases.');
  }
  return cfg;
}

export const config = loadConfig();

export function getDatabaseUrl(target: 'app' | 'test' = 'app'): string {
  if (config.DATABASE_URL && config.TEST_DATABASE_URL && config.DATABASE_URL === config.TEST_DATABASE_URL) {
    throw new Error('DATABASE_URL and TEST_DATABASE_URL must point to different databases.');
  }
  if (target === 'test') {
    if (!config.TEST_DATABASE_URL) {
      throw new Error('TEST_DATABASE_URL is not set.');
    }
    return config.TEST_DATABASE_URL;
  }
  if (!config.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set.');
  }
  return config.DATABASE_URL;
}
