import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  MERCHANT_NAME: z.string().min(1).default('Razorpay Payments Demo'),
  RAZORPAY_KEY_ID: z.string().trim().default(''),
  RAZORPAY_KEY_SECRET: z.string().trim().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().trim().default(''),
  RAZORPAY_PLAN_ID: z.string().trim().default(''),
  MONGODB_URI: z.string().trim().optional(),
});

export interface AppConfig {
  port: number;
  corsOrigins: string[];
  merchantName: string;
  razorpay: {
    keyId: string;
    keySecret: string;
    webhookSecret: string;
    /** Plan that new subscriptions use, from `npm run plan:create -w server`. */
    planId: string;
    /** true when both API keys are present */
    configured: boolean;
    /** Names (never values) of the API key variables that are not set. */
    missing: string[];
  };
  mongodbUri?: string;
}

/**
 * Reads configuration from the environment. Secrets never leave the server:
 * only `razorpay.keyId` (public by design) is ever sent to the browser.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const keyId = parsed.RAZORPAY_KEY_ID;

  // This project is a test-mode demo. Refuse live credentials outright so a
  // misconfigured deployment can never move real money.
  if (keyId.startsWith('rzp_live_')) {
    throw new Error('Live Razorpay keys are not allowed in this demo. Use rzp_test_ keys.');
  }
  if (keyId && !keyId.startsWith('rzp_test_')) {
    throw new Error('RAZORPAY_KEY_ID must be a test key starting with rzp_test_.');
  }

  const missing = (['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET'] as const).filter((name) => !parsed[name]);

  return {
    port: parsed.PORT,
    corsOrigins: parsed.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean),
    merchantName: parsed.MERCHANT_NAME,
    razorpay: {
      keyId,
      keySecret: parsed.RAZORPAY_KEY_SECRET,
      webhookSecret: parsed.RAZORPAY_WEBHOOK_SECRET,
      planId: parsed.RAZORPAY_PLAN_ID,
      configured: missing.length === 0,
      missing,
    },
    mongodbUri: parsed.MONGODB_URI || undefined,
  };
}
