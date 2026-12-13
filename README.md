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
├── scripts/               # Operational scripts (Lambda layer build, user sync)
├── docs/                  # API reference and usage examples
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

4. Generate Prisma Client and push/migrate schema:
   ```bash
   npm run prisma:generate
   npm run prisma:push
   ```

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

# Database
npm run prisma:generate  # Generate Prisma Client
npm run prisma:migrate   # Run Prisma migrations
npm run prisma:studio    # Open Prisma Studio

# Deployment
npm run deploy:dev       # Deploy to AWS dev stage (.env.dev)
npm run deploy:prod      # Deploy to AWS production stage (.env.prod)
npm run layer:publish    # Rebuild & publish Chromium + fonts Lambda layer
```
