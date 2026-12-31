import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import {
  AdminGatewayStatusResponse,
  BillingSettingsSnapshot,
  GatewayCredentialCheck,
  PaymentMode,
  PaymentProviderName,
  PublicBillingConfig,
} from '../../types/billing.types';

const CACHE_TTL_MS = 15_000;

interface CachedConfig {
  snapshot: BillingSettingsSnapshot;
  expiresAt: number;
}

let cachedConfig: CachedConfig | null = null;

export function evictGatewayConfigCache(): void {
  cachedConfig = null;
}

export function maskKeyPrefix(key?: string | null): string | null {
  if (!key || key.length < 10) return null;
  const head = key.slice(0, Math.min(10, key.length - 4));
  const tail = key.slice(-4);
  return `${head}...${tail}`;
}

export function deriveActivePaymentProvider(
  billingEnabled: boolean,
  stripeEnabled: boolean,
  razorpayEnabled: boolean
): 'none' | 'stripe' | 'razorpay' | 'both' {
  if (!billingEnabled || (!stripeEnabled && !razorpayEnabled)) {
    return 'none';
  }
  if (stripeEnabled && razorpayEnabled) return 'both';
  return stripeEnabled ? 'stripe' : 'razorpay';
}

export interface ResolvedStripeCredentials {
  secretKey: string | null;
  webhookSecret: string | null;
  modeMismatch: boolean;
  issues: string[];
}

export interface ResolvedRazorpayCredentials {
  keyId: string | null;
  keySecret: string | null;
  webhookSecret: string | null;
  modeMismatch: boolean;
  issues: string[];
}

export function resolveStripeCredentials(mode: PaymentMode): ResolvedStripeCredentials {
  const testSecret = process.env.STRIPE_TEST_SECRET_KEY?.trim() || null;
  const testWebhook = process.env.STRIPE_TEST_WEBHOOK_SECRET?.trim() || null;
  const defaultSecret = process.env.STRIPE_SECRET_KEY?.trim() || null;
  const defaultWebhook = process.env.STRIPE_WEBHOOK_SECRET?.trim() || null;

  const issues: string[] = [];
  let secretKey: string | null = null;
  let webhookSecret: string | null = null;
  let modeMismatch = false;

  if (mode === 'test') {
    if (testSecret) {
      secretKey = testSecret;
      webhookSecret = testWebhook || defaultWebhook;
    } else if (defaultSecret) {
      if (defaultSecret.startsWith('sk_live_') || defaultSecret.startsWith('rk_live_')) {
        modeMismatch = true;
        issues.push(
          'Payment mode is "test", but STRIPE_SECRET_KEY is a live key. Configure STRIPE_TEST_SECRET_KEY or switch to live mode.'
        );
      } else {
        secretKey = defaultSecret;
        webhookSecret = testWebhook || defaultWebhook;
      }
    } else {
      issues.push('Missing STRIPE_TEST_SECRET_KEY or STRIPE_SECRET_KEY environment variable.');
    }
  } else {
    if (!defaultSecret) {
      issues.push('Missing STRIPE_SECRET_KEY environment variable for live mode.');
    } else if (defaultSecret.startsWith('sk_test_') || defaultSecret.startsWith('rk_test_')) {
      modeMismatch = true;
      issues.push(
        'Payment mode is "live", but STRIPE_SECRET_KEY is a test key (sk_test_*). Configure a live sk_live_* key.'
      );
    } else {
      secretKey = defaultSecret;
      webhookSecret = defaultWebhook;
    }
  }

  if (secretKey && !webhookSecret) {
    issues.push(
      mode === 'test'
        ? 'Missing STRIPE_TEST_WEBHOOK_SECRET / STRIPE_WEBHOOK_SECRET (webhooks will be rejected).'
        : 'Missing STRIPE_WEBHOOK_SECRET (webhooks will be rejected).'
    );
  }

  return { secretKey, webhookSecret, modeMismatch, issues };
}

