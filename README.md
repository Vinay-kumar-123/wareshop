# WARERENT (WARESHOP) — Commercial Property & Business Discovery Marketplace

WARERENT is a full-stack commercial space & warehousing discovery marketplace connecting businesses with verified space owners across core verticals (**Shop**, **Office**, **Warehouse**, **Godown**, plus admin-approved categories).

---

## Architecture Overview

The repository separates an independent **React 19 + Vite + Tailwind CSS** frontend (`frontend/`) from a **Node.js + Express + MongoDB/Mongoose** API backend (`backend/`).

### Core Functional Flows

- **Public Marketplace (`frontend/` + `/api/v1/providers`, `/api/v1/categories`)**:
  - Verified & published directory listings only (zero static demo listing fallback).
  - Filterable by category, city/location, and search query.
  - Protected owner contact reveal (`GET /api/v1/providers/:slug/contact`) with rate limiting and phone-display consent checks.
- **Provider Portal & Dual Authentication (`/api/v1/provider-auth`, `/api/v1/provider-portal`, `/api/v1/leads/partner`)**:
  - **Google Identity Services Sign-In** (`POST /api/v1/provider-auth/google/nonce` + `POST /api/v1/provider-auth/google`) using server-issued single-use nonces, offline/Google RS256 ID token verification, and `emailAuthoritative` linking protection.
  - **Resend Email OTP Authentication** (`/otp/send`, `/otp/verify`, `/register`) with HMAC-SHA256 challenges, cooldown/attempt/budget enforcement, and non-consuming validation pre-checks so `409 PHONE_CONFLICT` retries preserve valid verification tokens.
  - Note on authentication & session state: Email OTP / Google Sign-In verifies **email** (never sets `phoneVerified: true`). Provider portal mobile numbers remain optional unverified account contact metadata (`ProviderAccount.phone`) enforced as unique per owning account across listing and profile routes.
  - Provider dashboard supports creating, editing (re-entering `SUBMITTED` admin review), and tracking listing lifecycle state.
- **Administrator Panel (`/api/v1/admin`, `/api/v1/categories/admin`)**:
  - Bearer-only admin authentication (`Admin` SHA-256 session tokens, atomic login failure lockout) and role-based access control (`SUPER_ADMIN`, `ADMIN`, `OPERATIONS_MANAGER`, `CONTENT_MANAGER`, `SUPPORT_AGENT`).
  - Application review (`APPROVE` / `REJECT` with reason), listing publication (`PUBLISH` / `UNPUBLISH` / `SUSPEND` / `REACTIVATE`), custom category review, category management, and immutable `ActivityLog` audit records.

---

## Project Structure

```text
wareshop/
├── frontend/                     # React 19 + Vite 6 + Tailwind CSS v3 SPA
│   ├── public/                   # Favicon, WARERENT logos, robots.txt, static assets
│   ├── src/
│   │   ├── assets/               # Local category visual assets
│   │   ├── components/           # Shared UI components, marketplace cards, headers
│   │   ├── context/              # React AuthContext (in-memory admin token)
│   │   ├── data/                 # Category fallback definitions (categories.js)
│   │   ├── hooks/                # Custom hooks (usePageMeta)
│   │   ├── layouts/              # Public & Admin layouts
│   │   ├── pages/                # Marketplace, Provider Portal, and Admin pages
│   │   ├── routes/               # AppRoutes.jsx
│   │   └── services/             # api.js, leadService.js, providerService.js
│   ├── package.json
│   ├── vite.config.js
│   ├── vercel.json               # Vercel CSP / COOP headers & SPA rewrites
│   └── .env.example
│
├── backend/                      # Express 4 + Mongoose 8 REST API (ESM)
│   ├── src/
│   │   ├── config/               # env.js (fail-closed validation), db.js
│   │   ├── controllers/          # Auth, Provider Portal, Marketplace, Admin, Categories, Health, Sitemap
│   │   ├── middleware/           # auth.js (RBAC + CSRF), security.js, validate.js, upload.js, errorHandler.js
│   │   ├── models/               # ProviderAccount, OtpChallenge, GoogleAuthNonce, Lead, Provider, Category, CustomCategoryRequest, Admin, ActivityLog
│   │   ├── routes/               # /api/v1/{providers,categories,leads,provider-auth,provider-portal,admin}
│   │   ├── scripts/              # bootstrapAdmin.js, resetAdminPassword.js, reconcileProviderAccountIndexes.js, seed*
│   │   ├── services/             # googleAuthService, resendEmailService, authService, leadService, listingLifecycleService, providerPhoneService, storageService
│   │   ├── utils/                # validation.js, imageSecurity.js, apiResponse.js, logger.js, referenceId.js
│   │   └── app.js
│   ├── server.js
│   ├── package.json
│   ├── .env.example
│   └── .env.test.example
│
└── docs/                         # Technical specifications, audits, and runbooks
```

