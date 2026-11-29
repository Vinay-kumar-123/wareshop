# WARERENT (WARESHOP) Environment Variables Specification

- **Status**: Current Remediation Baseline
- **Security Level**: Configuration Reference (Never commit `.env`, `.env.test`, or real credentials)

---

## 1. Backend Environment Variables (`backend/.env`)

Defined and validated in `backend/src/config/env.js`.

| Variable Name | Required | Default / Example | Purpose & Description |
| :--- | :---: | :--- | :--- |
| `NODE_ENV` | Yes | `development` / `production` | Runtime environment (`development`, `test`, `production`). Enables fail-closed production checks and `autoIndex: !env.isProduction`. |
| `PORT` | No | `5000` (`.env.example`: `8001`) | Port on which the Express HTTP server listens. |
| `TRUST_PROXY` | No | `1` | Express reverse-proxy hop setting (number or boolean string). |
| `MONGODB_URI` | Yes | `mongodb://localhost:27017/wareshop_dev` | MongoDB connection string (`mongodb://` or `mongodb+srv://`). `localhost` / `127.0.0.1` URIs are rejected in production. |
| `MONGODB_DB_NAME` | Yes | `wareshop_dev` | Target database name (or explicit path DB in `MONGODB_URI`). Database name `test` is rejected in production. |
| `CORS_ORIGIN` | Yes (prod) | `http://localhost:5173,http://localhost:3000` | Comma-separated allowed frontend origins. Wildcard `*` is rejected in production. |
| `ADMIN_EMAIL` | Conditional | `<admin-email-placeholder>` | Email address used by explicit `npm run bootstrap:admin` provisioning (no default password is shipped). |
| `ADMIN_PASSWORD` | Conditional | *Strong secret (12+ chars)* | Admin password used by `bootstrap:admin` / `admin:reset-password` (wrap in quotes if containing `#`). |
| `ADMIN_AUTO_ROTATE_PASSWORD` | No | `false` | If `true`, rotates bootstrapped dev admin password on startup. Keep `false` in production. |
| `OTP_HMAC_SECRET` | Yes (prod) | *Random 32+ byte hex* | HMAC-SHA256 key for Email OTP digests (dev/test generates an ephemeral secret if unset). |
| `RESEND_API_KEY` | Yes (OTP/prod) | `<your-resend-api-key>` | Resend API key used exclusively on the backend for transactional Email OTP delivery. |
| `RESEND_FROM_EMAIL` | Yes (OTP/prod) | `WARERENT <no-reply@yourdomain.com>` | Verified sender address passed to Resend. |
| `RESEND_REPLY_TO` | No | *(empty)* | Optional Reply-To email address included in OTP emails. |
| `GOOGLE_CLIENT_ID` | Conditional | `...apps.googleusercontent.com` | Google OAuth 2.0 Web Client ID for backend ID token verification (`POST /api/v1/provider-auth/google`). |
| `OTP_TTL_MINUTES` | No | `5` | Email OTP expiration window in minutes (or `OTP_EXPIRY_MS`). |
| `OTP_COOLDOWN_SECONDS` | No | `60` | Minimum resend wait window per email in seconds (or `OTP_COOLDOWN_MS`). |
| `OTP_MAX_ATTEMPTS` | No | `5` | Maximum OTP verification attempts per challenge before lockout. |
| `OTP_MAX_PER_EMAIL_DAY` | No | `5` | Daily OTP send budget per email address (alias: `OTP_DAILY_MAX_PER_EMAIL`). |
| `OTP_MAX_PER_IP_HOUR` | No | `20` | Hourly OTP send budget per client IP. |
| `OTP_MAX_GLOBAL_HOUR` | No | `200` | Global hourly OTP send budget across the instance (alias: `OTP_GLOBAL_HOURLY_MAX`). |
| `STORAGE_PROVIDER` | No | `local` (`cloudinary` required in prod) | Media storage backend: `local` (non-prod only) or `cloudinary`. |
| `UPLOAD_DIR` | No | `./uploads` | Local upload directory when `STORAGE_PROVIDER=local`. |
| `MAX_FILE_SIZE_MB` | No | `5` | Maximum image upload size in megabytes. |
| `CLOUDINARY_CLOUD_NAME` | Conditional | `<your-cloudinary-cloud-name>` | Required when `STORAGE_PROVIDER=cloudinary`. |
| `CLOUDINARY_API_KEY` | Conditional | `<your-cloudinary-api-key>` | Required when `STORAGE_PROVIDER=cloudinary`. |
| `CLOUDINARY_API_SECRET` | Conditional | `<your-cloudinary-api-secret>` | Required when `STORAGE_PROVIDER=cloudinary`. |
| `CLOUDINARY_FOLDER` | No | `wareshop/providers` | Cloudinary upload folder for provider listing images. |
| `CLOUDINARY_CATEGORY_FOLDER` | No | `wareshop/categories` | Cloudinary upload folder for admin-managed category images. |
| `CONTACT_REVEAL_WINDOW_MS` | No | `900000` | Rate-limit window for protected owner phone reveal (`GET /api/v1/providers/:slug/contact`). |
| `CONTACT_REVEAL_MAX_REQUESTS` | No | `30` | Maximum contact-reveal requests per window per IP. |

---

## 2. Isolated MongoDB Test Variables (`backend/.env.test`)

Used by `npm run test:google-db` (`backend/test-google-auth-mongodb.js`). Copy `backend/.env.test.example` to `backend/.env.test` (never commit `.env.test` and never point it at development/staging/production databases).

| Variable Name | Required | Default / Example | Purpose & Description |
| :--- | :---: | :--- | :--- |
| `TEST_MONGODB_URI` | Yes | `mongodb://127.0.0.1:27017` | Isolated MongoDB instance used solely for ephemeral `ws_gtest_*` test databases. Must not match `backend/.env`. |
| `TEST_MONGODB_DB_PREFIX` | No | `ws_gtest_` | Prefix enforced for ephemeral test database creation and cleanup. |
| `WARESHOP_TEST_MONGO_APPROVED` | Conditional | `false` | Required (`true`) only if running isolated DB tests against an explicitly approved non-localhost test cluster. |
| `GOOGLE_CLIENT_ID` | No | Test Web Client ID | Synthetic Google Web Client ID for local RSA-signed JWT MongoDB tests. |

---

## 3. Frontend Environment Variables (`frontend/.env`)

Defined in `frontend/.env.example`.

| Variable Name | Required | Default / Example | Purpose & Description |
| :--- | :---: | :--- | :--- |
| `VITE_API_BASE_URL` | Yes | `http://localhost:8001/api/v1` | Base REST API URL of the Express backend ending in `/api/v1`. |
| `VITE_GOOGLE_CLIENT_ID` | Conditional | `...apps.googleusercontent.com` | Public Google OAuth 2.0 Web Client ID matching backend `GOOGLE_CLIENT_ID`. Leave blank or configure matching backend Client ID. |

> [!CAUTION]
> **Vite Build Security**:
> Only variables prefixed with `VITE_` are compiled into static browser bundles. Never prefix database URIs, Resend keys, OTP secrets, admin passwords, or Cloudinary API secrets with `VITE_`.