export function resolveRazorpayCredentials(mode: PaymentMode): ResolvedRazorpayCredentials {
  const testKeyId = process.env.RAZORPAY_TEST_KEY_ID?.trim() || null;
  const testKeySecret = process.env.RAZORPAY_TEST_KEY_SECRET?.trim() || null;
  const testWebhook = process.env.RAZORPAY_TEST_WEBHOOK_SECRET?.trim() || null;

  const defaultKeyId = process.env.RAZORPAY_KEY_ID?.trim() || null;
  const defaultKeySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || null;
  const defaultWebhook = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || null;

  const issues: string[] = [];
  let keyId: string | null = null;
  let keySecret: string | null = null;
  let webhookSecret: string | null = null;
  let modeMismatch = false;

  if (mode === 'test') {
    if (testKeyId && testKeySecret) {
      keyId = testKeyId;
      keySecret = testKeySecret;
      webhookSecret = testWebhook || defaultWebhook;
    } else if (defaultKeyId && defaultKeySecret) {
      if (defaultKeyId.startsWith('rzp_live_')) {
        modeMismatch = true;
        issues.push(
          'Payment mode is "test", but RAZORPAY_KEY_ID is a live key. Configure RAZORPAY_TEST_KEY_ID / RAZORPAY_TEST_KEY_SECRET or switch to live mode.'
        );
      } else {
        keyId = defaultKeyId;
        keySecret = defaultKeySecret;
        webhookSecret = testWebhook || defaultWebhook;
      }
    } else {
      issues.push(
        'Missing RAZORPAY_TEST_KEY_ID/SECRET or RAZORPAY_KEY_ID/SECRET environment variables.'
      );
    }
  } else {
    if (!defaultKeyId || !defaultKeySecret) {
      issues.push('Missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET environment variables for live mode.');
    } else if (defaultKeyId.startsWith('rzp_test_')) {
      modeMismatch = true;
      issues.push(
        'Payment mode is "live", but RAZORPAY_KEY_ID is a test key (rzp_test_*). Configure a live rzp_live_* key.'
      );
    } else {
      keyId = defaultKeyId;
      keySecret = defaultKeySecret;
      webhookSecret = defaultWebhook;
    }
  }

  if (keyId && keySecret && !webhookSecret) {
    issues.push(
      mode === 'test'
        ? 'Missing RAZORPAY_TEST_WEBHOOK_SECRET / RAZORPAY_WEBHOOK_SECRET (webhooks will be rejected).'
        : 'Missing RAZORPAY_WEBHOOK_SECRET (webhooks will be rejected).'
    );
  }

  return { keyId, keySecret, webhookSecret, modeMismatch, issues };
}

const BILLING_SETTING_DEFINITIONS: Record<
  string,
  { label: string; description: string; isPublic: boolean }
> = {
  billing_enabled: {
    label: 'Enable Paid Billing',
    description: 'Master switch to show pricing and checkout flows to users.',
    isPublic: true,
  },
  stripe_enabled: {
    label: 'Enable Stripe Gateway',
    description: 'Turn Stripe checkout and global card billing ON or OFF independently.',
    isPublic: true,
  },
  razorpay_enabled: {
    label: 'Enable Razorpay Gateway',
    description: 'Turn Razorpay checkout and India/INR UPI & card billing ON or OFF independently.',
    isPublic: true,
  },
  active_payment_provider: {
    label: 'Active Payment Provider',
    description: 'Derived active gateway routing: none, stripe, razorpay, or both.',
    isPublic: true,
  },
  payment_mode: {
    label: 'Payment Gateway Mode',
    description: 'Select test (sandbox) or live credentials resolved from server environment variables.',
    isPublic: true,
  },
  default_payment_provider: {
    label: 'Default Payment Gateway',
    description: 'Pre-selected checkout gateway when both Stripe and Razorpay are enabled.',
    isPublic: true,
  },
  default_currency: {
    label: 'Default Billing Currency',
    description: 'Default currency code for subscription pricing (e.g. USD, INR).',
    isPublic: true,
  },
  billing_trial_days: {
    label: 'Subscription Trial Days',
    description: 'Optional free trial period in days applied to new paid subscriptions (0 to disable).',
    isPublic: true,
  },
  billing_cancel_at_period_end: {
    label: 'Cancel Subscriptions at Period End',
    description:
      'When enabled, cancelled subscriptions remain active until the end of the current billing cycle.',
    isPublic: false,
  },
  billing_allow_plan_switch: {
    label: 'Allow Self-Service Plan Switching',
    description: 'Allow subscribers to switch between monthly/yearly cycles or plans from their account.',
    isPublic: true,
  },
};

