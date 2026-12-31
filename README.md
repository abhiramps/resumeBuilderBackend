# Resume Builder Backend

Serverless backend API for the ATS-Friendly Resume Builder application.

## Tech Stack

- **Runtime**: Node.js 24.x with TypeScript (strict)
- **Framework**: Express.js + Serverless Framework v4 (`serverless-http` + native esbuild)
- **Database**: PostgreSQL (Supabase), managed via Prisma 7 (`@prisma/adapter-pg`)
- **Authentication**: Supabase Auth (stateless JWT verification with 60s warm-container cache)
- **PDF Generation**: `puppeteer-core` + `@sparticuz/chromium` + metrically-compatible fonts Lambda layer
- **Validation & Logging**: Joi + Winston
- **Deployment**: AWS Lambda + HTTP API Gateway (`ap-south-1`)

## Project Structure

```
resumeBuilderBackend/
├── src/
│   ├── config/            # Environment configuration & validation
│   ├── handlers/          # Per-route Lambda handlers (Express + serverless-http)
│   ├── middleware/        # Auth, Joi validation, request logging, error handling
│   ├── services/          # Business logic & Prisma data access
│   ├── types/             # TypeScript domain interfaces
│   ├── utils/             # Express app factory, Prisma singleton, Supabase clients, errors, logger
│   └── validators/        # Joi request validation schemas
├── tests/
│   ├── unit/              # Unit tests
│   └── integration/       # Supertest integration tests
├── prisma/                # Prisma schema, migrations, and seed
├── email-templates/       # Branded Supabase Auth HTML templates (confirm, reset, email change)
├── scripts/               # Operational scripts (Lambda layer build, user sync, email template sync)
├── docs/                  # API reference, payment gateways guide, and email verification guide
├── eslint.config.mjs      # ESLint v9 flat config
└── serverless.yml         # AWS Lambda & HTTP API Gateway definition
```

## Setup

### Prerequisites

- Node.js 24.x LTS
- npm 10.x
- AWS CLI configured (for deployments)
- Supabase project (or local Supabase CLI — see `SUPABASE_LOCAL_SETUP.md`)

### Installation

1. Install dependencies:
   ```bash
   npm install
   ```

2. Copy environment variables:
   ```bash
   cp .env.example .env
   ```

3. Update `.env` with your `DATABASE_URL`, `DIRECT_URL`, `SUPABASE_URL`, `SUPABASE_KEY`, `SUPABASE_SERVICE_KEY`, and `FRONTEND_URL`.

4. Generate Prisma Client, apply migrations, seed defaults, and promote an admin:
   ```bash
   npm run prisma:generate
   npx prisma migrate deploy
   npm run prisma:seed
   npm run admin:promote -- your-email@example.com super_admin
   ```
   > `prisma.config.ts` uses `DIRECT_URL` (`:5432`) for Prisma CLI commands to avoid Supabase PgBouncer (`:6543`) advisory-lock hangs.

## Common Commands

```bash
# Development
npm run dev              # Start local serverless-offline with nodemon (http://localhost:3001)
npm run dev:local        # Same, loading .env.local (local Supabase stack)

# Quality & Testing
npm test                 # Run Jest test suites
npm run test:coverage    # Run Jest with coverage report
npm run typecheck        # TypeScript type-check (tsc --noEmit)
npm run lint             # Run ESLint across src/ and tests/
npm run format           # Format src/ and tests/ with Prettier
npm run format:check     # Check Prettier formatting

# Database & Admin
npm run prisma:generate  # Generate Prisma Client
npx prisma migrate deploy # Apply committed migrations (uses DIRECT_URL)
npm run prisma:migrate   # Run Prisma migrations (dev)
npm run prisma:seed      # Seed default templates, system settings, and plans
npm run prisma:studio    # Open Prisma Studio
npm run admin:promote -- <email> [user|admin|super_admin]  # Promote/demote admin user
npm run sync:users       # Sync users from Supabase Auth to Postgres
npm run email:sync-templates -- --dry-run                  # Preview/sync branded auth email templates to Supabase (see docs/EMAIL_VERIFICATION_GUIDE.md)

# Deployment
npm run deploy:dev       # Deploy to AWS dev stage (.env.dev)
npm run deploy:prod      # Deploy to AWS production stage (.env.prod)
npm run layer:publish    # Rebuild & publish Chromium + fonts Lambda layer
```
