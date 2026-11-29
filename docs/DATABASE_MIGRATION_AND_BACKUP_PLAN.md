# WARESHOP / WARERENT — Database Migration and Backup Plan

This document details the MongoDB schema architecture, partial unique index reconciliation workflow, non-destructive data normalization rules, and backup/recovery procedures.

---

## 1. Active Collections & Schema Summary

| Collection | Mongoose Model | Purpose | Key Indexes |
| :--- | :--- | :--- | :--- |
| `categories` | `Category` (`src/models/Category.js`) | Commercial verticals (`Shop`, `Office`, `Warehouse`, `Godown`, plus admin-approved categories). | `{ slug: 1 }` (unique), `{ name: 1 }` (unique), `{ status: 1, displayOrder: 1 }` |
| `customcategoryrequests` | `CustomCategoryRequest` (`src/models/CustomCategoryRequest.js`) | Provider requests when selecting `"Other"` during listing submission. | `{ status: 1, createdAt: -1 }`, `{ applicationId: 1 }`, `{ providerAccountId: 1 }` |
| `provideraccounts` | `ProviderAccount` (`src/models/ProviderAccount.js`) | Email OTP and/or Google-authenticated provider accounts (`ACTIVE`, `SUSPENDED`). | `{ phone: 1 }` partial unique (`phone: { $type: 'string', $gt: '' }`), `{ email: 1 }` partial unique (`emailVerified: true`), `{ googleId: 1 }` partial unique (`googleId: { $type: 'string', $gt: '' }`), `{ status: 1 }`, `{ sessionTokenHash: 1 }` |
| `otpchallenges` | `OtpChallenge` (`src/models/OtpChallenge.js`) | Server-side HMAC-SHA256 Email OTP challenges (`channel: 'EMAIL'`), attempt counters, and one-time authorization hashes. | `{ channel: 1, email: 1, createdAt: -1 }`, `{ channel: 1, email: 1, deliveryStatus: 1, sentAt: -1 }`, `{ recordExpiresAt: 1 }` (TTL `expireAfterSeconds: 0`), `{ phone: 1, createdAt: -1 }` |
| `googleauthnonces` | `GoogleAuthNonce` (`src/models/GoogleAuthNonce.js`) | Server-issued single-use Google OAuth nonces and attempt hashes. | `{ nonceHash: 1 }` (unique), `{ expiresAt: 1 }` (TTL `expireAfterSeconds: 3600`) |
| `leads` | `Lead` (`src/models/Lead.js`) | Provider listing applications (`type: 'partner'`, states: `SUBMITTED`, `APPROVED`, `PUBLISHED`, `UNPUBLISHED`, `REJECTED`, `SUSPENDED`). | `{ referenceId: 1 }` (unique), `{ providerAccountId: 1, createdAt: -1 }`, `{ type: 1, status: 1, createdAt: -1 }` |
| `providers` | `Provider` (`src/models/Provider.js`) | Marketplace business/property listings (`SUBMITTED`, `APPROVED`, `PUBLISHED`, `UNPUBLISHED`, `REJECTED`, `SUSPENDED`). | `{ slug: 1 }` (unique), `{ sourceApplicationId: 1 }` (unique, sparse), `{ providerAccountId: 1 }`, `{ verificationStatus: 1, publicationStatus: 1, categorySlug: 1, city: 1 }` |
| `admins` & `activitylogs` | `Admin` & `ActivityLog` | Administrator accounts (`SUPER_ADMIN`, `ADMIN`, `OPERATIONS_MANAGER`, `CONTENT_MANAGER`, `SUPPORT_AGENT`) and immutable audit trail. | `admins`: `{ email: 1 }` (unique), `{ sessionTokenHash: 1 }`, `{ role: 1 }`; `activitylogs`: `{ createdAt: -1 }`, `{ adminEmail: 1, createdAt: -1 }` |

---

## 2. Non-Destructive Compatibility & Normalization Rules

