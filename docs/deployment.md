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

### Receiver preflight and acceptance

With the approved staging environment loaded, inspect the configuration locally before making a network request.

```sh
node src/fhir-preflight.js
node src/fhir-preflight.js --metadata --expect-receiver REVIEWED_RECEIVER_KEY
```

The first command prints the configured facility, receiving organisation, ServiceRequest endpoint, identifier namespace, and receiver key. It makes no network request. Compare these values with the approved configuration before running the second command. The key binds the facility, recipient name, canonical ServiceRequest endpoint, and identifier namespace. A token rotation leaves this key stable. The metadata check uses the configured token for one HTTPS GET and refuses redirects. It does not open the CareOps database or send referral data. Keep output within the authorised staging team.

Record the environment, CareOps revision, receiver and reviewer, then use synthetic data to verify each acceptance item in order.

| Check | Evidence to record |
| --- | --- |
| Configuration and metadata | Reviewed receiver key, identifier namespace and FHIR R4 CapabilityStatement result |
| Profile and terminology | Receiver approval of the ServiceRequest profile, allowed service coding, patient identifier mapping, and accepted receipt format |
| Authorisation and consent | Receiver-approved token scope. CareOps blocks sends when approval or valid recipient-specific consent is absent |
| First delivery | Conditional ServiceRequest creation returns the expected resource identifier and CareOps records the delivery |
| Retry and reconciliation | An unconfirmed attempt followed by a retry returns the same receiver identifier. Receiver counts and CareOps audit events show a single record |
| Operations acceptance | Named owners and instructions for token rotation, delivery exceptions, withdrawal, and incident escalation |

A successful metadata check establishes that the receiver advertises conditional ServiceRequest creation. A staging delivery and retry with the approved receiver are needed to establish how it behaves. [Fixture verification](verification.md#fhir-receiver-preflight)

The demo simulates delivery locally. The deployment test exchanges synthetic requests with a local HTTPS fixture. Broader EHR synchronization, HL7 v2 interfaces, multi-recipient routing, and downstream revocation require further integration.

The service list, workflow transitions, and approval roles cover the included referral, messaging, and scheduling workflows. Review operational security, privacy requirements, and clinical workflows with the deploying organization before admitting patient data. Horizontal scaling and high availability require a different deployment and storage design.

## Rehearse recovery in isolated state

Use Node 24 and a private, existing destination directory on a filesystem that supports hard links. Run the drill using an isolated synthetic database.

```sh
node src/recovery.js backup /path/to/synthetic.sqlite /private/backup/checkpoint.sqlite
node src/recovery.js restore /private/backup/checkpoint.sqlite /private/restore/recovered.sqlite
```

The backup command opens the source read-only and uses SQLite's online backup API. SQLite may use WAL and shared-memory companion files beside the source. Both commands check integrity and foreign keys, then publish a standalone file. They refuse to replace an existing destination or use one with leftover SQLite companion files. Keep the destination private and encrypt both artifacts. The backup includes the database contents, including session state. Restore clears application sessions and pending OIDC flows from the new copy. Identity-provider sessions are managed separately.

1. Keep restored state isolated until you reconcile changes after the backup. Compare with trusted identity, privacy, and receiver records. Replay account disables and consent changes before returning access or enabling dispatch. Leave dispatch disabled if current consent cannot be established.
2. Start the recovered database under the corresponding application mode. Use the same canonical application origin, facility and receiver configuration for any approved FHIR reconciliation. Compare known referrals, appointments, messages, consents, deliveries and audit events. Confirm old application cookies and pending sign-in flows are rejected.
3. Review unconfirmed delivery with the recipient before retrying. An approved retry requires current consent and uses the same business identifier. Reconcile outcomes that were written after the restored checkpoint before considering cutover.

The local drill recovered a synthetic checkpoint that preceded a delivery confirmation and account disables. The disables were replayed before restart. The restored copy preserved its booking, message and withdrawn consent. After a fresh grant, the HTTPS fixture returned the existing receiver record on retry. Off-host encryption, retention, restore timing at operational scale and approved receiver behaviour require separate validation. [Observed results](verification.md#sqlite-recovery-follow-up)

A replicated datastore becomes a design requirement if multiple active writers, recovery across hosts, automated failover, or write load beyond the single local SQLite instance become necessary. Validate migration and restore behavior under the target load before changing topology.

## Optional local handover model

Keep `AI_HANDOVER_URL` and `AI_HANDOVER_MODEL` unset for the default behaviour. The app accepts an explicitly configured HTTP chat-completions server on the same loopback network namespace. In container deployments this means the model must be reachable over the app container's loopback. A host model is not accessible through container loopback by default. Do not expose the model endpoint to other networks.

The request carries only fixed workflow enum values and relative event numbers. Names, identifiers, free text, times, tokens and facility details stay out of model requests. Keep provider logs and any manually copied text under the appropriate local policy. Model candidates and notes about their limitations are in the [AI review packet](ai-evaluation.md).

## Patient reply target

Set `PATIENT_REPLY_TARGET_HOURS` to a whole number from 1 to 168. The default is 24 elapsed hours. The deadline starts with the first unanswered patient message. Later patient messages keep the same deadline until the care team replies. After an application restart, the new target applies to open threads.

Set `PATIENT_REPLY_DUE_SOON_HOURS` to a whole number from 1 to 168 to configure the appointment triage window. The default is two elapsed hours. After restart, the dashboard, queue, reply form, and Due soon CSV all use the same window. The setting changes which upcoming deadlines staff see in Due soon.

The dashboard shows an overdue count and queue link. The deadline is for staff follow-up and does not automatically change ownership or the manual escalation flag.
