# Deployment

## Identity

The app creates a local session after a successful OIDC authorization code exchange. It checks state, nonce, PKCE, issuer, and the ID token signature. Only preprovisioned issuer/subject pairs can sign in. Application sessions use an eight-hour absolute timeout and a 30-minute idle timeout. Sign-out ends the application session. The identity provider controls its own session, MFA, recovery, and conditional access.

To revoke portal access and current application sessions, use `npm run provision -- disable OIDC_SUBJECT` with the same production database and issuer settings. Use a restricted administrator terminal for provisioning. Commands accept OIDC subjects and display names as arguments. Provide patient identifier mappings through the `PATIENT_IDENTIFIER` environment variable from an approved source without logging its value.

## Network and storage

Supply a canonical HTTPS `APP_ORIGIN` equivalent to the browser's origin. For a direct install, bind Node to loopback behind your proxy. For containers, keep the service on a private network and expose only the proxy. Configure the proxy to reject unrecognized hostnames and apply rate and connection limits. Avoid logging the OIDC callback query string, cookies, request bodies, or FHIR responses. Referral messages are stored with referral data and follow the same access, encryption, backup, and retention policies. Use protected access to the health endpoint where appropriate.

If your build network uses a private certificate authority for npm, pass its CA bundle with `docker build --secret id=npm_ca,src=/path/to/ca-bundle.pem -t careops .`. The build uses this bundle during dependency installation.

The image builds dependencies with Node 24 and ships on the Debian 13 Distroless Node runtime. Both base images are pinned by digest. The runtime starts Node directly and uses UID and GID 1000. Run host maintenance with Node 24, or pass the script directly to the container entrypoint. For example, use `docker run --rm <deployment-config-and-volume-options> careops src/provision.js disable OIDC_SUBJECT` in an approved admin session. The final image ships without npm or a shell. Refresh the pinned bases and rescan the built runtime before release. [Container verification](verification.md#container-hardening-follow-up)

Run a single replica. Use a persistent local filesystem with encryption at rest and permissions restricted to the application service identity. For Docker, initialize the mounted data directory so UID 1000 can write to it. SQLite WAL keeps live changes in companion files. Use SQLite's online backup interface or stop the app cleanly before taking a consistent snapshot. Encrypt backups, test restoring them, and monitor disk usage and WAL growth.

The database is initialized on first start. Keep a verified backup before upgrading application code. App-level audit events are append-only in SQLite and exclude referral free text. Store protected audit copies outside the app database when independent retention or tamper resistance is required. Set a retention and residency policy for the database, its backups, and exported files.

## FHIR referral exchange

Reviewers can download a FHIR R4 draft with a facility patient-identifier namespace after approving a referral. To enable electronic delivery, set the four optional `FHIR_EXCHANGE_*` values in [.env.example](../.env.example) for one facility and its intended receiving organization. Use an approved HTTPS FHIR base URL and supply the bearer token through your secret store. Scope the token to metadata and conditional ServiceRequest creation. Rotate it according to your organization's policy.

Patients grant permission for the named recipient on each referral. Reviewers explicitly initiate sends and retries. CareOps checks active consent and that the receiver advertises FHIR R4 4.0.1 and conditional ServiceRequest creation. It sends an active proposal with the patient identifier, requested service, referral reason, and a stable business identifier. The receiver must use that identifier for conditional creation and return a valid ServiceRequest location for both a new and an existing resource. Verify these behaviors against your receiver and validate its profiles, identifier mapping, terminology, and authorization policies before enabling live data.

The sender does not follow redirects. If a send times out or the receiver omits a valid location, the UI shows an unconfirmed attempt. The receiver may already have stored the request. Use the same CareOps origin and receiving endpoint while investigating an unconfirmed send so the identifier namespace stays stable. The retry uses the same business identifier and is gated by current consent. Withdrawal prevents new sends and retries through CareOps. In-flight requests may complete, and the recipient handles records it already holds.

The demo simulates delivery locally. The deployment test exchanges synthetic requests with a local HTTPS fixture. Broader EHR synchronization, HL7 v2 interfaces, multi-recipient routing, and downstream revocation require further integration.

The service list, workflow transitions, and approval roles cover the included referral, messaging, and scheduling workflows. Review operational security, privacy requirements, and clinical workflows with the deploying organization before admitting patient data. Horizontal scaling and high availability require a different deployment and storage design.

## Rehearse recovery in isolated state

Use Node's SQLite online backup API to copy the running database to a new path. Keep the primary process and state untouched during a rehearsal.

```sh
node --input-type=module -e '
  import { backup, DatabaseSync } from "node:sqlite";
  const [source, target] = process.argv.slice(1);
  const database = new DatabaseSync(source, { readOnly: true });
  try { await backup(database, target); } finally { database.close(); }
' /path/to/synthetic.sqlite /path/to/new-snapshot.sqlite
```

Open the snapshot independently, run SQLite integrity and foreign-key checks, and verify known referrals, appointments, messages, consent, delivery state and audit history. The HTTPS fixture suite compares these tables against an independent read-only copy of an active synthetic SQLite database. It measures neither disaster recovery time nor off-host retention. Protect snapshots as full copies of the data, including session state. For an operational restore, plan session revocation, receiver reconciliation, storage and key access, and a controlled cutover.

A replicated datastore becomes a design requirement if multiple active writers, recovery across hosts, automated failover, or write load beyond the single local SQLite instance become necessary. Validate migration and restore behavior under the target load before changing topology.

## Optional local handover model

Keep `AI_HANDOVER_URL` and `AI_HANDOVER_MODEL` unset for the default behaviour. The app accepts an explicitly configured HTTP chat-completions server on the same loopback network namespace. In container deployments this means the model must be reachable over the app container's loopback. A host model is not accessible through container loopback by default. Do not expose the model endpoint to other networks.

The request carries only fixed workflow enum values and relative event numbers. Names, identifiers, free text, times, tokens and facility details stay out of model requests. Keep provider logs and any manually copied text under the appropriate local policy. Model candidates and notes about their limitations are in the [AI review packet](ai-evaluation.md).
