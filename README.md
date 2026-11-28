# Healthcare Operations AI Platform

CareOps is an Arabic–English operations dashboard and patient portal for referral intake, staff review, and auditable HL7 FHIR draft export. It includes a searchable catalog of all 490 requirements from the [source PDF](docs/healthcare-ai-capabilities-490.pdf) and records the [coverage of this release](docs/capability-coverage.md).

## Run the demo

Install Node.js 24, then run:

```sh
npm ci
npm run demo
```

Open [http://localhost:3000](http://localhost:3000). Choose a demo facility and role. Demo data is synthetic and stored in `data/demo.sqlite`. The demo listener binds to loopback. Leave the demo and sign in as another role to walk through the same referral.

| Role | Access |
| --- | --- |
| Patient | Submit referrals, view their status, and respond to information requests |
| Referral coordinator | View facility referrals and request more information |
| Clinical reviewer | Review facility referrals, request information, approve referrals, download FHIR drafts, and view the audit log |
| Auditor | View facility activity, queue metadata, and audit events |

A typical workflow starts with a patient submitting a referral. A coordinator or reviewer can request information before a reviewer approves it. The patient sees each status change. After approval, a reviewer can download a FHIR R4 `ServiceRequest` with `status=draft` and `intent=proposal`. Downloads and changes are recorded in the audit log.

## Configure a deployment

The server uses Node.js 24, SQLite WAL, and OpenID Connect. The documented deployment topology is one application replica with a persistent local disk behind a TLS reverse proxy. The server exposes `GET /healthz` for health checks. [Deployment details](docs/deployment.md)

1. Register a confidential OpenID Connect client with your identity provider. Register the exact callback `https://YOUR-HOST/auth/callback`, enable authorization code flow with PKCE S256, and configure `client_secret_basic`. Enforce MFA and account recovery policies at the identity provider.
2. Set the environment variables in [.env.example](.env.example), injecting the client secret from your deployment's secret store.
3. Provision a facility and the approved user accounts. The examples below use fictional values. Account provisioning binds the exact OIDC issuer and subject to a single facility and role.
4. Run `npm start` with the configured environment, or build the packaged image with `docker build -t careops .`. Supply the same environment and a writable persistent volume at `/app/data` for the container.

```sh
APP_MODE=production DB_PATH=./data/operations.sqlite \
  npm run provision -- facility central "Central Clinic" https://example.org/patient-ids

APP_MODE=production DB_PATH=./data/operations.sqlite OIDC_ISSUER=https://identity.example.org/realms/healthcare \
  npm run provision -- user central reviewer STAFF_OIDC_SUBJECT "Clinical Reviewer"

APP_MODE=production DB_PATH=./data/operations.sqlite OIDC_ISSUER=https://identity.example.org/realms/healthcare \
  PATIENT_IDENTIFIER=EXAMPLE-001 npm run provision -- user central patient PATIENT_OIDC_SUBJECT "Sample Patient"
```

Start your deployment with synthetic data first. Supply organization-specific identity configuration, healthcare privacy and security review, clinical workflow sign-off, backup restore testing, and recipient-specific FHIR validation before processing live patient data.

## Development

- `npm test` exercises the referral lifecycle, authorization boundaries, export and audit behavior, and the catalog.
- `npm run catalog:generate` regenerates the catalog from the PDF using Python 3 and Poppler's `pdftotext`.
- `src/` contains the HTTP server, identity and session handling, data store, referral operations, and provisioning CLI.
- `public/` contains the responsive dashboard, portals, translations, and catalog.