export interface UpdateGatewayControlsInput {
  billingEnabled?: boolean;
  stripeEnabled?: boolean;
  razorpayEnabled?: boolean;
  paymentMode?: PaymentMode;
  defaultPaymentProvider?: PaymentProviderName;
  defaultCurrency?: string;
  trialDays?: number;
  cancelAtPeriodEnd?: boolean;
  allowPlanSwitch?: boolean;
}

export class GatewayConfigService {
  async getSettings(bypassCache = false): Promise<BillingSettingsSnapshot> {
    const now = Date.now();
    if (!bypassCache && cachedConfig && cachedConfig.expiresAt > now) {
      return cachedConfig.snapshot;
    }

    const keys = Object.keys(BILLING_SETTING_DEFINITIONS);
    let rows: Array<{ key: string; value: unknown }> = [];
    try {
      rows = await prisma.systemSetting.findMany({
        where: { key: { in: keys } },
        select: { key: true, value: true },
      });
    } catch {
      rows = [];
    }

    const map = new Map<string, unknown>(rows.map((r) => [r.key, r.value]));

    const legacyActive =
      typeof map.get('active_payment_provider') === 'string'
        ? (map.get('active_payment_provider') as string)
        : 'none';

    const billingEnabled = Boolean(map.get('billing_enabled') ?? false);
    const stripeEnabled = map.has('stripe_enabled')
      ? Boolean(map.get('stripe_enabled'))
      : legacyActive === 'stripe' || legacyActive === 'both';
    const razorpayEnabled = map.has('razorpay_enabled')
      ? Boolean(map.get('razorpay_enabled'))
      : legacyActive === 'razorpay' || legacyActive === 'both';

    const rawMode = map.get('payment_mode');
    const paymentMode: PaymentMode = rawMode === 'live' ? 'live' : 'test';

    const rawDefaultProvider = map.get('default_payment_provider');
    const defaultPaymentProvider: PaymentProviderName =
      rawDefaultProvider === 'razorpay' ? 'razorpay' : 'stripe';

    const rawCurrency = map.get('default_currency');
    const defaultCurrency =
      typeof rawCurrency === 'string' && rawCurrency.trim().length === 3
        ? rawCurrency.trim().toUpperCase()
        : 'USD';

    const rawTrial = map.get('billing_trial_days');
    const trialDays =
      typeof rawTrial === 'number' && Number.isFinite(rawTrial) && rawTrial >= 0
        ? Math.min(90, Math.floor(rawTrial))
        : 0;

    const cancelAtPeriodEnd = map.has('billing_cancel_at_period_end')
      ? Boolean(map.get('billing_cancel_at_period_end'))
      : true;

    const allowPlanSwitch = map.has('billing_allow_plan_switch')
      ? Boolean(map.get('billing_allow_plan_switch'))
      : true;

    const snapshot: BillingSettingsSnapshot = {
      billingEnabled,
      stripeEnabled,
      razorpayEnabled,
      paymentMode,
      defaultPaymentProvider,
      defaultCurrency,
      trialDays,
      cancelAtPeriodEnd,
      allowPlanSwitch,
    };

    cachedConfig = { snapshot, expiresAt: now + CACHE_TTL_MS };
    return snapshot;
  }

  getCredentialCheck(provider: PaymentProviderName, mode: PaymentMode): GatewayCredentialCheck {
    if (provider === 'stripe') {
      const creds = resolveStripeCredentials(mode);
      return {
        provider: 'stripe',
        mode,
        configured: Boolean(creds.secretKey) && !creds.modeMismatch,
        webhookConfigured: Boolean(creds.webhookSecret),
        modeMismatch: creds.modeMismatch,
        keyPrefix: maskKeyPrefix(creds.secretKey),
        issues: creds.issues,
      };
    }

    const creds = resolveRazorpayCredentials(mode);
    return {
      provider: 'razorpay',
      mode,
      configured: Boolean(creds.keyId && creds.keySecret) && !creds.modeMismatch,
      webhookConfigured: Boolean(creds.webhookSecret),
      modeMismatch: creds.modeMismatch,
      keyPrefix: maskKeyPrefix(creds.keyId),
      publicKeyId: creds.keyId,
      issues: creds.issues,
    };
  }

