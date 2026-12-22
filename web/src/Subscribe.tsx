import { useEffect, useRef, useState } from 'react';
import { api, formatAmount, nullIfGone, type CreatedSubscription, type SubscriptionPlan, type SubscriptionView } from './api';
import { loadCheckout, type SubscriptionCheckoutOptions } from './razorpay';

/** Monthly plan: authorise the mandate in Checkout or on Razorpay's hosted page. */
export function Subscribe({ plan }: { plan: SubscriptionPlan }) {
  const [subscription, setSubscription] = useState<SubscriptionView | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Trying again reuses the subscription that is still waiting for authorisation.
  const pendingRef = useRef<CreatedSubscription | null>(null);

  const id = subscription?.subscriptionId;
  const active = subscription?.status === 'active';

  // Charges are confirmed by webhook, which may land after the checkout callback.
  useEffect(() => {
    if (!id || active) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      api.subscription(id).then(setSubscription, () => undefined);
      if (tries >= 10) clearInterval(timer);
    }, 3000);
    return () => clearInterval(timer);
  }, [id, active]);

  async function subscribe() {
    setError(null);
    setBusy(true);
    try {
      let created = pendingRef.current;
      if (created) {
        const current = await api.subscription(created.id).catch(nullIfGone);
        if (current && current.status !== 'created') {
          // Already authorised, for example through the link.
          setSubscription(current);
          setBusy(false);
          return;
        }
        if (!current) created = null;
      }
      created ??= await api.createSubscription();
      pendingRef.current = created;
      setLink(created.short_url);

      await loadCheckout();
      if (!window.Razorpay) throw new Error('Razorpay Checkout did not load');

      const options: SubscriptionCheckoutOptions = {
        key: created.keyId,
        subscription_id: created.id,
        name: created.merchantName,
        description: created.description,
        theme: { color: '#155eef' },
        handler: (response) => {
          api
            .verifySubscription(response)
            .then(({ subscription: verified }) => setSubscription(verified))
            .catch((e: Error) => setError(`The authorisation could not be verified: ${e.message}`))
            .finally(() => setBusy(false));
        },
        // Closing Checkout is a cancellation, not an error.
        modal: { ondismiss: () => setBusy(false) },
      };
      const rzp = new window.Razorpay(options);
      rzp.on('payment.failed', (response) => setError(response.error.description));
      rzp.open();
    } catch (e) {
      setBusy(false);
      setError(`Could not start the subscription: ${(e as Error).message}`);
    }
  }

  return (
    <section className="card subscribe" aria-labelledby="subscribe-heading">
      <h2 id="subscribe-heading">Or subscribe: {plan.name}</h2>
      <p className="muted">
        {formatAmount(plan.amount, plan.currency)} per cycle. {plan.description}
      </p>

      {subscription ? (
        <dl className="details" aria-live="polite">
          <dt>Subscription</dt>
          <dd>{subscription.subscriptionId}</dd>
          <dt>Status</dt>
          <dd>{subscription.status}</dd>
          <dt>Payments</dt>
          <dd>
            {subscription.paidCount} of {subscription.totalCount}
          </dd>
          <dt>Access</dt>
          <dd>{subscription.hasAccess ? 'On' : 'Waiting for the activation webhook (see README)'}</dd>
        </dl>
      ) : (
        <button className="pay" onClick={subscribe} disabled={busy}>
          {busy ? 'Opening Razorpay…' : `Subscribe for ${formatAmount(plan.amount, plan.currency)}`}
        </button>
      )}

      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {link && !subscription && (
        <p className="muted small">
          You can also authorise it on{' '}
          <a href={link} target="_blank" rel="noreferrer">
            Razorpay’s page
          </a>
          .
        </p>
      )}
    </section>
  );
}
