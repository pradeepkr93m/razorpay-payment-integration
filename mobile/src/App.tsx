import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { api, ApiError, API_URL, formatAmount, type CheckoutSuccess, type CreatedOrder, type OrderView, type PublicConfig } from './api';
import { openCheckout, type CheckoutResult } from './checkout';

type Result =
  | { kind: 'paid'; order: OrderView }
  /** Checkout succeeded but the server has not confirmed it. The customer may have been charged. */
  | { kind: 'unconfirmed'; payload: CheckoutSuccess; reason: string }
  | { kind: 'failed'; title: string; message: string; action: string; paymentId?: string };

type Failure = Extract<CheckoutResult, { ok: false }>;

function describeFailure({ kind, description, paymentId }: Failure): Result {
  switch (kind) {
    case 'network':
      return {
        kind: 'failed',
        title: 'Connection lost',
        message: 'Razorpay could not be reached. Check your connection and try again.',
        action: 'Try again',
      };
    case 'tls':
      return {
        kind: 'failed',
        title: 'Device not supported',
        message: 'This device or its Android version does not support the secure connection payments need.',
        action: 'Back',
      };
    case 'invalid_options':
      return {
        kind: 'failed',
        title: 'Payment unavailable',
        message: 'Checkout could not start because of a problem on our side.',
        action: 'Back',
      };
    default:
      return { kind: 'failed', title: 'Payment failed', message: description, action: 'Try again', paymentId };
  }
}

