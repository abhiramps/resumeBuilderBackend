import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const DEFAULT_TEMPLATES = [
  {
    slug: 'professional',
    name: 'Professional',
    description: 'Professional template based on successful backend engineer resume',
    category: 'professional',
    engineType: 'builtin',
    atsScore: 95,
    bestFor: 'Backend engineers, technical roles, professional presentation',
    features: [
      'Centered header',
      'Category skills',
      'Professional colors',
      'Single-page optimized',
    ],
    requiredTier: 'free',
    isActive: true,
    isDefault: true,
    sortOrder: 1,
    config: {
      layout: { type: 'single-column', maxWidth: 800, sectionSpacing: 18 },
      header: {
        style: 'classic',
        alignment: 'center',
        showBottomBorder: true,
        borderThickness: 2,
        nameTransform: 'uppercase',
        contactSeparator: 'pipe',
      },
      typography: {
        fontFamily: 'Arial, Helvetica, sans-serif',
        nameSize: 22,
        titleSize: 12,
        sectionHeaderSize: 12,
        bodySize: 10,
        lineHeight: 1.35,
      },
      colors: {
        primary: '#2c3e50',
        secondary: '#555555',
        text: '#333333',
        muted: '#666666',
        background: '#ffffff',
      },
      sections: {
        headerTransform: 'uppercase',
        headerDecoration: 'border-bottom',
        bulletStyle: 'disc',
        dateAlignment: 'right',
        skillsDisplay: 'categorized',
      },
    },
    defaultLayout: {
      fontFamily: 'Arial, Helvetica, sans-serif',
      fontSize: { name: 22, title: 12, sectionHeader: 12, body: 10 },
      lineHeight: 1.35,
      sectionSpacing: 18,
      pageMargins: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
      colors: { primary: '#2c3e50', secondary: '#555555', text: '#333333' },
    },
  },
  {
    slug: 'classic',
    name: 'Classic',
    description: 'Traditional chronological format with clean typography',
    category: 'professional',
    engineType: 'builtin',
    atsScore: 95,
    bestFor: 'Traditional industries, conservative companies, senior roles',
    features: ['Times New Roman font', 'Centered header', 'Traditional bullets', 'Single column'],
    requiredTier: 'free',
    isActive: true,
    isDefault: false,
    sortOrder: 2,
    config: {
      layout: { type: 'single-column', maxWidth: 800, sectionSpacing: 16 },
      header: {
        style: 'classic',
        alignment: 'center',
        showBottomBorder: true,
        borderThickness: 2,
        nameTransform: 'uppercase',
        contactSeparator: 'gap',
      },
      typography: {
        fontFamily: 'Times New Roman, serif',
        nameSize: 24,
        titleSize: 14,
        sectionHeaderSize: 12,
        bodySize: 10,
        lineHeight: 1.35,
      },
      colors: {
        primary: '#2c3e50',
        secondary: '#555555',
        text: '#333333',
        muted: '#666666',
        background: '#ffffff',
      },
      sections: {
        headerTransform: 'uppercase',
        headerDecoration: 'border-bottom',
        bulletStyle: 'disc',
        dateAlignment: 'right',
        skillsDisplay: 'inline',
      },
    },
    defaultLayout: {
      fontFamily: 'Times New Roman, serif',
      fontSize: { name: 24, title: 14, sectionHeader: 12, body: 10 },
      lineHeight: 1.35,
      sectionSpacing: 16,
      pageMargins: { top: 0.6, right: 0.6, bottom: 0.6, left: 0.6 },
      colors: { primary: '#2c3e50', secondary: '#555555', text: '#333333' },
    },
  },
  {
    slug: 'modern',
    name: 'Modern',
    description: 'Clean, contemporary design with visual accents',
    category: 'modern',
    engineType: 'builtin',
    atsScore: 92,
    bestFor: 'Tech companies, startups, creative roles, modern industries',
    features: ['Sans-serif font', 'Accent colors', 'Grid skills layout', 'Contemporary style'],
    requiredTier: 'free',
    isActive: true,
    isDefault: false,
    sortOrder: 3,
    config: {
      layout: { type: 'single-column', maxWidth: 850, sectionSpacing: 20 },
      header: {
        style: 'modern-banner',
        alignment: 'center',
        showBottomBorder: false,
        nameTransform: 'none',
        contactSeparator: 'dot',
      },
      typography: {
        fontFamily: 'Inter, Arial, sans-serif',
        nameSize: 26,
        titleSize: 16,
        sectionHeaderSize: 14,
        bodySize: 10,
        lineHeight: 1.4,
      },
      colors: {
        primary: '#2563eb',
        secondary: '#64748b',
        text: '#1e293b',
        muted: '#64748b',
        background: '#ffffff',
      },
      sections: {
        headerTransform: 'capitalize',
        headerDecoration: 'background-pill',
        bulletStyle: 'disc',
        dateAlignment: 'right',
        skillsDisplay: 'grid',
      },
    },
    defaultLayout: {
      fontFamily: 'Inter, Arial, sans-serif',
      fontSize: { name: 26, title: 16, sectionHeader: 14, body: 10 },
      lineHeight: 1.4,
      sectionSpacing: 20,
      pageMargins: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
      colors: { primary: '#2563eb', secondary: '#64748b', text: '#1e293b' },
    },
  },
  {
    slug: 'minimal',
    name: 'Minimal',
    description: 'Ultra-clean, space-efficient design',
    category: 'minimal',
    engineType: 'builtin',
    atsScore: 100,
    bestFor: 'Experienced candidates, single-page resumes, maximum content',
    features: ['Maximum density', 'Black & white', 'Minimal spacing', 'Space-optimized'],
    requiredTier: 'free',
    isActive: true,
    isDefault: false,
    sortOrder: 4,
    config: {
      layout: { type: 'single-column', maxWidth: 750, sectionSpacing: 12 },
      header: {
        style: 'minimal',
        alignment: 'left',
        showBottomBorder: false,
        nameTransform: 'none',
        contactSeparator: 'pipe',
      },
      typography: {
        fontFamily: 'Calibri, Arial, sans-serif',
        nameSize: 22,
        titleSize: 12,
        sectionHeaderSize: 10,
        bodySize: 9.5,
        lineHeight: 1.25,
      },
      colors: {
        primary: '#000000',
        secondary: '#666666',
        text: '#333333',
        muted: '#666666',
        background: '#ffffff',
      },
      sections: {
        headerTransform: 'uppercase',
        headerDecoration: 'none',
        bulletStyle: 'hyphen',
        dateAlignment: 'right',
        skillsDisplay: 'inline',
      },
    },
    defaultLayout: {
      fontFamily: 'Calibri, Arial, sans-serif',
      fontSize: { name: 22, title: 12, sectionHeader: 10, body: 9.5 },
      lineHeight: 1.25,
      sectionSpacing: 12,
      pageMargins: { top: 0.4, right: 0.4, bottom: 0.4, left: 0.4 },
      colors: { primary: '#000000', secondary: '#666666', text: '#333333' },
    },
  },
  {
    slug: 'academic',
    name: 'Academic',
    description: 'LaTeX-inspired academic resume for research and FAANG positions',
    category: 'academic',
    engineType: 'builtin',
    atsScore: 98,
    bestFor: 'Academic positions, research roles, FAANG applications, graduate students',
    features: [
      'LaTeX-style layout',
      'Serif typography',
      'Centered header',
      'Traditional formatting',
    ],
    requiredTier: 'free',
    isActive: true,
    isDefault: false,
    sortOrder: 5,
    config: {
      layout: { type: 'single-column', maxWidth: 800, sectionSpacing: 16 },
      header: {
        style: 'classic',
        alignment: 'center',
        showBottomBorder: false,
        nameTransform: 'none',
        contactSeparator: 'pipe',
      },
      typography: {
        fontFamily: 'Georgia, Times New Roman, serif',
        nameSize: 20,
        titleSize: 11,
        sectionHeaderSize: 11,
        bodySize: 10,
        lineHeight: 1.3,
      },
      colors: {
        primary: '#000000',
        secondary: '#333333',
        text: '#000000',
        muted: '#444444',
        background: '#ffffff',
      },
      sections: {
        headerTransform: 'uppercase',
        headerDecoration: 'border-bottom',
        bulletStyle: 'disc',
        dateAlignment: 'right',
        skillsDisplay: 'categorized',
      },
    },
    defaultLayout: {
      fontFamily: 'Georgia, Times New Roman, serif',
      fontSize: { name: 20, title: 11, sectionHeader: 11, body: 10 },
      lineHeight: 1.3,
      sectionSpacing: 16,
      pageMargins: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
      colors: { primary: '#000000', secondary: '#333333', text: '#000000' },
    },
  },
  {
    slug: 'professional-sample-1',
    name: 'Professional Sample 1',
    description: 'ATS-optimized professional template with standard bullets',
    category: 'professional',
    engineType: 'builtin',
    atsScore: 100,
    bestFor: 'Backend engineers, technical roles, ATS-heavy applications',
    features: [
      'Standard hyphens',
      'Enhanced Cert IDs',
      'Centered header',
      'Maximum ATS parsing',
    ],
    requiredTier: 'free',
    isActive: true,
    isDefault: false,
    sortOrder: 6,
    config: {
      layout: { type: 'single-column', maxWidth: 800, sectionSpacing: 18 },
      header: {
        style: 'classic',
        alignment: 'center',
        showBottomBorder: true,
        borderThickness: 1,
        nameTransform: 'uppercase',
        contactSeparator: 'pipe',
      },
      typography: {
        fontFamily: 'Arial, Helvetica, sans-serif',
        nameSize: 22,
        titleSize: 12,
        sectionHeaderSize: 12,
        bodySize: 10,
        lineHeight: 1.35,
      },
      colors: {
        primary: '#2c3e50',
        secondary: '#555555',
        text: '#333333',
        muted: '#666666',
        background: '#ffffff',
      },
      sections: {
        headerTransform: 'uppercase',
        headerDecoration: 'border-bottom',
        bulletStyle: 'hyphen',
        dateAlignment: 'right',
        skillsDisplay: 'categorized',
      },
    },
    defaultLayout: {
      fontFamily: 'Arial, Helvetica, sans-serif',
      fontSize: { name: 22, title: 12, sectionHeader: 12, body: 10 },
      lineHeight: 1.35,
      sectionSpacing: 18,
      pageMargins: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
      colors: { primary: '#2c3e50', secondary: '#555555', text: '#333333' },
    },
  },
];

