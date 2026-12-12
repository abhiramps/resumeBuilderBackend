# Resume Builder Backend

Serverless backend API for the ATS-Friendly Resume Builder application.

## Tech Stack

- **Runtime**: Node.js 24.x with TypeScript
- **Framework**: Express.js + Serverless Framework
- **Database**: Supabase (PostgreSQL)
- **ORM**: Prisma
- **Authentication**: Supabase Auth
- **Payments**: Stripe
- **Deployment**: AWS Lambda + API Gateway

## Project Structure

```
resumeBuilderBackend/
├── src/
│   ├── handlers/          # Lambda function handlers
│   ├── services/          # Business logic
│   ├── models/            # Database models
│   ├── middleware/        # Express middleware
│   ├── utils/             # Utility functions
│   ├── types/             # TypeScript types
│   └── config/            # Configuration
├── tests/                 # Test files
├── prisma/                # Prisma schema and migrations
├── docs/                  # Documentation
└── serverless.yml         # Serverless config
```

## Setup

### Prerequisites

- Node.js 24.x LTS
- npm 10.x or yarn 4.x
- AWS CLI configured
- Supabase account

### Installation

1. Install dependencies:
```bash
npm install
```

2. Copy environment variables:
```bash
cp .env.example .env
```

3. Update `.env` with your credentials:
   - Supabase URL and keys
   - Stripe keys
   - JWT secret
   - Database URL

4. Generate Prisma Client:
```bash
npm run prisma:generate
```

5. Push schema to database:
```bash
npm run prisma:push
```

## Development

### Start local server:
```bash
npm run dev
```

Server runs at `http://localhost:3000`

### Test health endpoint:
```bash
curl http://localhost:3000/health
```

### Other commands:
```bash
# Build TypeScript
npm run build

# Run tests
npm test

# Lint code
npm run lint

# Format code
npm run format

# Open Prisma Studio
npm run prisma:studio
```

## Deployment

### Deploy to dev (`https://dev-api.resumebuildr.org`):
```bash
npm run deploy:dev
```

### Deploy to production (`https://api.resumebuildr.org`):
```bash
npm run deploy:prod
```

### Rebuild & publish the Chromium + Fonts Lambda Layer:
```bash
npm run layer:publish
```

## PDF Export, Font Parity & Bundle Size Architecture

- **Server-side PDF generation (`POST /resumes/export`):** Handled by the `exportPdf` Lambda using `puppeteer-core` + `@sparticuz/chromium` loaded from the `chromium-sparticuz` Lambda Layer (`3008 MB` memory, `2048 MB` ephemeral storage, warm browser reuse, `setGraphicsMode = false`).
- **Bundle size optimization (68–70 MB → 370 kB–1.8 MB):** `@sparticuz/chromium` is configured in **both** `build.esbuild.external` and `build.esbuild.exclude` in `serverless.yml`, keeping it as a runtime layer import without copying `node_modules/@sparticuz/chromium` into any of the 7 function zips.
- **Deployed PDF font parity:** `scripts/build-chromium-layer.sh` bundles `@sparticuz/chromium` (+ runtime deps `tar-fs`, `follow-redirects`) along with 21 open-source, metrically-compatible TTF font files in `/opt/fonts/` (`Arimo` for Arial/Helvetica, `Tinos` for Times New Roman, `Gelasio` for Georgia, `Carlito` for Calibri, and `Inter`) plus `/opt/fonts/fonts.conf`. `exportPdf` sets `FONTCONFIG_PATH=/opt/fonts` so Chromium renders every resume font identically to the frontend canvas instead of falling back to `Open Sans`.

## Environment Variables

See `.env.example` for required environment variables.

## API Documentation

API documentation will be available at `/docs` once implemented.

## License

ISC
