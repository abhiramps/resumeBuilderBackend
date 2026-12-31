export type PaymentProviderName = 'stripe' | 'razorpay';
export type PaymentMode = 'test' | 'live';
export type BillingCycle = 'monthly' | 'yearly';

export interface RegionalPriceEntry {
  monthly: number;
  yearly: number;
}

export type RegionalPricingMap = Record<string, RegionalPriceEntry>;

export interface PlanProviderIds {
  stripeMonthly?: string | null;
  stripeYearly?: string | null;
  razorpayMonthly?: string | null;
  razorpayYearly?: string | null;
  [key: string]: string | null | undefined;
}

export interface BillingSettingsSnapshot {
  billingEnabled: boolean;
  stripeEnabled: boolean;
  razorpayEnabled: boolean;
  paymentMode: PaymentMode;
  defaultPaymentProvider: PaymentProviderName;
  defaultCurrency: string;
  trialDays: number;
  cancelAtPeriodEnd: boolean;
  allowPlanSwitch: boolean;
}

export interface GatewayCredentialCheck {
  provider: PaymentProviderName;
  mode: PaymentMode;
  configured: boolean;
  webhookConfigured: boolean;
  modeMismatch: boolean;
  keyPrefix: string | null;
  publicKeyId?: string | null;
  issues: string[];
}

export interface PublicGatewayAvailability {
  enabled: boolean;
  available: boolean;
  keyId?: string;
}

export interface PublicBillingConfig {
  enabled: boolean;
  mode: PaymentMode;
  defaultProvider: PaymentProviderName;
  defaultCurrency: string;
  trialDays: number;
  allowPlanSwitch: boolean;
  gateways: {
    stripe: PublicGatewayAvailability;
    razorpay: PublicGatewayAvailability;
  };
}

export interface AdminGatewayStatusResponse {
  settings: BillingSettingsSnapshot;
  activePaymentProvider: 'none' | 'stripe' | 'razorpay' | 'both';
  gateways: {
    stripe: GatewayCredentialCheck & {
      enabled: boolean;
      available: boolean;
      webhookPath: string;
    };
    razorpay: GatewayCredentialCheck & {
      enabled: boolean;
      available: boolean;
      webhookPath: string;
    };
  };
}

export interface CreateCheckoutInput {
  planSlug: string;
  billingCycle: BillingCycle;
  provider: PaymentProviderName;
  currency?: string;
}

export interface StripeCheckoutResult {
  provider: 'stripe';
  sessionId: string;
  checkoutUrl: string;
}

export interface RazorpayCheckoutResult {
  provider: 'razorpay';
  subscriptionId: string;
  keyId: string;
  planName: string;
  planSlug: string;
  billingCycle: BillingCycle;
  amount: number;
  currency: string;
  prefill: {
    name?: string | null;
    email: string;
  };
}

export type CheckoutResult = StripeCheckoutResult | RazorpayCheckoutResult;

export interface VerifyRazorpayInput {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
}

export interface GatewayConnectionTestResult {
  provider: PaymentProviderName;
  mode: PaymentMode;
  ok: boolean;
  latencyMs: number;
  message: string;
  details?: Record<string, unknown>;
}