1. **Canonical Lifecycle State Mapping (`listingLifecycleService.js`)**:
   - Existing `Lead` applications with legacy `status: 'new'` normalize to `SUBMITTED`; `'qualified'`/`'converted'` normalize to `APPROVED`.
   - `Provider` listings without an explicit `status` derive state from `verificationStatus` + `publicationStatus`.
2. **Gallery Field Compatibility (`providerController.js` & `ProviderProfilePage.jsx`)**:
   - `Provider.gallery` is defined as `[String]` in Mongoose (`Provider.js`), while both `{ url }` objects and plain URL strings are normalized non-destructively at read/serialization time.
3. **Partial Unique Account Indexes (`ProviderAccount.js`)**:
   - Accounts created via Email OTP or Google Sign-In do not require a phone number at sign-in (`phone: undefined`) and must **never** collide on legacy non-partial `phone_1` unique indexes (`E11000 dup key: { phone: null }`).
   - Verified email uniqueness applies only when `emailVerified: true`; non-authoritative Google accounts start with `emailVerified: false`.

---

## 3. Backup, Index Inspection, and Safe Reconciliation Runbook

### A. Pre-Migration Backup (Mandatory Before Any Production Index Change)

1. **MongoDB Atlas Snapshot**: Trigger **Atlas -> Backup -> Take Snapshot Now** and confirm `Completed`.
2. **Logical Archive Backup (`mongodump`)**:
   ```bash
   mongodump --uri="$MONGODB_URI" --db="$MONGODB_DB_NAME" --archive="wareshop_backup_$(date +%Y%m%d_%H%M%S).gz" --gzip
   ```

### B. Read-Only Dry-Run Inspection (Safe Zero-Write Audit)

> **Deployment Prerequisite (`autoIndex: !env.isProduction`):** Because `backend/src/config/db.js` sets `autoIndex: false` in production (`NODE_ENV=production`), Mongoose will **not** automatically build or update indexes during production startup. Verifying and reconciling indexes via `npm run reconcile:provider-indexes` is therefore a mandatory deployment prerequisite for production releases and schema index changes.

`reconcileProviderAccountIndexes.js` explicitly disables `autoIndex` and `autoCreate` and avoids reading/mutating missing collections:

```bash
cd backend
npm run reconcile:provider-indexes
```

Inspect the JSON report for:
- Conflicting legacy indexes (`phone_1` without partial filter, or custom-named indexes on `phone`, `email`, or `googleId`),
- Duplicate counts (`duplicatePhoneGroups`, `duplicateVerifiedEmailGroups`, `duplicateGoogleIdGroups`),
- Preserved custom indexes (`unexpectedIndexes` — logged for operator review and **never dropped automatically**).

### C. Targeted Index Reconciliation (`--apply`)

If duplicates are `0` and a maintenance window + verified backup are in place:

- **Non-production**:
  ```bash
  cd backend
  npm run reconcile:provider-indexes -- --apply
  ```
- **Production** (requires explicit `--allow-production` flag):
  ```bash
  cd backend
  npm run reconcile:provider-indexes -- --apply --allow-production
  ```

`reconcileProviderAccountIndexes.js` uses targeted `collection.dropIndex(...)` strictly for conflicting indexes flagged on `phone`, `email`, or `googleId`, followed by targeted `collection.createIndex(...)` for missing schema indexes (never `Model.syncIndexes()`, preserving unrelated custom indexes).

### D. Emergency Restore / Rollback

```bash
mongorestore --uri="$MONGODB_URI" --nsFrom="${MONGODB_DB_NAME}.*" --nsTo="${MONGODB_DB_NAME}_recovery.*" --archive="wareshop_backup_YYYYMMDD_HHMMSS.gz" --gzip
```

If an index drop in production caused query regressions, re-create the prior index snapshot offline from your pre-migration `col.getIndexes()` output after auditing data uniqueness.
