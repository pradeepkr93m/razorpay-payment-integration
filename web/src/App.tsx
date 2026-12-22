import { useEffect, useRef, useState } from 'react';
import { api, formatAmount, nullIfGone, type CreatedOrder, type OrderView, type Product, type PublicConfig } from './api';
import { applePayAvailableOnDevice, displayConfigFor, METHODS, UPI_FLOWS, type MethodId, type UpiFlow } from './methods';
import { Subscribe } from './Subscribe';
import { loadCheckout, type CheckoutFailure, type RazorpayInstance } from './razorpay';

type Result =
  | { kind: 'success'; order: OrderView }
  | { kind: 'failed'; reason: string; code?: string; paymentId?: string }
  | { kind: 'dismissed' };

export function App() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [productId, setProductId] = useState('ebook');
  const [method, setMethod] = useState<MethodId>('card');
  const [upiFlow, setUpiFlow] = useState<UpiFlow>('qr');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const rzpRef = useRef<RazorpayInstance | null>(null);
  // The last unpaid order. Trying again reuses it, so one purchase is one
  // Razorpay order and cannot be paid twice.
  const unpaidRef = useRef<{ productId: string; order: CreatedOrder } | null>(null);

  useEffect(() => {
    api.config().then(setConfig, (e: Error) => setLoadError(e.message));
  }, []);

  const product: Product | undefined = config?.products.find((p) => p.id === productId);
  const applePayOnDevice = applePayAvailableOnDevice();

  function showPaid(order: OrderView) {
    unpaidRef.current = null;
    setResult({ kind: 'success', order });
  }

  async function pay() {
    if (!config || !product) return;
    setError(null);
    setBusy(true);
    try {
      const unpaid = unpaidRef.current;
      let order: CreatedOrder | null = null;
      if (unpaid?.productId === product.id) {
        // null when the server no longer knows it, e.g. a restart with the memory store.
        const current = await api.order(unpaid.order.orderId).catch(nullIfGone);
        if (current?.status === 'paid') {
          // A webhook confirmed the earlier attempt in the meantime.
          setBusy(false);
          showPaid(current);
          return;
        }
        if (current) order = unpaid.order;
      }
      order ??= await api.createOrder(product.id);
      unpaidRef.current = { productId: product.id, order };

      await loadCheckout();
      const Razorpay = window.Razorpay;
      if (!Razorpay) throw new Error('Razorpay Checkout did not load');

      let settled = false;
      const rzp = new Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: order.merchantName,
        description: order.description,
        order_id: order.orderId,
        notes: { order_id: order.receipt, productId: product.id, selectedMethod: method },
        theme: { color: '#155eef' },
        config: displayConfigFor(method, upiFlow),
        // Surface the first failure in our own UI instead of retrying inside the modal.
        retry: { enabled: false },
        handler: (response) => {
          settled = true;
          // The browser's word is not proof of payment: the server checks the signature.
          api
            .verify(response)
            .then(({ order: verified }) => showPaid(verified))
            .catch((e: Error) => setResult({ kind: 'failed', reason: `Payment could not be verified: ${e.message}` }))
            .finally(() => setBusy(false));
        },
        modal: {
          confirm_close: true,
          ondismiss: () => {
            if (settled) return;
            setBusy(false);
            setResult({ kind: 'dismissed' });
          },
        },
      });
      rzp.on('payment.failed', (response: CheckoutFailure) => {
        settled = true;
        setBusy(false);
        setResult({
          kind: 'failed',
          reason: response.error.description,
          code: response.error.code,
          paymentId: response.error.metadata?.payment_id,
        });
        try {
          rzp.close();
        } catch {
          /* already closed */
        }
      });
      rzpRef.current = rzp;
      rzp.open();
    } catch (e) {
      setBusy(false);
      setError(`Could not start the payment: ${(e as Error).message}`);
    }
  }

  function reset() {
    setResult(null);
    setError(null);
  }

  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>₹</span>
          <span>{config?.merchantName ?? 'Razorpay Payments Demo'}</span>
        </div>
        <span className="badge">Test mode</span>
      </header>

      {loadError && (
        <div className="notice error" role="alert">
          Could not reach the API ({loadError}). Is the server running on port 4000?
        </div>
      )}
      {config && !config.configured && (
        <div className="notice warn" role="status">
          <strong>Razorpay test keys are needed.</strong> Copy <code>server/.env.example</code> to{' '}
          <code>server/.env</code>, add your <code>rzp_test_</code> key id and secret from the Razorpay Dashboard (Test
          Mode → API Keys), then restart the server.
        </div>
      )}

      <main className="grid">
        {result ? (
          <ResultCard result={result} onReset={reset} />
        ) : (
          <>
            <section className="card" aria-labelledby="order-heading">
              <h2 id="order-heading">Your order</h2>
              <div className="products" role="radiogroup" aria-label="Product">
                {config?.products.map((p) => (
                  <label key={p.id} className={`product ${p.id === productId ? 'selected' : ''}`}>
                    <input
                      type="radio"
                      name="product"
                      value={p.id}
                      checked={p.id === productId}
                      onChange={() => setProductId(p.id)}
                    />
                    <span className="product-main">
                      <span className="product-name">{p.name}</span>
                      <span className="muted">{p.description}</span>
                    </span>
                    <span className="price">{formatAmount(p.amount, p.currency)}</span>
                  </label>
                ))}
              </div>
              <p className="muted small">Prices are set on the server; the browser only sends a product id.</p>
            </section>

            <section className="card" aria-labelledby="pay-heading">
              <h2 id="pay-heading">Pay with</h2>
              <div className="methods" role="radiogroup" aria-label="Payment method">
                {METHODS.map((m) => (
                  <label key={m.id} className={`method ${m.id === method ? 'selected' : ''}`}>
                    <input type="radio" name="method" value={m.id} checked={m.id === method} onChange={() => setMethod(m.id)} />
                    <MethodIcon id={m.id} />
                    <span className="method-label">{m.label}</span>
                    <span className="muted small">{m.hint}</span>
                  </label>
                ))}
              </div>

              {method === 'upi' && (
                <fieldset className="flows">
                  <legend>UPI flow</legend>
                  {UPI_FLOWS.map((f) => (
                    <label key={f.id} className={`chip ${f.id === upiFlow ? 'selected' : ''}`} title={f.hint}>
                      <input type="radio" name="upiFlow" value={f.id} checked={f.id === upiFlow} onChange={() => setUpiFlow(f.id)} />
                      {f.label}
                    </label>
                  ))}
                  <p className="muted small">
                    {upiFlow === 'collect' &&
                      'NPCI is phasing out UPI collect (from 28 Feb 2026) except for exempt cases; prefer QR or intent. Test VPA: success@razorpay / failure@razorpay.'}
                    {upiFlow === 'intent' && 'Intent opens a UPI app and works on Android mobile web (Chrome).'}
                    {upiFlow === 'qr' && 'Razorpay shows a dynamic UPI QR for this order.'}
                  </p>
                </fieldset>
              )}

              {method === 'gpay' && (
                <p className="note">
                  Razorpay offers Google Pay as a UPI app: it opens Google Pay on Android mobile web, and shows a QR to scan
                  in Google Pay elsewhere.
                </p>
              )}
              {method === 'applepay' && (
                <p className="note">
                  Razorpay shows Apple Pay by itself inside Checkout on Safari with Apple Pay, once Apple Pay and
                  international payments are enabled on the account and the domain is verified.{' '}
                  <strong>It does not work in test mode</strong>, so Checkout opens with its default methods here.
                  {applePayOnDevice ? ' This device supports Apple Pay.' : ' This browser does not report Apple Pay support.'}
                </p>
              )}

              {error && (
                <div className="notice error" role="alert">
                  {error}
                </div>
              )}

              <button className="pay" onClick={pay} disabled={!config?.configured || !product || busy}>
                {busy ? 'Opening Razorpay…' : product ? `Pay ${formatAmount(product.amount, product.currency)}` : 'Pay'}
              </button>
              <p className="muted small center">Secured by Razorpay Checkout · test cards and UPI IDs are in the README</p>
            </section>
          </>
        )}
      </main>

      {!result && config?.configured && config.subscriptionPlan && <Subscribe plan={config.subscriptionPlan} />}
    </div>
  );
}

