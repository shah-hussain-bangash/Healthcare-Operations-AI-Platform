# CareOps · Healthcare Operations AI Platform

**A bilingual referral operations workspace for patients, coordinators, reviewers, and auditors.**

CareOps follows a referral from service discovery and intake through staff review, appointment booking, and consent-gated exchange. Patients and staff use English or Arabic workspaces with adjustable text size. The demo uses synthetic records and simulates delivery.

[Watch the 47-second demo (.mp4)](docs/evidence/after/careops-referral-walkthrough.mp4) · [Run the portfolio demo](#run-the-portfolio-demo) · [Architecture](#architecture) · [Verification](#verification) · [Review the source changes][portfolio-pr]

![CareOps staff dashboard on the main branch with a navy sidebar, deep-blue clinical hero, and peach-gold referral button](docs/evidence/after/en-main-staff-overview.jpg)

*Staff dashboard from the default `main` branch, captured with synthetic records on 11 December 2026.*

CareOps uses dark navy `#14213D` for headers and navigation, deep blue `#0B1D51` for hero surfaces, peach gold `#F4A261` for primary actions and accents, and white `#FFFFFF` for text on dark surfaces.

| Workspace sign-in | Patient portal |
| --- | --- |
| ![CareOps sign-in with a navy header, gold action and a clinical team photo](docs/evidence/after/en-main-staff-signin.jpg) | ![CareOps patient portal with a deep blue next-step card, gold action and consultation photo](docs/evidence/after/en-main-patient-overview.jpg) |

The updated theme is available on `main` and in the portfolio preview. The sections below show the preview’s scheduling and referral workflows. [Preview dashboard screenshot](docs/evidence/after/en-staff-dashboard-current.jpg) · [Draft PR #23][portfolio-pr]

## Try one complete referral

Start the demo, then choose **Guided referral demo** on the sign-in page. The guide follows one synthetic referral across patient, coordinator, and reviewer sign-ins. It opens the existing forms for intake, clarification, approval, booking, consent, and delivery, and finishes at the audit log for that reference. [Open the local guide](http://localhost:3000/signin?workspace=patient#demo-guide)

| Guided referral · English desktop | Guided referral · Arabic mobile |
| --- | --- |
| ![English guided referral with its reference, reviewer action and journey checklist](docs/evidence/after/en-guided-referral.jpg) | ![Arabic guided referral showing the action to open the filtered audit log](docs/evidence/after/ar-guided-referral.jpg) |

At the delivery step, choose **Practice recovery with an unconfirmed first delivery** to see the referral enter the staff exception queue. Open the exact referral from the guide, retry in the exchange queue, and check both audit events. The staff dashboard counts unconfirmed deliveries by consent status and links to each group. Staff can refresh those counts, see when they were last checked, and open the oldest unconfirmed updates first. Staff can narrow the queue by full or short referral reference. [Delivery-recovery exercise][delivery-exercise]

For an independent usability session, start a **Timed usability review** before intake. The observer can mark steps that required help, complete the review at the audit log, and download the timing and outcome as a CSV. [Usability review instructions][timed-review]

## Staff appointment backlog

The staff dashboard highlights unconfirmed and rejected deliveries and links to their filtered queues. Staff can also review waiting and overdue appointment replies by specialty, switch between facility-wide and individual ownership views, and sort services by their earliest reply deadline. The dashboard links to the corresponding referral queue and exports the selected view as CSV.

![CareOps staff appointment backlog showing unassigned referrals, two bookings awaiting reply, the earliest deadline, and CSV and share controls](docs/evidence/after/en-staff-appointment-backlog.jpg)

<details>
<summary>Shared backlog link and sign-in</summary>

A shared link carries the specialty, ownership, reply status, and sort settings. Staff can confirm those settings before signing in and open the same view afterward.

![CareOps staff sign-in with the shared cardiology backlog set to unassigned, overdue only, and earliest reply deadline](docs/evidence/after/en-shared-backlog-signin.jpg)

</details>

## Service and provider directory

Coordinators and reviewers can add bilingual provider names and professional titles to a facility service, then publish or hide each profile. Patients can search their facility directory by provider name in either language and start a referral to the associated service. The audit log records changes by profile reference. [Patient directory screenshot](docs/evidence/after/en-patient-provider-directory.jpg)

Reviewers can set a default owner for new referrals under **Service directory → Referral routing**. The rule uses active staff in the same facility. New referrals appear in the owner’s queue, and staff can change the assignment after intake. The directory lists each service’s default owner and the count of missed referrals. Reviewers can open a service’s filtered queue from its count or open the oldest missed referral directly. Staff can also open missed referrals that have waited at least 24 elapsed hours from the dashboard or a service’s routing rule. The routing CSV includes the 24-hour count. [24-hour queue](docs/evidence/after/en-staff-routing-waiting-24h.jpg) **Download routing CSV** exports the displayed counts, rule status, and UTC timestamps for the same snapshot. [Routing backlog snapshot](docs/evidence/after/en-staff-routing-backlog-snapshot.jpg) When an owner becomes unavailable, the reviewer dashboard links to the rules that need attention. [Routing editor](docs/evidence/after/en-staff-referral-routing.jpg) · [Routing rules overview](docs/evidence/after/en-staff-routing-rules.jpg) · [Missed referrals by service](docs/evidence/after/en-staff-routing-missed-by-service.jpg)

**Work queues → Referrals missed by routing** lists open referrals that arrived while a configured owner was unavailable. Staff can assign an owner from the referral panel or select **Claim** in the missed-referral queue to take ownership themselves. [Claim from the queue](docs/evidence/after/en-staff-routing-claim.jpg) The queue keeps affected referrals visible after the rule is repaired, until each referral is assigned or approved. When a service has an active default owner, **Assign to default owner** names that person and assigns the selected referral from the panel. [Recovery queue](docs/evidence/after/en-staff-routing-recovery.jpg) · [Default owner action](docs/evidence/after/en-staff-routing-default-recovery.jpg)

The reviewer dashboard’s **Referral routing** report shows intake attempts with a configured default owner over the last 7, 30, or 90 elapsed days. Compare miss counts and rates with the preceding period of the same length. Each rate divides missed assignments by all attempts with a configured owner. The report shows the counts behind the rates and distinguishes periods with zero misses from periods with no attempts. [Miss-rate comparison](docs/evidence/after/en-staff-routing-miss-rates.jpg)

Filter by original service to compare and export one specialty. The CSV includes per-service rates, assignment counts, and exact UTC windows. Select an open-miss count to review referrals still needing action for that original specialty and report window. [Recovery queue from the routing report](docs/evidence/after/en-staff-routing-open-misses.jpg)

## Current scheduling workflows

Patients can follow review, scheduling, and sharing from **My referrals → Referral details**. They can open the appointment or waitlist entry for that referral and check consent and delivery separately. When the care team asks for information, **Overview → Respond to request** opens the exact referral and places focus in the reply field beside the care team’s question. [Patient reply screenshot](docs/evidence/after/en-patient-referral-reply.jpg)

After sending, patients see a confirmation with the referral reference and can reopen that referral. While the referral is back in review, its progress shows when the reply was sent. [Reply confirmation screenshot](docs/evidence/after/en-patient-referral-reply-confirmed.jpg)

Staff can open **Work queues → Patient replies to review** to see which referrals came back with answers. The dashboard links directly to the longest-waiting reply, and the queue shows how long each reply has been waiting. Open a referral to see the latest question and reply together before deciding how to proceed. [Dashboard screenshot](docs/evidence/after/en-oldest-clarification.jpg) [Staff review screenshot](docs/evidence/after/en-staff-clarification-review.jpg)

After approving a referral or asking for more information, staff see which referral they handled. **Review next reply** opens the first remaining reply in the current filter and sort order. [Queue confirmation screenshot](docs/evidence/after/en-staff-clarification-outcome.jpg)

If a referral changes during review, the panel pauses submissions. **Reload referral details** refreshes the selected referral and queue with the same filters. Staff review the current record before trying the action again. [Concurrent review screenshot](docs/evidence/after/en-staff-referral-conflict.jpg)

**Refresh replies** checks the queue again and updates the **Last checked** time. The current filters and any filter edits stay in place. If refresh fails, the previous results remain available. [Queue refresh screenshot](docs/evidence/after/en-staff-clarification-refresh.jpg)

**Patient replies by specialty** shows the number of replies awaiting review, how many have waited at least 24 hours, and the longest wait for each specialty. Staff can open the full specialty queue or select its **Waiting 24+ hours** count to open just those replies. **Download CSV** exports specialty counts, oldest reply times, whole wait hours, the UTC snapshot time, and the count waiting at least 24 hours for shift handover. The file contains aggregate data only. **Refresh counts** updates the specialty breakdown, CSV, dashboard total, and oldest-reply shortcut from the same snapshot. If refresh fails, the previous snapshot stays available. **Assigned to me**, **Unassigned referrals**, and **Escalated replies** open filtered queues with the oldest replies first. The escalation shortcut counts replies that staff have flagged and that still await review. [Specialty snapshot screenshot](docs/evidence/after/en-staff-clarification-escalated.jpg)

**Patient replies waiting 24+ hours** opens referrals still awaiting review at least 24 elapsed hours after the latest patient reply, with the longest wait first. [24-hour dashboard shortcut](docs/evidence/after/en-staff-clarification-24h.jpg)

Staff can use **Claim** on an unassigned reply in either queue. The refreshed row shows who owns it, and the referral stays available for review. [Claim action screenshot](docs/evidence/after/en-staff-clarification-claim.jpg)

**Copy queue link** shares the current reply filters and sort order for handover. The link omits the referral search, selected referral, and page number. Authorized staff open the filtered queue after signing in. [Shared queue screenshot](docs/evidence/after/en-staff-clarification-share.jpg)

**Work queues → Waiting for patient** opens unanswered information requests, oldest first. Each row shows when staff sent the request and how long it has been waiting. Opening the referral shows the outstanding question at the top. **Refresh requests** updates the queue and its **Last checked** time while keeping your filters and edits. **Copy queue link** shares the applied filters for staff sign-in without including the referral search or selection. [Waiting for patient screenshot](docs/evidence/after/en-staff-information-request-refresh.jpg)

**Follow up** opens the referral conversation alongside the outstanding question. Staff write and send the message from there. The original request remains open for the patient’s reply. The queue shows **Last follow-up** for messages sent through **Follow up** on the current request. Earlier messages remain in the conversation. [Follow-up screenshot](docs/evidence/after/en-staff-information-request-follow-up.jpg) · [Queue screenshot](docs/evidence/after/en-staff-last-follow-up.jpg)

**Work queues → Requests needing follow-up** lists requests that have waited at least 24 hours without a recorded follow-up for the current request. Staff choose whether to send a message. A successful send clears the row from this queue. [Follow-up queue screenshot](docs/evidence/after/en-staff-requests-needing-follow-up.jpg)

![Patient referral progress showing approval, the booked appointment, and current sharing status](docs/evidence/after/en-patient-referral-progress.jpg)

| Workspace | What the portfolio preview supports |
| --- | --- |
| **Patient** | Open the next appointment from the dashboard, download a calendar event, or follow rescheduling history. Choose when reminders appear and open the associated booking from the inbox. |
| **Patient and staff waitlists** | Search by referral reference, filter by specialty and availability, and sort by longest wait or earliest matching time. Refresh to see the last-checked time. If refresh fails, the current results and any filter edits stay on screen. |
| **Staff waitlist operations** | Review the oldest unmatched entries and those waiting seven days or more by specialty, download a snapshot as CSV, and book released slots from the filtered waitlist. |

![CareOps staff waitlist with specialty selection, availability filters, elapsed wait times, matching appointments, and the Refresh waitlist button](docs/evidence/after/en-staff-waitlist-current.jpg)

## See the workflow

The captioned walkthrough follows one synthetic referral from the patient portal through staff review, appointment booking, consent, and delivery. It ends with the audit history for that referral. [Read the walkthrough and transcript][walkthrough]

| Patient portal · Arabic mobile | Audit log · Arabic mobile |
| --- | --- |
| ![Arabic patient overview showing a request for more information and the next appointment area](docs/evidence/after/ar-390-patient.jpg) | ![Arabic audit log showing the reference filter, page size, and recorded audit events](docs/evidence/after/ar-390-audit-filters.jpg) |
| The patient sees the next action on their referral. | A reviewer can find events by record reference and open a referral's audit history from its delivery details. |

<details>
<summary>FHIR delivery and AI handover screenshots</summary>

**Referral exchange**

![CareOps delivery details showing patient consent and a confirmed synthetic delivery](docs/evidence/after/en-1440-journey-delivered.jpg)

**Source-linked AI handover**

![CareOps handover draft showing recorded events, AI-suggested context, and numbered evidence links](docs/evidence/after/en-1440-journey-handover.jpg)

</details>

## Run the portfolio demo

Install Git and Node.js 24. To run the default branch for the first time, use:

```sh
git clone https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform.git CareOps-demo
cd CareOps-demo
npm ci --ignore-scripts
npm run demo
```

<details>
<summary>Update an existing Windows checkout</summary>

In the PowerShell window running CareOps, press **Ctrl+C**, then run the commands below from your project folder.

```powershell
Set-Location "$HOME\CareOps-demo"
git switch main
git pull --ff-only origin main
npm run demo
```

CareOps loads the stylesheet when the server starts. Wait for `Healthcare operations server listening`, then reload the browser. The gold CareOps mark and gold primary action identify the updated theme.

</details>

<details>
<summary>Run the guided demo and newer workflows</summary>

Clone the portfolio preview into its own folder. It contains the same palette and the guided referral demo. [Draft PR #23][portfolio-pr]

```sh
git clone --branch codex/careops-portfolio https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform.git CareOps-portfolio
cd CareOps-portfolio
npm ci --ignore-scripts
npm run demo
```

</details>

Once the terminal reports `Healthcare operations server listening`, open the local sign-in page and leave the server running. [Staff sign-in](http://localhost:3000/signin?workspace=staff) · [Patient sign-in](http://localhost:3000/signin?workspace=patient)

Choose the same demo facility as you switch roles. The demo binds to loopback and stores synthetic records in `data/demo.sqlite`. The header provides English, Arabic, and text-size options.

| Role | What to try in the portfolio preview |
| --- | --- |
| **Patient** | Browse a service, submit a referral, answer a request for information, book an appointment or join a waitlist, and manage consent. |
| **Coordinator** | Open the referral queue, assign a record, request information, and coordinate appointment slots. |
| **Reviewer** | Approve a referral, review appointment reply deadlines, and follow consent-gated delivery into the audit log. |
| **Auditor** | Review facility activity and search audit history by reference. |

The walkthrough uses the portfolio preview. [Step-by-step walkthrough][walkthrough]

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
| Application tests | **17 passed** locally on the baseline portal and **29 passed** locally on the portfolio preview. The preview also passed local catalog regeneration and Docker startup as UID 1000. |
| GitHub Actions | The preview workflow verifies the application tests, the guided referral in English and Arabic, and packaged startup. [Preview workflow runs][ci] |
| Browser journeys | The English and Arabic desktop and mobile checks passed for the latest application revision, including the guided referral, a stale booking slot, waitlist refresh, and retry. The verification report includes earlier audit checks at 320 px with Extra large text. [Audit and browser evidence][audit] |
| FHIR and recovery | A local HTTPS fixture returned the existing receipt after a restore and retry, leaving one receiver record. Withdrawn consent blocked the retry until a fresh grant. [Recovery evidence][recovery] |
| Runtime image | The Linux amd64 Distroless image measured **156 MB**, down from **234 MB**. In the recorded Trivy database snapshot the new image had zero critical and zero high findings, with 30 medium and 14 low. [Scan comparison][container] |

## Scope and review status

The portfolio preview catalogs **490 requirements across 12 areas**. As of 11 December 2026, the app reports **14 supported workflows**, **18 partially covered requirements**, and **458 planned requirements**. The remaining **476** include the partial and planned entries. [Requirements PDF][requirements] · [Preview capability coverage][coverage]

In the staff workspace, open **Capability catalog → Remaining to implement** to filter or export the work still open. **Remaining requirements by area** shows the count for each area and links to its matching entries.

CareOps is a synthetic-data portfolio application. Approved FHIR receiver testing, independent Arabic and usability reviews, and operational acceptance remain open. [Readiness register][readiness]

To reproduce the application tests, run `npm test` with Node.js 24 and OpenSSL. To regenerate the catalog, run `npm run catalog:generate` with Python 3 and Poppler.

[portfolio-pr]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/pull/23
[walkthrough]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/walkthrough.md
[deployment]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/deployment.md
[receiver]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/deployment.md#receiver-preflight-and-acceptance
[ai]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/ai-evaluation.md
[verification]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/verification.md
[recovery]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/verification.md#sqlite-recovery-follow-up
[container]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/verification.md#container-hardening-follow-up
[audit]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/verification.md#audit-history-filtering
[ci]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/actions/workflows/ci.yml?query=branch%3Acodex%2Fcareops-portfolio
[requirements]: docs/healthcare-ai-capabilities-490.pdf
[coverage]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/capability-coverage.md
[readiness]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/readiness.md
[timed-review]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/walkthrough.md#run-a-timed-usability-review
[delivery-exercise]: https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/blob/codex/careops-portfolio/docs/walkthrough.md#practice-unconfirmed-delivery