const DEFAULT_SETTINGS = [
  {
    key: 'maintenance_mode',
    value: false,
    category: 'general',
    label: 'Maintenance Mode',
    description: 'Temporarily display a maintenance notice to non-admin users.',
    isPublic: true,
  },
  {
    key: 'announcement_banner',
    value: { enabled: false, text: '', type: 'info' },
    category: 'general',
    label: 'Announcement Banner',
    description: 'Optional site-wide announcement shown at the top of the app.',
    isPublic: true,
  },
  {
    key: 'allow_signups',
    value: true,
    category: 'general',
    label: 'Allow New Signups',
    description: 'Enable or pause new user registrations.',
    isPublic: true,
  },
  {
    key: 'free_max_resumes',
    value: 5,
    category: 'limits',
    label: 'Free Tier Max Resumes',
    description: 'Maximum number of resumes a free-tier user can create.',
    isPublic: false,
  },
  {
    key: 'free_max_exports_per_month',
    value: 10,
    category: 'limits',
    label: 'Free Tier Monthly Exports',
    description: 'Maximum PDF exports per month for free-tier users.',
    isPublic: false,
  },
  {
    key: 'free_max_ai_imports',
    value: 3,
    category: 'limits',
    label: 'Free Tier AI Resume Imports',
    description: 'Maximum AI-enhanced resume imports for free-tier users (-1 for unlimited).',
    isPublic: false,
  },
  {
    key: 'free_max_ai_ats_checks',
    value: 5,
    category: 'limits',
    label: 'Free Tier Monthly AI ATS Checks',
    description: 'Maximum AI ATS analyses per month for free-tier users (-1 for unlimited).',
    isPublic: false,
  },
  {
    key: 'max_versions_per_resume',
    value: 20,
    category: 'limits',
    label: 'Max Versions Per Resume',
    description: 'Maximum saved version snapshots per resume.',
    isPublic: false,
  },
  {
    key: 'enable_public_sharing',
    value: true,
    category: 'features',
    label: 'Enable Public Resume Sharing',
    description: 'Allow users to publish public shareable links for their resumes.',
    isPublic: true,
  },
  {
    key: 'enable_pdf_export',
    value: true,
    category: 'features',
    label: 'Enable PDF Export',
    description: 'Allow users to export resumes as PDF.',
    isPublic: true,
  },
  {
    key: 'enable_premium_templates',
    value: false,
    category: 'features',
    label: 'Enable Premium Template Gating',
    description: 'Require a paid subscription tier for templates marked as Pro/Enterprise.',
    isPublic: true,
  },
  {
    key: 'active_payment_provider',
    value: 'none',
    category: 'billing',
    label: 'Active Payment Provider',
    description: 'Derived active gateway routing: none, stripe, razorpay, or both.',
    isPublic: true,
  },
  {
    key: 'stripe_enabled',
    value: false,
    category: 'billing',
    label: 'Enable Stripe Gateway',
    description: 'Turn Stripe checkout and global card billing ON or OFF independently.',
    isPublic: true,
  },
  {
    key: 'razorpay_enabled',
    value: false,
    category: 'billing',
    label: 'Enable Razorpay Gateway',
    description: 'Turn Razorpay checkout and India/INR UPI & card billing ON or OFF independently.',
    isPublic: true,
  },
  {
    key: 'payment_mode',
    value: 'test',
    category: 'billing',
    label: 'Payment Gateway Mode',
    description: 'Select test (sandbox) or live credentials resolved from server environment variables.',
    isPublic: true,
  },
  {
    key: 'default_payment_provider',
    value: 'stripe',
    category: 'billing',
    label: 'Default Payment Gateway',
    description: 'Pre-selected checkout gateway when both Stripe and Razorpay are enabled.',
    isPublic: true,
  },
  {
    key: 'default_currency',
    value: 'USD',
    category: 'billing',
    label: 'Default Billing Currency',
    description: 'Default currency code for subscription pricing (e.g. USD, INR).',
    isPublic: true,
  },
  {
    key: 'billing_enabled',
    value: false,
    category: 'billing',
    label: 'Enable Paid Billing',
    description: 'Master switch to show pricing and checkout flows to users.',
    isPublic: true,
  },
  {
    key: 'billing_trial_days',
    value: 0,
    category: 'billing',
    label: 'Subscription Trial Days',
    description: 'Optional free trial period in days applied to new paid subscriptions (0 to disable).',
    isPublic: true,
  },
  {
    key: 'billing_cancel_at_period_end',
    value: true,
    category: 'billing',
    label: 'Cancel Subscriptions at Period End',
    description: 'When enabled, cancelled subscriptions remain active until the end of the current billing cycle.',
    isPublic: false,
  },
  {
    key: 'billing_allow_plan_switch',
    value: true,
    category: 'billing',
    label: 'Allow Self-Service Plan Switching',
    description: 'Allow subscribers to switch between monthly/yearly cycles or plans from their account.',
    isPublic: true,
  },
];