function ResultCard({ result, onReset }: { result: Result; onReset: () => void }) {
  if (result.kind === 'success') return <SuccessCard initial={result.order} onReset={onReset} />;
  if (result.kind === 'dismissed') {
    return (
      <section className="card result">
        <div className="status-icon neutral" aria-hidden>
          ←
        </div>
        <h2>Checkout closed</h2>
        <p className="muted">No payment was made. You can pick a method and try again.</p>
        <button className="pay" onClick={onReset}>
          Back to checkout
        </button>
      </section>
    );
  }
  return (
    <section className="card result" role="alert">
      <div className="status-icon fail" aria-hidden>
        ✕
      </div>
      <h2>Payment failed</h2>
      <p>{result.reason}</p>
      <dl className="details">
        {result.code && (
          <>
            <dt>Error code</dt>
            <dd>{result.code}</dd>
          </>
        )}
        {result.paymentId && (
          <>
            <dt>Payment id</dt>
            <dd>{result.paymentId}</dd>
          </>
        )}
      </dl>
      <button className="pay" onClick={onReset}>
        Try again
      </button>
    </section>
  );
}

function SuccessCard({ initial, onReset }: { initial: OrderView; onReset: () => void }) {
  const [order, setOrder] = useState(initial);

  // The webhook may land a moment after the checkout callback: poll briefly.
  useEffect(() => {
    if (order.webhookConfirmed) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      api.order(order.orderId).then(setOrder, () => undefined);
      if (tries >= 10) clearInterval(timer);
    }, 3000);
    return () => clearInterval(timer);
  }, [order.orderId, order.webhookConfirmed]);

  return (
    <section className="card result">
      <div className="status-icon ok" aria-hidden>
        ✓
      </div>
      <h2>Payment successful</h2>
      <p className="muted">{formatAmount(order.amount, order.currency)} paid in test mode.</p>
      <dl className="details">
        <dt>Order id</dt>
        <dd>{order.orderId}</dd>
        <dt>Payment id</dt>
        <dd>{order.paymentId}</dd>
        {order.method && (
          <>
            <dt>Method</dt>
            <dd>{order.method}</dd>
          </>
        )}
        <dt>Signature</dt>
        <dd>{order.verified ? 'Verified on the server' : 'Not verified'}</dd>
        <dt>Webhook</dt>
        <dd>
          {order.webhookConfirmed
            ? 'payment.captured received and verified'
            : 'Waiting… (needs a public URL for the webhook, see README)'}
        </dd>
      </dl>
      <button className="pay" onClick={onReset}>
        Make another payment
      </button>
    </section>
  );
}

