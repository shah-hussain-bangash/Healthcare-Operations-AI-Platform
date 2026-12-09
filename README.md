# CareOps · Healthcare Operations AI Platform

**A bilingual referral operations workspace for patients, coordinators, reviewers, and auditors.**

CareOps follows a referral from service discovery and intake to review, booking, and consent-gated exchange. The portfolio preview demonstrates how the application handles access boundaries, uncertain delivery, and recovery using synthetic data.

[Watch the 47-second demo (.mp4)](docs/evidence/after/careops-referral-walkthrough.mp4) · [Run the portfolio demo](#run-the-portfolio-demo) · [Architecture](#architecture) · [Verification](#verification) · [Review the source changes][portfolio-pr]

![CareOps staff dashboard showing referral and appointment shortcuts, the current referral breakdown, and work queues](docs/evidence/after/en-staff-dashboard-current.jpg)

*Captured from the current CareOps portfolio build with synthetic referrals and appointments.*

## Staff appointment backlog

Staff can review waiting and overdue appointment replies by specialty, switch between facility-wide and individual ownership views, and sort services by their earliest reply deadline. The dashboard links to the corresponding referral queue and exports the selected view as CSV.

![CareOps staff appointment backlog showing unassigned referrals, two bookings awaiting reply, the earliest deadline, and CSV and share controls](docs/evidence/after/en-staff-appointment-backlog.jpg)

<details>
<summary>Shared backlog link and sign-in</summary>

A shared link carries the specialty, ownership, reply status, and sort settings. Staff can confirm those settings before signing in and open the same view afterward.

![CareOps staff sign-in with the shared cardiology backlog set to unassigned, overdue only, and earliest reply deadline](docs/evidence/after/en-shared-backlog-signin.jpg)

</details>

## See the workflow

The captioned walkthrough follows one synthetic referral from the patient portal through staff review, appointment booking, consent, and delivery. It ends with the audit history for that referral. [Read the walkthrough and transcript][walkthrough]

| Patient portal · Arabic mobile | Audit log · Arabic mobile |
| --- | --- |
| ![Arabic patient overview showing a request for more information and an appointment summary](docs/evidence/after/ar-390-patient.jpg) | ![Arabic audit log showing the reference filter, page size, and recorded audit events](docs/evidence/after/ar-390-audit-filters.jpg) |
| The patient sees the next action on their referral. | A reviewer can find events by record reference and open a referral's audit history from its delivery details. |

<details>
<summary>FHIR delivery and AI handover screenshots</summary>

**Referral exchange**

![CareOps delivery details showing patient consent and a confirmed synthetic delivery](docs/evidence/after/en-1440-journey-delivered.jpg)

**Source-linked AI handover**

![CareOps handover draft showing recorded events, AI-suggested context, and numbered evidence links](docs/evidence/after/en-1440-journey-handover.jpg)

</details>

## Run the portfolio demo

The screenshots and engineering evidence below come from the portfolio preview in [draft PR #23][portfolio-pr]. To run that version, use Node.js 24 and clone its branch.

```sh
git clone --branch codex/careops-portfolio https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform.git CareOps-portfolio
cd CareOps-portfolio
npm ci --ignore-scripts
npm run demo
```

Open [CareOps sign-in](http://localhost:3000/signin) and keep the terminal running. Choose the same demo facility as you switch roles. The demo binds to loopback and stores synthetic records in `data/demo.sqlite`. The header provides English, Arabic, and text-size options.

| Role | What to try |
| --- | --- |
| **Patient** | Browse a service, submit a referral, answer a request for information, book an appointment or join a waitlist, and manage consent. |
| **Coordinator** | Open the referral queue, assign a record, request information, and coordinate appointment slots. |
| **Reviewer** | Approve a referral, review appointment reply deadlines, and follow consent-gated delivery into the audit log. |
| **Auditor** | Review facility activity and search audit history by reference. |

The local demo simulates delivery within CareOps. [Step-by-step walkthrough][walkthrough]

## Architecture

```mermaid
flowchart LR
    Portal["Patient and staff workspaces"] --> App["Node.js 24 application"]
    App <-->|Authentication| OIDC["OpenID Connect provider"]
    App <-->|Referrals, scheduling and audit| DB[("SQLite WAL")]
    App -->|Approved referral and current consent| FHIR["Configured FHIR R4 receiver"]
    App <-->|Event codes and ranked references| Model["Optional loopback model"]
```

| Engineering decision | How CareOps implements it |
| --- | --- |
| **Scope access at the server** | OIDC sign-in in deployment mode, role and facility checks, and patient ownership checks. Demo identities support the local walkthrough. [Identity and deployment][deployment] |
| **Operate within a single SQLite replica** | App data, appointments, consents, and audit events share a persistent local database. Online backup and restore produce a separate verified copy. Restore clears app sessions and pending OIDC flows. [Recovery drill][recovery] |
| **Reconcile uncertain FHIR delivery** | A reviewer initiates delivery after approval and recipient-specific consent. Conditional creation uses a stable business identifier so the receiver can return an existing record on retry. [Receiver acceptance checklist][receiver] |
| **Constrain the model's role** | The optional local model ranks operational event codes. The handover shows the latest recorded facts, cited suggestions, and a review checkbox before copying. The feature ships disabled. [Evaluation and review packet][ai] |

The browser workspace and translations are in `public/`. The HTTP API, persistence, and integration code are in `src/`. Scenario tests live in `test/`, with reproducible walkthrough and evidence commands in the [verification report][verification].

## Verification

| Check | Observed result |
| --- | --- |
| Application tests and CI | **27 tests passed**. GitHub Actions verified catalog regeneration, the Docker build, and startup as a non-root user. [Application revision CI][ci] |
| Browser journeys | **Four synthetic end-to-end journeys passed** across English and Arabic on desktop and mobile. The audit log was also checked at 320 px with Extra large text. [Audit and browser evidence][audit] |
| FHIR and recovery | A local HTTPS fixture returned the existing receipt after a restore and retry, leaving one receiver record. Withdrawn consent blocked the retry until a fresh grant. [Recovery evidence][recovery] |
| Runtime image | The Linux amd64 Distroless image measured **156 MB**, down from **234 MB**. In the recorded Trivy database snapshot the new image had zero critical and zero high findings, with 30 medium and 14 low. [Scan comparison][container] |

## Scope and review status

CareOps is a portfolio application exercised with synthetic records. The capability catalog indexes **490 requirements** and records each item's implementation status. Approved receiver testing, independent Arabic and usability reviews, and operational acceptance remain open. The readiness register records the remaining work and its dependencies. [Capability coverage][coverage] · [Readiness register][readiness]

In the staff workspace, choose **Capability catalog → Remaining to implement** to see requirements with partial coverage or planned work. Choose an area to narrow the list, or download all the matching rows as a CSV for planning.

Open **Remaining requirements by area** to compare the 12 areas and jump to the matching requirements.

To reproduce the application tests, run `npm test` with Node.js 24 and OpenSSL. To regenerate the catalog, run `npm run catalog:generate` with Python 3 and Poppler.

[portfolio-pr]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/pull/23
[walkthrough]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/walkthrough.md
[deployment]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/6fa08bb28ae63c38ed4579b56117fe7a5e1fd01f/docs/deployment.md
[receiver]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/6fa08bb28ae63c38ed4579b56117fe7a5e1fd01f/docs/deployment.md#receiver-preflight-and-acceptance
[ai]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/6fa08bb28ae63c38ed4579b56117fe7a5e1fd01f/docs/ai-evaluation.md
[verification]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/6fa08bb28ae63c38ed4579b56117fe7a5e1fd01f/docs/verification.md
[recovery]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/6fa08bb28ae63c38ed4579b56117fe7a5e1fd01f/docs/verification.md#sqlite-recovery-follow-up
[container]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/6fa08bb28ae63c38ed4579b56117fe7a5e1fd01f/docs/verification.md#container-hardening-follow-up
[audit]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/6fa08bb28ae63c38ed4579b56117fe7a5e1fd01f/docs/verification.md#audit-history-filtering
[ci]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/actions/runs/48299952079
[coverage]: docs/capability-coverage.md
[readiness]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/6fa08bb28ae63c38ed4579b56117fe7a5e1fd01f/docs/readiness.md