const DEFAULT_PLANS = [
  {
    slug: 'free',
    name: 'Free',
    description: 'Everything you need to build and export ATS-friendly resumes.',
    priceMonthly: new Prisma.Decimal(0),
    priceYearly: new Prisma.Decimal(0),
    currency: 'USD',
    regionalPricing: {
      USD: { monthly: 0, yearly: 0 },
      INR: { monthly: 0, yearly: 0 },
    },
    features: [
      'Up to 5 resumes',
      'All free ATS-optimized templates',
      'PDF export',
      'Public share links',
    ],
    limits: {
      maxResumes: 5,
      maxExportsPerMonth: 10,
      aiImports: 3,
      aiAtsChecks: 5,
      premiumTemplates: false,
    },
    providerIds: {},
    isActive: true,
    sortOrder: 1,
  },
  {
    slug: 'pro',
    name: 'Pro',
    description: 'Unlimited resumes, premium templates, and priority exports.',
    priceMonthly: new Prisma.Decimal(9),
    priceYearly: new Prisma.Decimal(79),
    currency: 'USD',
    regionalPricing: {
      USD: { monthly: 9, yearly: 79 },
      INR: { monthly: 499, yearly: 4499 },
    },
    features: [
      'Unlimited resumes & version history',
      'Access to all Pro templates',
      'Unlimited PDF exports',
      '50 AI imports & 50 AI ATS checks / month',
      'Priority support',
    ],
    limits: {
      maxResumes: -1,
      maxExportsPerMonth: -1,
      aiImports: 50,
      aiAtsChecks: 50,
      premiumTemplates: true,
    },
    providerIds: {
      stripeMonthly: null,
      stripeYearly: null,
      razorpayMonthly: null,
      razorpayYearly: null,
    },
    isActive: false,
    sortOrder: 2,
  },
];

