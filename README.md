# Healthcare Operations AI Platform

CareOps is a bilingual healthcare operations dashboard and patient portal. It supports referral intake and review, a facility service directory, appointment scheduling, referral messaging, and consent-gated FHIR R4 delivery. The [capability catalog](docs/capability-coverage.md) tracks implementation against the [490 requirements](docs/healthcare-ai-capabilities-490.pdf).

## Explore the capabilities

From the staff dashboard, open **Browse all capabilities**. Search by title or ID and filter by coverage or page of the source PDF. The complete inventory appears by default. Use **Rows per page** to switch to a 24- or 48-row view. Open an entry to see its current implementation status, the source page, and a workspace link where one applies.

## Run the demo

Install Node.js 24, then run:

```sh
npm ci
npm run demo
```

Open [http://localhost:3000/signin](http://localhost:3000/signin). Choose **Staff workspace** or **Patient portal**, then choose a demo facility. The staff workspace also offers a role selector. The [patient demo link](http://localhost:3000/signin?workspace=patient) preselects the patient portal. Demo data is synthetic and stored in `data/demo.sqlite`. The demo listener binds to loopback. Leave the demo and sign in as another role to walk through the same referral.

| Role | Access |
| --- | --- |
| Patient | Submit referrals, view their status, respond to information requests, and manage appointments and waitlist entries |
| Referral coordinator | View facility referrals and request more information, manage slots, and book for waitlisted patients |
| Clinical reviewer | Review facility referrals, request information, approve referrals, download FHIR drafts, manage scheduling, and view the audit log |
| Auditor | View facility activity, queue and appointment metadata, and audit events |

A typical workflow starts with a patient submitting a referral. A coordinator or reviewer can request information before a reviewer approves it. The patient sees each status change. After approval, a reviewer can download a FHIR R4 `ServiceRequest` with `status=draft` and `intent=proposal`. Downloads and changes are recorded in the audit log.

## Publish and browse services

Coordinators and reviewers can open **Service directory** and edit their facility’s service locations, descriptions, and accessibility information in English and Arabic. Changes appear in the patient portal and are logged by facility and service.

Patients can open **Browse services** from their overview and start a referral with a service already selected. Pausing intake prevents new submissions for the service. Existing referrals and appointments retain their current status.

## Schedule an appointment

1. As a coordinator or reviewer, open **Appointments** and add a future slot for a service. The demo seeds five upcoming slots per service and facility.
2. As a patient, open an approved referral under **My referrals** and select **Book appointment**. Choose a time or join the waitlist and allow staff to book an available time for that referral.
3. In **Appointments**, reschedule or cancel a future booking. The old slot becomes available, and the appointment history and audit log record the change.

Slots are 30 minutes and each facility can publish one slot per service at each start time. The browser displays times in its configured time zone. A patient can hold one appointment per referral, and time conflicts across that patient's referrals are rejected. Scheduling data is stored in the application's database. External calendars and appointment notification delivery require integration.

## Message the care team

Open a referral and select **Referral messages**. Patients can send follow-up messages on their own referrals. Coordinators and reviewers can read and reply from the facility queue. Thread reads and sends are recorded in the audit log. Replies appear when the thread is reopened. This workflow uses the portal and requires staff to check referral threads.

## Read patient updates

The patient overview shows recent referral activity and the unread count. Open **Patient inbox** to find approval, information requests, care-team replies, delivery confirmations, and appointment changes. Updates link to the related referral, thread, or appointment workspace. Patients can mark updates as read and toggle in-portal reminders for appointments within 48 hours.

## Share an approved referral

1. As the patient, open a referral and choose **Consent and referral exchange**. Review the named recipient and grant consent.
2. As a clinical reviewer, approve the referral and open **Consent and referral exchange**. Confirm the recipient and select **Send approved referral**.
3. Open **Referral exchange** to review delivery status and recover an unconfirmed transfer.

Demo exchange stays inside the app. A live FHIR receiver requires the [deployment configuration](docs/deployment.md).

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
