import 'dotenv/config';
import { createApp, defaultPaths } from './app.js';
import { loadConfig } from './config.js';
import { createRazorpayGateway } from './gateway.js';
import { createStore } from './store/index.js';

const config = loadConfig();
const store = await createStore(config.mongodbUri);
const gateway = config.razorpay.configured
  ? createRazorpayGateway(config.razorpay.keyId, config.razorpay.keySecret)
  : undefined;

const app = createApp({ config, store, gateway, ...defaultPaths });

const server = app.listen(config.port, () => {
  console.info(`API listening on http://localhost:${config.port} (store: ${store.kind}, mode: test)`);
  if (!gateway) {
    console.warn('Razorpay test keys missing: copy server/.env.example to server/.env and fill them in.');
  }
  if (!config.razorpay.webhookSecret) {
    console.warn('RAZORPAY_WEBHOOK_SECRET missing: /api/webhooks/razorpay will answer 503.');
  }
});

const shutdown = () => {
  server.close(() => {
    void store.close().finally(() => process.exit(0));
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