---

## Getting Started

### Prerequisites

- **Node.js**: v18+ (tested on Node v22.14.0)
- **npm**: v9+
- **MongoDB**: Atlas cluster or local MongoDB instance (required for runtime persistence; mocked test suites run offline)

### 1. Backend Setup

```bash
cd backend
npm install
cp .env.example .env
# Edit backend/.env with MongoDB, Resend, Cloudinary, Admin, and optional Google Client ID settings
npm run bootstrap:admin   # Explicitly provision initial SUPER_ADMIN account
npm run dev               # Starts API on http://localhost:8001 (or configured PORT)
```

- Health/Readiness endpoints: `GET /health`, `GET /health/live`, `GET /health/ready`
- API base path: `http://localhost:8001/api/v1`

### 2. Frontend Setup

```bash
cd frontend
npm install
cp .env.example .env
# Configure VITE_API_BASE_URL and optional VITE_GOOGLE_CLIENT_ID
npm run dev
```

Frontend production build:

```bash
cd frontend
npm run build
```

---

## Testing & Database Operations

Run backend isolated offline suites from `backend/`:

```bash
cd backend
npm run test:phase1    # Environment, DB readiness, CSRF, mass-assignment, RBAC, atomic lockout tests
npm run test:mvp       # Full API/auth/lifecycle/phone-conflict integration tests with in-memory Mongoose stubs
npm run test:indexes   # ProviderAccount index inspection & targeted reconciliation unit tests
npm test               # Runs test:phase1 && test:mvp && test:indexes
```

Real MongoDB Google Auth integration test (requires dedicated `TEST_MONGODB_URI` in `backend/.env.test` or environment, isolated via ephemeral `ws_gtest_*` DB names):

```bash
cd backend
npm run test:google-db
```

MongoDB index inspection & safe targeted reconciliation (`ProviderAccount`):

```bash
cd backend
npm run reconcile:provider-indexes                       # Read-only dry-run (zero DB writes)
npm run reconcile:provider-indexes -- --apply            # Non-production targeted reconciliation (requires 0 duplicates)
npm run reconcile:provider-indexes -- --apply --allow-production  # Production maintenance window (after verified backup)
```

---

## Deployment & Security Operational Notes

- **Environment Configuration**: See [docs/ENVIRONMENT_VARIABLES.md](docs/ENVIRONMENT_VARIABLES.md). Never commit `.env`, `.env.test`, or secrets.
- **Database Index Management**: Production runs with `autoIndex: false` ([backend/src/config/db.js](backend/src/config/db.js)); reconcile indexes explicitly using `npm run reconcile:provider-indexes`. See [docs/DATABASE_MIGRATION_AND_BACKUP_PLAN.md](docs/DATABASE_MIGRATION_AND_BACKUP_PLAN.md).
- **Rate Limiting Topology**: `express-rate-limit` counters live in single-instance process memory, whereas OTP challenges and Google Sign-In nonces are stored in MongoDB. Horizontal scaling requires an external rate-limit store (e.g., Redis).
- **Cross-Site Cookie & Session Behavior**: Provider sessions issue both an `HttpOnly` cookie (`wareshop_provider_session`, `SameSite=None; Secure` in production) and an in-memory Bearer token (`frontend/src/services/api.js`, never stored in `localStorage`). On cross-origin frontend/backend domains where third-party cookies are blocked by a browser, reload persistence requires same-site API routing/custom domains or re-authentication.
- **Static Host Headers**: If deploying the frontend on Render Static Sites instead of Vercel, configure `Content-Security-Policy` and `Cross-Origin-Opener-Policy: same-origin-allow-popups` in Render Dashboard Headers (`frontend/vercel.json` applies only to Vercel).