  buildPublicBillingConfigFromRows(
    rows: Array<{ key: string; value: unknown }>
  ): PublicBillingConfig {
    const map = new Map<string, unknown>(rows.map((r) => [r.key, r.value]));
    const legacyActive =
      typeof map.get('active_payment_provider') === 'string'
        ? (map.get('active_payment_provider') as string)
        : 'none';

    const billingEnabled = Boolean(map.get('billing_enabled') ?? false);
    const stripeEnabled = map.has('stripe_enabled')
      ? Boolean(map.get('stripe_enabled'))
      : legacyActive === 'stripe' || legacyActive === 'both';
    const razorpayEnabled = map.has('razorpay_enabled')
      ? Boolean(map.get('razorpay_enabled'))
      : legacyActive === 'razorpay' || legacyActive === 'both';

    const paymentMode: PaymentMode = map.get('payment_mode') === 'live' ? 'live' : 'test';
    const defaultPaymentProvider: PaymentProviderName =
      map.get('default_payment_provider') === 'razorpay' ? 'razorpay' : 'stripe';
    const rawCurrency = map.get('default_currency');
    const defaultCurrency =
      typeof rawCurrency === 'string' && rawCurrency.trim().length === 3
        ? rawCurrency.trim().toUpperCase()
        : 'USD';
    const rawTrial = map.get('billing_trial_days');
    const trialDays =
      typeof rawTrial === 'number' && Number.isFinite(rawTrial) && rawTrial >= 0
        ? Math.min(90, Math.floor(rawTrial))
        : 0;
    const allowPlanSwitch = map.has('billing_allow_plan_switch')
      ? Boolean(map.get('billing_allow_plan_switch'))
      : true;

    const stripeCheck = this.getCredentialCheck('stripe', paymentMode);
    const razorpayCheck = this.getCredentialCheck('razorpay', paymentMode);

    const stripeAvailable = billingEnabled && stripeEnabled && stripeCheck.configured;
    const razorpayAvailable = billingEnabled && razorpayEnabled && razorpayCheck.configured;

    return {
      enabled: billingEnabled && (stripeAvailable || razorpayAvailable),
      mode: paymentMode,
      defaultProvider:
        defaultPaymentProvider === 'razorpay' && razorpayAvailable
          ? 'razorpay'
          : stripeAvailable
            ? 'stripe'
            : razorpayAvailable
              ? 'razorpay'
              : defaultPaymentProvider,
      defaultCurrency,
      trialDays,
      allowPlanSwitch,
      gateways: {
        stripe: {
          enabled: stripeEnabled,
          available: stripeAvailable,
        },
        razorpay: {
          enabled: razorpayEnabled,
          available: razorpayAvailable,
          ...(razorpayAvailable && razorpayCheck.publicKeyId
            ? { keyId: razorpayCheck.publicKeyId }
            : {}),
        },
      },
    };
  }

  async getPublicBillingConfig(): Promise<PublicBillingConfig> {
    const settings = await this.getSettings();
    const stripeCheck = this.getCredentialCheck('stripe', settings.paymentMode);
    const razorpayCheck = this.getCredentialCheck('razorpay', settings.paymentMode);

    const stripeAvailable = settings.billingEnabled && settings.stripeEnabled && stripeCheck.configured;
    const razorpayAvailable =
      settings.billingEnabled && settings.razorpayEnabled && razorpayCheck.configured;

    return {
      enabled: settings.billingEnabled && (stripeAvailable || razorpayAvailable),
      mode: settings.paymentMode,
      defaultProvider:
        settings.defaultPaymentProvider === 'razorpay' && razorpayAvailable
          ? 'razorpay'
          : stripeAvailable
            ? 'stripe'
            : razorpayAvailable
              ? 'razorpay'
              : settings.defaultPaymentProvider,
      defaultCurrency: settings.defaultCurrency,
      trialDays: settings.trialDays,
      allowPlanSwitch: settings.allowPlanSwitch,
      gateways: {
        stripe: {
          enabled: settings.stripeEnabled,
          available: stripeAvailable,
        },
        razorpay: {
          enabled: settings.razorpayEnabled,
          available: razorpayAvailable,
          ...(razorpayAvailable && razorpayCheck.publicKeyId
            ? { keyId: razorpayCheck.publicKeyId }
            : {}),
        },
      },
    };
  }