async function main() {
  console.log('🌱 Starting database seed...');

  for (const tpl of DEFAULT_TEMPLATES) {
    await prisma.resumeTemplate.upsert({
      where: { slug: tpl.slug },
      update: {
        name: tpl.name,
        description: tpl.description,
        category: tpl.category,
        atsScore: tpl.atsScore,
        bestFor: tpl.bestFor,
        features: tpl.features,
        sortOrder: tpl.sortOrder,
      },
      create: {
        ...tpl,
        config: tpl.config as Prisma.InputJsonValue,
        defaultLayout: tpl.defaultLayout as Prisma.InputJsonValue,
      },
    });
  }
  console.log(`✅ Seeded ${DEFAULT_TEMPLATES.length} resume templates`);

  for (const setting of DEFAULT_SETTINGS) {
    await prisma.systemSetting.upsert({
      where: { key: setting.key },
      update: {
        category: setting.category,
        label: setting.label,
        description: setting.description,
        isPublic: setting.isPublic,
      },
      create: {
        ...setting,
        value: setting.value as Prisma.InputJsonValue,
      },
    });
  }
  console.log(`✅ Seeded ${DEFAULT_SETTINGS.length} system settings`);

  for (const plan of DEFAULT_PLANS) {
    await prisma.subscriptionPlan.upsert({
      where: { slug: plan.slug },
      update: {
        name: plan.name,
        description: plan.description,
        sortOrder: plan.sortOrder,
      },
      create: {
        ...plan,
        regionalPricing: plan.regionalPricing as Prisma.InputJsonValue,
        features: plan.features as Prisma.InputJsonValue,
        limits: plan.limits as Prisma.InputJsonValue,
        providerIds: plan.providerIds as Prisma.InputJsonValue,
      },
    });
  }
  console.log(`✅ Seeded ${DEFAULT_PLANS.length} subscription plans`);

  console.log('🎉 Database seeded successfully');
}

main()
  .catch((e) => {
    console.error('❌ Error seeding database:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
