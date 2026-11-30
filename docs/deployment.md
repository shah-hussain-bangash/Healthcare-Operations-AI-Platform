# Deployment

## Identity

The app creates a local session after a successful OIDC authorization code exchange. It checks state, nonce, PKCE, issuer, and the ID token signature. Only preprovisioned issuer/subject pairs can sign in. Application sessions use an eight-hour absolute timeout and a 30-minute idle timeout. Sign-out ends the application session. The identity provider controls its own session, MFA, recovery, and conditional access.

To revoke portal access and current application sessions, use `npm run provision -- disable OIDC_SUBJECT` with the same production database and issuer settings. Use a restricted administrator terminal for provisioning. Commands accept OIDC subjects and display names as arguments. Provide patient identifier mappings through the `PATIENT_IDENTIFIER` environment variable from an approved source without logging its value.

## Network and storage

Supply a canonical HTTPS `APP_ORIGIN` equivalent to the browser's origin. For a direct install, bind Node to loopback behind your proxy. For containers, keep the service on a private network and expose only the proxy. Configure the proxy to reject unrecognized hostnames and apply rate and connection limits. Avoid logging the OIDC callback query string, cookies, request bodies, or FHIR responses. Referral messages are stored with referral data and follow the same access, encryption, backup, and retention policies. Use protected access to the health endpoint where appropriate.

If your build network uses a private certificate authority for npm, pass its CA bundle with `docker build --secret id=npm_ca,src=/path/to/ca-bundle.pem -t careops .`. The build uses this bundle during dependency installation.

Run a single replica. Use a persistent local filesystem with encryption at rest and permissions restricted to the application service identity. For Docker, initialize the mounted data directory so UID 1000 can write to it. SQLite WAL keeps live changes in companion files. Use SQLite's online backup interface or stop the app cleanly before taking a consistent snapshot. Encrypt backups, test restoring them, and monitor disk usage and WAL growth.

The database is initialized on first start. Keep a verified backup before upgrading application code. App-level audit events are append-only in SQLite and exclude referral free text. Store protected audit copies outside the app database when independent retention or tamper resistance is required. Set a retention and residency policy for the database, its backups, and exported files.

## FHIR and scope

The export is a locally generated FHIR R4 draft with a facility patient-identifier namespace and locally provisioned identifier. A clinical reviewer can download it after approving the referral. Validate the draft against the receiving organization's profiles, identifier rules, and terminology before exchange. Delivery, acknowledgment tracking, consent enforcement for cross-organizational exchange, and EHR connectivity require integration work.

The service list, workflow transitions, and approval roles are intentionally bounded to the included referral, messaging, and scheduling workflows. This release has no automated clinical scoring or diagnosis. Review operational security, privacy requirements, and clinical workflows with the deploying organization before admitting patient data. Horizontal scaling and high availability require a different deployment and storage design.