export function App() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [productId, setProductId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  // The last unpaid order. Trying again reuses it, so one purchase is one
  // Razorpay order and cannot be paid twice.
  const unpaidRef = useRef<{ productId: string; order: CreatedOrder } | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    api.config().then(
      (loaded) => {
        setConfig(loaded);
        setProductId((current) => current ?? loaded.products[0]?.id ?? null);
      },
      (e: Error) => setLoadError(e.message),
    );
  }, []);
  useEffect(load, [load]);

  const product = config?.products.find((p) => p.id === productId);

  function showPaid(order: OrderView) {
    unpaidRef.current = null;
    setResult({ kind: 'paid', order });
  }

  /** Asks the server to check the signature. Only its answer makes a payment "paid". */
  async function confirm(payload: CheckoutSuccess) {
    setBusy(true);
    try {
      showPaid((await api.verify(payload)).order);
    } catch (e) {
      setResult({ kind: 'unconfirmed', payload, reason: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  /** Returns the order to pay, or null when an earlier attempt turned out to be paid. */
  async function getOrder(id: string): Promise<CreatedOrder | null> {
    const unpaid = unpaidRef.current;
    if (unpaid?.productId === id) {
      try {
        const current = await api.order(unpaid.order.orderId);
        if (current.status === 'paid') {
          showPaid(current);
          return null;
        }
        return unpaid.order;
      } catch (e) {
        // Only a 404 means the order is gone (memory store restarted). On any other
        // error stop here: a second order could be paid as well as the first.
        if (!(e instanceof ApiError && e.status === 404)) throw e;
      }
    }
    const order = await api.createOrder(id);
    unpaidRef.current = { productId: id, order };
    return order;
  }

  async function pay() {
    if (!product || busy) return;
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const order = await getOrder(product.id);
      if (!order) return;
      const outcome = await openCheckout(order);
      if (outcome.ok) await confirm(outcome.payload);
      // Cancelling is the customer's choice, not an error: just return to the order.
      else if (outcome.kind !== 'cancelled') setResult(describeFailure(outcome));
    } catch (e) {
      setError(`Could not start the payment: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.screen}>
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.header}>
            <Text style={styles.brand}>{config?.merchantName ?? 'Razorpay Payments'}</Text>
            <Text style={styles.badge}>TEST MODE</Text>
          </View>

          {loadError ? (
            <View style={styles.card}>
              <Text style={styles.title}>Cannot load products</Text>
              <Text style={styles.muted}>{loadError}</Text>
              <Text style={styles.muted}>Server: {API_URL}</Text>
              <Button label="Try again" onPress={load} />
            </View>
          ) : !config ? (
            <ActivityIndicator style={styles.loading} />
          ) : result ? (
            <ResultCard
              result={result}
              busy={busy}
              onConfirm={confirm}
              onBack={() => setResult(null)}
            />
          ) : (
            <View style={styles.card}>
              <Text style={styles.title}>Your order</Text>
              {config.products.map((p) => (
                <Pressable
                  key={p.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: p.id === productId, disabled: busy }}
                  disabled={busy}
                  onPress={() => setProductId(p.id)}
                  style={[styles.product, p.id === productId && styles.selected]}
                >
                  <View style={styles.productText}>
                    <Text style={styles.productName}>{p.name}</Text>
                    <Text style={styles.muted}>{p.description}</Text>
                  </View>
                  <Text style={styles.price}>{formatAmount(p.amount, p.currency)}</Text>
                </Pressable>
              ))}
              {!config.configured && (
                <Text style={styles.warning}>Payments are off: the server has no Razorpay test keys.</Text>
              )}
              {error && (
                <Text style={styles.error} accessibilityRole="alert">
                  {error}
                </Text>
              )}
              <Button
                label={busy ? 'Please wait…' : product ? `Pay ${formatAmount(product.amount, product.currency)}` : 'Pay'}
                disabled={busy || !product || !config.configured}
                onPress={pay}
              />
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function ResultCard({
  result,
  busy,
  onConfirm,
  onBack,
}: {
  result: Result;
  busy: boolean;
  onConfirm: (payload: CheckoutSuccess) => void;
  onBack: () => void;
}) {
  switch (result.kind) {
    case 'paid':
      return (
        <View style={styles.card}>
          <Text style={[styles.title, styles.success]}>Payment successful</Text>
          <Text>{formatAmount(result.order.amount, result.order.currency)} paid in test mode.</Text>
          <Text style={styles.muted}>Confirmed by the server.</Text>
          <Text style={styles.muted} selectable>
            Order {result.order.orderId}
          </Text>
          <Text style={styles.muted} selectable>
            Payment {result.order.paymentId}
          </Text>
          <Button label="Make another payment" onPress={onBack} />
        </View>
      );
    case 'unconfirmed':
      return (
        <View style={styles.card} accessibilityRole="alert">
          <Text style={styles.title}>Payment not confirmed yet</Text>
          <Text>You may have been charged. Check again before paying a second time.</Text>
          <Text style={styles.error}>{result.reason}</Text>
          <Text style={styles.muted} selectable>
            Payment {result.payload.razorpay_payment_id}
          </Text>
          <Button
            label={busy ? 'Checking…' : 'Check again'}
            disabled={busy}
            onPress={() => onConfirm(result.payload)}
          />
          <Button label="Back to order" secondary disabled={busy} onPress={onBack} />
        </View>
      );
    case 'failed':
      return (
        <View style={styles.card} accessibilityRole="alert">
          <Text style={[styles.title, styles.error]}>{result.title}</Text>
          <Text>{result.message}</Text>
          {result.paymentId && (
            <Text style={styles.muted} selectable>
              Payment {result.paymentId}
            </Text>
          )}
          <Button label={result.action} onPress={onBack} />
        </View>
      );
  }
}

function Button({
  label,
  onPress,
  disabled = false,
  secondary = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, secondary && styles.buttonSecondary, disabled && styles.buttonDisabled]}
    >
      <Text style={[styles.buttonText, secondary && styles.buttonTextSecondary]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f6f7fb' },
  content: { padding: 20, gap: 16 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  brand: { flexShrink: 1, fontSize: 18, fontWeight: '600', color: '#101828' },
  badge: { fontSize: 11, fontWeight: '600', color: '#b54708' },
  loading: { marginTop: 48 },
  card: { backgroundColor: '#fff', borderRadius: 14, padding: 18, gap: 12, borderWidth: 1, borderColor: '#e3e7ef' },
  title: { fontSize: 18, fontWeight: '600', color: '#101828' },
  muted: { color: '#5b6474' },
  warning: { color: '#b54708' },
  error: { color: '#b42318' },
  success: { color: '#067647' },
  product: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e3e7ef',
  },
  selected: { borderColor: '#155eef', backgroundColor: '#eef4ff' },
  productText: { flex: 1, gap: 2 },
  productName: { fontWeight: '600', color: '#101828' },
  price: { fontWeight: '600', color: '#101828' },
  button: { backgroundColor: '#155eef', borderRadius: 12, padding: 15, alignItems: 'center' },
  buttonSecondary: { backgroundColor: 'transparent' },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 16 },
  buttonTextSecondary: { color: '#155eef' },
});