function MethodIcon({ id }: { id: MethodId }) {
  const common = { width: 28, height: 28, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true } as const;
  switch (id) {
    case 'card':
      return (
        <svg {...common}>
          <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
          <path d="M2.5 9.5h19M6 15h4" />
        </svg>
      );
    case 'gpay':
      return (
        <svg {...common}>
          <path d="M19.5 12.2c0-.6-.1-1.1-.2-1.7H12v3.2h4.2a3.7 3.7 0 0 1-1.6 2.4" />
          <path d="M14.6 16.1A6 6 0 1 1 16.2 7.8" />
        </svg>
      );
    case 'applepay':
      return (
        <svg {...common}>
          <path d="M15.5 3c0 1.7-1.3 3-3 3 0-1.7 1.3-3 3-3Z" />
          <path d="M12 8.2c-1 0-1.9-.7-3-.7-2.3 0-4 1.9-4 4.8 0 4 2.6 8.7 4.6 8.7 1 0 1.4-.6 2.4-.6s1.4.6 2.4.6c2 0 4.6-4.7 4.6-8.7 0-2.9-1.7-4.8-4-4.8-1.1 0-2 .7-3 .7Z" />
        </svg>
      );
    case 'upi':
      return (
        <svg {...common}>
          <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
          <path d="M10 6.5h4M9.5 15l2.5-6 2.5 6M10.5 12.8h3" />
        </svg>
      );
  }
}