  async getAdminGatewayStatus(): Promise<AdminGatewayStatusResponse> {
    const settings = await this.getSettings(true);
    const stripeCheck = this.getCredentialCheck('stripe', settings.paymentMode);
    const razorpayCheck = this.getCredentialCheck('razorpay', settings.paymentMode);

    return {
      settings,
      activePaymentProvider: deriveActivePaymentProvider(
        settings.billingEnabled,
        settings.stripeEnabled,
        settings.razorpayEnabled
      ),
      gateways: {
        stripe: {
          ...stripeCheck,
          enabled: settings.stripeEnabled,
          available: settings.billingEnabled && settings.stripeEnabled && stripeCheck.configured,
          webhookPath: '/webhooks/stripe',
        },
        razorpay: {
          ...razorpayCheck,
          enabled: settings.razorpayEnabled,
          available:
            settings.billingEnabled && settings.razorpayEnabled && razorpayCheck.configured,
          webhookPath: '/webhooks/razorpay',
        },
      },
    };
  }

  async updateGatewayControls(
    input: UpdateGatewayControlsInput,
    adminId: string
  ): Promise<{ before: BillingSettingsSnapshot; after: BillingSettingsSnapshot }> {
    const before = await this.getSettings(true);

    const next: BillingSettingsSnapshot = {
      billingEnabled: input.billingEnabled ?? before.billingEnabled,
      stripeEnabled: input.stripeEnabled ?? before.stripeEnabled,
      razorpayEnabled: input.razorpayEnabled ?? before.razorpayEnabled,
      paymentMode: input.paymentMode ?? before.paymentMode,
      defaultPaymentProvider: input.defaultPaymentProvider ?? before.defaultPaymentProvider,
      defaultCurrency: input.defaultCurrency
        ? input.defaultCurrency.toUpperCase()
        : before.defaultCurrency,
      trialDays: input.trialDays ?? before.trialDays,
      cancelAtPeriodEnd: input.cancelAtPeriodEnd ?? before.cancelAtPeriodEnd,
      allowPlanSwitch: input.allowPlanSwitch ?? before.allowPlanSwitch,
    };

    const derivedActive = deriveActivePaymentProvider(
      next.billingEnabled,
      next.stripeEnabled,
      next.razorpayEnabled
    );

    const entries: Array<[string, unknown]> = [
      ['billing_enabled', next.billingEnabled],
      ['stripe_enabled', next.stripeEnabled],
      ['razorpay_enabled', next.razorpayEnabled],
      ['active_payment_provider', derivedActive],
      ['payment_mode', next.paymentMode],
      ['default_payment_provider', next.defaultPaymentProvider],
      ['default_currency', next.defaultCurrency],
      ['billing_trial_days', next.trialDays],
      ['billing_cancel_at_period_end', next.cancelAtPeriodEnd],
      ['billing_allow_plan_switch', next.allowPlanSwitch],
    ];

    await prisma.$transaction(
      entries.map(([key, value]) => {
        const meta = BILLING_SETTING_DEFINITIONS[key];
        return prisma.systemSetting.upsert({
          where: { key },
          update: {
            value: value as Prisma.InputJsonValue,
            updatedBy: adminId,
          },
          create: {
            key,
            value: value as Prisma.InputJsonValue,
            category: 'billing',
            label: meta.label,
            description: meta.description,
            isPublic: meta.isPublic,
            updatedBy: adminId,
          },
        });
      })
    );

    evictGatewayConfigCache();
    return { before, after: next };
  }
}

export const gatewayConfigService = new GatewayConfigService();
