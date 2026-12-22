/**
 * One-time setup: creates the Pro plan in Razorpay (test mode) and prints its id.
 * Run by hand with `npm run plan:create -w server`. This is a script and not an
 * API route because the app has no admin login to protect such a route.
 */
import 'dotenv/config';
import { planError, proPlan } from '../catalog.js';
import { loadConfig } from '../config.js';
import { createRazorpayGateway, toGatewayError } from '../gateway.js';

async function main(): Promise<void> {
  const { razorpay } = loadConfig();
  if (!razorpay.configured) throw new Error(`Missing: ${razorpay.missing.join(', ')}. Set them in server/.env.`);

  // Plans cannot be deleted, so do not create a second one by accident.
  if (razorpay.planId && !process.argv.includes('--force')) {
    throw new Error('RAZORPAY_PLAN_ID is already set. Pass --force to create another plan.');
  }
  const invalid = planError(proPlan);
  if (invalid) throw new Error(invalid);

  const planId = await createRazorpayGateway(razorpay.keyId, razorpay.keySecret)
    .createPlan(proPlan)
    .catch((err: unknown) => {
      const failure = toGatewayError(err);
      throw new Error(`Razorpay did not create the plan (${failure.kind}): ${failure.message}`);
    });
  console.info(`Plan created. Add this line to server/.env and restart the server:\nRAZORPAY_PLAN_ID=${planId}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'Plan creation failed');
  process.exitCode = 1;
});
