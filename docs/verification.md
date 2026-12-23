# CareOps verification

Observed on 7 December 2026 with synthetic data. The audit baseline is [d4256a2](https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/commit/d4256a2a070de312da5eeb5c87e2cdeb233a7797). The screenshots and initial test results use application revision [30eaf19](https://github.com/shah-hussain-bangash/Healthcare-Operations-AI-Platform/commit/30eaf19d4992a63968f6c66cf04ed0afd0b397b3). The packaging follow-up is documented below.

## Before and after

| Screen | Baseline | Redesigned |
| --- | --- | --- |
| Staff overview, English desktop | [Before](evidence/before/en-1440-staff.jpg) | [After](evidence/after/en-1440-staff.jpg) |
| Referral queue, Arabic mobile | [Before](evidence/before/ar-390-queue.jpg) | [After](evidence/after/ar-390-queue.jpg) |
| Patient overview, Arabic mobile | [Before](evidence/before/ar-390-patient.jpg) | [After](evidence/after/ar-390-patient.jpg) |
| Referral submission, Arabic mobile | [Before](evidence/before/ar-390-submission.jpg) | [After](evidence/after/ar-390-submission.jpg) |

- The desktop reviewer overview went from 23 visible navigation options to seven top-level items. The pending queue and oldest pending referrals are visible in the initial viewport. The capability catalog remains accessible from the secondary sidebar link. The dashboard height dropped from 3,250 to 1,367 CSS pixels with the seeded workload at 1440 × 1000.
- The mobile queue initially required scrolling past the full filter form and horizontally scrolling the table. Status tabs, collapsible filters, and stacked referral records now put the first action in the initial viewport at 390 × 844. Stacked records increase total queue height and keep each reference, status, owner, timestamp, and action visible.
- In baseline captures, focus fell back to the document body after the submission, messaging, and exchange dialogs loaded. In the candidate, focus stays on the dialog heading. The browser journey verified Escape closes the new-referral dialog and returns focus to its trigger.
- The large workspace photos and overview charts were a design preference. The redesign retains sign-in photography and puts referral tasks and patient updates earlier in the workspace. The audit found zero page-level horizontal overflow in the sampled baseline and candidate screens. At that revision, the mobile audit table scrolled within its table region. [Mobile follow-up](#mobile-audit-and-exchange)

See the [baseline audit](evidence/baseline.jsonl), [candidate audit](evidence/candidate.jsonl), and [journey observations](evidence/journey.jsonl). The 36 observations per build cover nine screens in English and Arabic at 1440 × 1000 and 390 × 844. Date display used Asia/Dubai. Extra large text at a 320 px viewport was checked on the staff overview in both languages. Measured contrast for the stylesheet pairs was 15.75:1 for body text on white, 12.55:1 for sidebar text on navy, 7.24:1 for the primary button, and at least 6.51:1 for the three main referral badges. This was a sampled contrast check.

## Test inventory and results

| Check | Observed result |
| --- | --- |
| Baseline `npm test` | 17 passed |
| Candidate `npm test` | 18 passed, zero skips |
| `npm run catalog:generate && git diff --exit-code -- public/capabilities.json` | Reproduced the requirements index without a diff |
| Chromium full journey | Four successful synthetic journeys covering English/Arabic and desktop/mobile. Confirmed duplicate submission handling separately in the API fixture |
| Browser recovery and focus | First submit returned a synthetic 503 and retained the reason. Retrying created the referral. A late directory response could not replace the next dialog. Also checked Tab, Escape, focus restoration, empty search, and the AI review checkbox and source navigation |
| HTTPS OIDC and FHIR fixture | Full referral journey, patient and facility isolation, stale transitions, signed sessions, revoked and expired sessions, consent checks, unconfirmed delivery, and conditional retry with two identical outbound payloads and one receiver record |
| Workflow API regression | Exercises appointment conflicts, waitlists, service discovery, messaging, inbox, incidents, complaints, corrective actions, quality evidence, audit and export boundaries |
| SQLite backup/restore | Online snapshot of active synthetic WAL database. Reopened read-only with integrity and foreign-key checks. Referrals, appointments, messages, consent, deliveries and audit rows matched |
| npm dependency audit | Zero npm advisories reported for the lockfile |
| Container | Built with the cloud CA supplied through the Dockerfile's existing build secret. Health check returned 200 as UID 1000. The original image had OS and bundled-tool findings. [Original scan](evidence/container-scan.json) |

The first dependency install needed a writable npm cache. The local container initially failed npm certificate verification and succeeded with the documented CA option. A repeated browser run on a previously used demo database exhausted seeded Cardiology slots. The final scenario used fresh in-memory demo state, where each of the four journeys had a free slot. The OIDC suite emits validation errors for its deliberate negative callback cases.

[Arabic booking](evidence/after/ar-390-journey-booked.jpg) · [Demo delivery](evidence/after/en-1440-journey-delivered.jpg) · [Source-linked AI draft](evidence/after/en-1440-journey-handover.jpg)

## Reproduce

```sh
npm ci --ignore-scripts
npm test
npm audit --omit=dev
npm run catalog:generate
git diff --exit-code -- public/capabilities.json
docker build -t careops .
```

On Linux, run the following in separate terminal sessions. Use a dedicated Chromium profile because the evidence script clears that browser's cookies and demo preferences. Restart the isolated app before repeating the full journey. The original baseline can run the same screen harness from a separate checkout with the `baseline` argument.

```sh
PORT=3020 APP_ORIGIN=http://localhost:3020 DB_PATH=:memory: npm run demo
chromium --headless --remote-debugging-port=9331 --user-data-dir="$(mktemp -d)" about:blank
node scripts/browser-evidence.mjs http://localhost:3020 ./tmp-evidence screens
node scripts/browser-evidence.mjs http://localhost:3020 ./tmp-evidence journey
```

The optional model path additionally verifies source links and the required review checkbox when the demo starts with the [local model settings](ai-evaluation.md). The [readiness register](readiness.md) records independent validation still needed.

## Container hardening follow-up

The Dockerfile now separates the dependency build from a digest-pinned Debian 13 Distroless Node runtime. The final image runs as UID and GID 1000 and excludes the shell, npm, and the build CA secret.

| Linux amd64 image | Critical | High | Medium | Low | Unknown | Local image size |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original Debian 12 | 1 | 42 | 121 | 99 | 10 | 234 MB |
| Hardened Debian 13 | 0 | 0 | 30 | 14 | 0 | 156 MB |

Both scans used Trivy 0.69.3 and the vulnerability database updated 7 December 2026 at 07:04 UTC. Counts are package findings. The hardened scan listed no fixed versions for its remaining findings. These measurements cover the packaged runtime and the database snapshot used for the scan. [Original image](evidence/container-scan.json) · [Hardened image](evidence/container-scan-distroless.json)

CI now exercises the packaged entrypoint as UID 1000 on a read-only filesystem with an isolated SQLite mount and an overridden port. The local build passed that check, and a second local test replaced the container over a disposable named volume and verified that a synthetic referral persisted. The image's configured health check also reached healthy on the overridden port. All 18 application tests passed. The local build used the documented private CA option.

```sh
docker build -t careops-review .
docker save careops-review -o careops-review.tar
trivy image --input careops-review.tar --scanners vuln
```

## SQLite recovery follow-up

```sh
node --test test/identity.test.js test/recovery.test.js
```

All 19 application tests passed. The synthetic HTTPS fixture reported 6 ms for an online checkpoint and 122 ms for restore, identity replay and healthy startup on one local run. These are timings for the synthetic database on this machine.

The drill captured a checkpoint while the receiver held the referral and CareOps had no confirmation. CareOps recorded confirmation later. After reversing to the checkpoint, the local delivery again appeared unconfirmed. The app rejected prior patient and reviewer cookies and the pending OIDC flow. Post-checkpoint account disables were reapplied before restart. The appointment and message were present. Withdrawn consent blocked retry. Following fresh consent, a conditional retry returned the original receipt, and the fixture still held exactly one receiver record.

The CLI regression confirms that an existing destination, corrupt source, or leftover journal prevents publishing a recovered file. No primary database or external receiver was used. [Recovery runbook](deployment.md#rehearse-recovery-in-isolated-state)

## FHIR receiver preflight

The local HTTPS fixture verified that the preflight calculates the same receiver key as CareOps, inspects configuration without a network request, refuses an unexpected receiver key before contacting it, refuses a redirect, rejects incompatible metadata, and accepts FHIR R4 metadata advertising conditional ServiceRequest creation. No ServiceRequest was posted during preflight. The existing exchange and recovery steps then exercised actual conditional delivery and retry against the fixture. All 19 tests passed.

Profile mapping, real token scope, recipient behaviour, and operational acceptance remain pending for an approved staging receiver. [Staging checklist](deployment.md#receiver-preflight-and-acceptance)

## Mobile audit and exchange

The audit log and referral exchange use labelled record lists when the panel is narrow, and retain tables when there is room. Audit events keep the actor, reference and timestamp together. Exchange records keep the service, referral reference, delivery state, attempts, updated time and open control together. Audit pagination returns keyboard focus to the workspace.

The Chromium journey verified delivered records in the visible layout, opened an exchange record from the list, applied a filter with no matching deliveries, and moved forward and back through the audit log. All four journeys passed in English and Arabic across desktop and mobile. At 390 px and at 320 px with Extra large text, both screens fit without horizontal scrolling. All 19 application tests passed.

[Arabic mobile audit](evidence/after/ar-390-audit-mobile.jpg) · [Arabic mobile referral exchange](evidence/after/ar-390-exchange-mobile.jpg)

## Audit history filtering

The audit log opens with 10 events per page and also offers a 25-event view. Reviewers and auditors can find events by their eight-character reference, with or without the leading number sign, or by the full ID. A reviewer can open the filtered history directly from referral delivery details. Changing the filters returns to the first page of matching records.

The API regression verified both reference formats, pagination by cursor, invalid filters, role restrictions, and facility isolation. All 20 application tests passed. The Chromium journey verified the delivery shortcut, reference search, clearing filters, and both page sizes in English and Arabic. The audit log fit at 320 px with Extra large text.

[Arabic mobile audit filters](evidence/after/ar-390-audit-filters.jpg)

## Staff overview refresh

The staff overview now opens with referral and appointment shortcuts and shows an appointment coordination panel backed by facility counts. The existing clinical-team photo appears on wide screens, where the surrounding text and controls have their own space.

Captured the [updated README dashboard](evidence/after/en-staff-operations-overview.jpg) from the synthetic demo in Chromium at 1440 × 1000. The screen checks verified both shortcuts and the responsive header in English and Arabic. All four browser journeys and all 20 application tests passed. The overview also fit at 320 px with Extra large text. [Browser measurements](evidence/overview-refresh.jsonl)

## Referral performance follow-up

Open the staff overview and find **Referral aging**. It shows the facility's referrals currently awaiting review, grouped into 0–2, 3–6, and 7 or more UTC calendar days since receipt. The inclusive date filter uses the receipt date. A nonempty band opens its matching queue with the same date window and sorts by oldest receipt.

The API fixture checked both ends of the age bands, exclusion of already approved referrals and referrals waiting for more information, invalid dates, role access, and facility isolation. For each nonempty band, the returned referral IDs matched the linked queue in order. All 21 application tests passed.

Chromium exercised applying and clearing the date filter and opening the matching queue in English and Arabic at desktop and mobile widths. The four synthetic end-to-end journeys also passed. [Referral aging screenshot](evidence/after/en-staff-referral-aging.jpg)

### Referral turnaround

The staff overview calculates two facility-scoped medians from recorded events. Both measures use the same inclusive UTC receipt-date filter as the aging panel.

| Measure | Start | End |
| --- | --- | --- |
| Time to first decision | Referral received | First recorded request for more information or approval |
| Approval to first booking | First recorded approval | First recorded booking after that approval |

The booking measure uses when the booking was made. Appointment start time, subsequent bookings, and reschedules do not contribute additional samples. The panel displays sample counts and an empty state for cohorts with no qualifying events. Referrals missing either event needed for a measure are excluded from that measure.

The API fixture checks odd and even sample counts, date filtering, facility scope, passive views, pre-approval bookings, and rebooking. All 22 application tests passed. Browser checks verified that the two sample counts populate after the synthetic journey and show zero for an empty receipt window in English and Arabic. The screenshot contains synthetic decisions recorded at the same time as receipt, which contribute zero minutes. [Referral turnaround screenshot](evidence/after/en-staff-referral-turnaround.jpg)

## Partial-coverage workflows

All 24 application tests passed. The workflow tests exercise stale versions, cross-facility access, retained referral questions and answers, staff-only correction history, appointment overlaps, complaint intake and period comparisons, audit filters, and reassignment after an owner becomes unavailable.

Four Chromium journeys passed in English and Arabic at desktop and mobile widths. They included directory search in both languages, staff access to the clarification history, event filters in the audit log, phone complaint intake and trend filters, and navigation to the corrective-action reassignment queue. The tests use synthetic records and a simulated receiving clinic.

## Staff reply inbox

From the staff overview, open **Messages awaiting a reply** under **Work queues**. The list is facility-scoped and uses the latest patient message time. Open the referral to assign its owner or reply directly from the list. The referral leaves the inbox after a reply and returns when the patient sends another message.

The application test covers role and facility restrictions, ownership filters, duplicate sends, and replies composed against an older thread. The browser journey covers opening the inbox from the dashboard, assigning the referral, replying, and returning keyboard focus to the refreshed list.

### Reply deadlines

A synthetic two-hour target showed one overdue reply on the dashboard. Opening that queue displayed the deadline and overdue badge. A staff reply removed the thread from the queue and returned keyboard focus to the work area. The 25 application tests also verified that a new patient message does not extend an existing deadline, and that a new conversation after a reply gets its own deadline. Four English and Arabic browser journeys passed at desktop and mobile widths.

### Claiming referrals from the reply queue

In **Messages awaiting a reply** or **Overdue patient replies**, use **Claim** to take an unassigned referral. The queue refreshes and focuses the Reply button when the claimed referral is still visible. A claim preserves the manual escalation flag and records the assignment in the audit log.

The application test exercises simultaneous claims, safe retries, cross-facility access, a disabled previous owner, and stale queue entries that no longer need a reply. The browser journey exercises claiming before responding in English and Arabic.

### My overdue replies

In **Staff dashboard → Work queues**, **My overdue replies** opens the overdue queue filtered to the signed-in staff member and ordered by earliest deadline. The dashboard count and queue use the same ownership and deadline conditions. The application test checks that a claim adds an overdue referral, reassignment moves it to the new owner's queue, and replying removes it. Referrals with time remaining and referrals owned by other staff are excluded.

## Patient reply performance

The staff dashboard reports replies measured, median reply time, and the share within the configured reply target. The reporting window uses the team reply date and spans a selectable 7, 30, or 90 UTC calendar days, including today. The dashboard defaults to 30 days. Each uninterrupted sequence of patient messages is measured once, from its first message to the first team reply. Unanswered threads remain visible in the separate work queues.

The application test covers an empty period, the UTC window boundary, multiple patient messages before a reply, repeat staff messages, tied timestamps, facility isolation, and an exact match to the reply target. The panel uses the current target for all replies in its reporting window.

### Reply performance by service

The staff dashboard groups measured replies by the referral's current service. Each row shows reply volume, median reply time, the percentage within the target, and the count that missed it. Services with the most missed targets appear first. A service correction can move past replies to a different row. The facility-wide median is calculated across individual replies.

The application test checks separate service medians and target rates, the facility-wide totals, and facility isolation. The browser journey checks the service breakdown in a desktop table and as mobile records in English and Arabic.

### Reply reporting period

Select **7 days**, **30 days**, or **90 days** in the reply performance panel. The facility totals and service breakdown use the same reply-date window. The selected period is saved in the dashboard URL. It can be changed independently of the referral aging dates.

The application test compares the same synthetic replies across all three windows. The browser journey switches windows in English and Arabic and checks that the referral aging date stays selected.

### Previous-period reply comparison

The facility-wide cards display the prior period's reply count, median time, and share within target alongside the current values. For a selected window, the previous period starts that many UTC calendar days earlier and ends at the same UTC time of day. Both periods therefore cover equal elapsed time, including the same portion of their final day. The same configured reply target applies to both. When a period has no measured replies, its median and target rate show that no samples are available.

The application test checks distinct previous-period totals for the 7-day and 30-day views, an empty 90-day comparison, and facility isolation. The browser journey checks that the comparison appears in both languages on desktop and mobile.

### Downloading reply performance

**Download CSV** exports the report currently on the staff dashboard. It includes the current and previous facility totals and the current service breakdown. Each row carries its UTC bounds, period length, reply target in hours, measured replies, median seconds, within-target count and percentage, and missed-target count. A period with zero measured replies leaves the median and rate blank. The file uses stable English column names and service codes.

The application test checks the actual CSV rows against a populated report and an empty period. The browser journey checks that switching among 7, 30, and 90 days updates the download, and verifies the downloaded file against the report shown on screen.

### Open overdue replies by service

The **Overdue now** column links to the corresponding service's live queue, ordered by earliest deadline. Counts use the same facility, reply status, and deadline criteria as the queue. A service appears when it has a measured reply in the report or currently has overdue work. Changing the historical reporting period does not affect the live counts. The report CSV contains the historical figures.

The application test checks the counts against filtered queues in different services and facilities. The browser journey follows the Cardiology link in both languages on desktop and mobile.

### Reply target trend

The trend counts replies that met or missed the configured target by the date of the first staff reply (UTC). The 7-day view shows one row per day. The 30- and 90-day views use seven-day blocks starting on the first day of the selected period. The final block can be shorter. Zero-activity intervals remain visible in a populated report.

The application test verifies interval boundaries, daily target results, and reconciliation with the report totals. The browser journey switches reporting periods and checks the interval counts and visible totals in English and Arabic.

### Filter reply performance by service

Choose a service in the reply performance panel and select **Apply filters**. The headline metrics, previous-period comparison, trend, and historical CSV use that service. The live overdue count shown in the service row still covers open work across all dates. Select **All services** for the facility-wide report. The dashboard URL retains the service and period independently of the referral-aging dates.

The application test compares both reporting periods for a selected service, verifies a service with no samples, and checks the two service-level CSV rows. The browser journey selects a service, changes the reporting period, and clears the service filter while preserving the aging date.

### Review missed reply details

Open **Missed reply details** in the reply performance panel to see the completed replies that missed the target for the selected period and service. Each row shows the first unanswered message timestamp, the staff reply timestamp, elapsed time, and a link to the referral. Results are ordered by longest wait. Paging retains the report's UTC cutoff. Timestamps are displayed in the same time zone as other portal activity.

The application test checks that the detail count matches the report, that replies at the target are excluded, and that service filters, paging, and facility access rules apply. The browser journey checks the empty state in English and Arabic.

### Patient conversation status

The patient dashboard shows up to three recent referral conversations, ordered by the latest message. The card links to each thread and shows whether the patient is waiting for a reply or the latest message came from the care team. The status also appears inside the thread and uses the latest message even while viewing older pages. Closing the conversation refreshes the dashboard card.

The application test verifies both sender states, the three-conversation limit, and isolation from other patients in the same or a different facility. The browser journey opens a conversation from the patient dashboard, sends a follow-up, and checks the waiting status in the conversation and on the refreshed dashboard.


## Guided referral and delivery alerts

GitHub Actions runs the guided referral at 1440 px in English and 390 px in Arabic. Both runs follow one reference through all three roles, consume the updated booking choices after a coordinator closes the selected slot, grant consent, receive the simulated receipt, and verify the corresponding delivery event. The English run opts into the unconfirmed first delivery, opens the exact referral from the guide and the exception queue from the dashboard, searches by short reference, retries, and checks both audit events. The check also verifies that the reference and status persist across pagination and that the delivered row can be found by removing only the status filter. The English run also withdraws consent from a patient session, refreshes the delivery card to verify the consent counts and timestamp, confirms that a failed refresh keeps the previous values, follows both dashboard links to their matching queues, verifies that retry is blocked without consent, and refreshes the exchange after consent is granted again. The browser checks also verify that a successful refresh updates the work-queue totals and keeps the refresh control visible when all exceptions are cleared. The oldest update link opens the corresponding queue with oldest updates first and shows the same timestamp as the first row. The API checks ties across pages, aged sending records, and facility scope. The Arabic run keeps the default delivery path. The browser also checks the rejected-delivery alert link with synthetic counts. API tests verify that withdrawal blocks retry, a repeated send after confirmation returns the original receipt, production mode rejects the simulation option, and exchange searches stay within facility scope. Conditional retry against an existing receiver record is exercised separately with the HTTPS fixture. [Unconfirmed queue screenshot](evidence/after/en-guided-unconfirmed-delivery.jpg)

The English desktop and Arabic mobile guided runs check oldest-first request ordering, elapsed waiting time, and the question and timestamp in the staff panel. They also verify that refreshing the requests preserves filter edits, a failed refresh keeps the last results, and a shared link drops the selected referral and search before reopening the same queue after staff sign-in. The browser runs open the follow-up conversation, verify the exact question, send a synthetic message, verify the timestamp after sending and refreshing the queue, and check the message in the patient session. API tests verify that a follow-up for an earlier request and a general conversation message do not supply this timestamp. The first-follow-up tests check the exact 24-hour boundary, facility scope, a successful send and retry, and a blocked second send from a stale queue. The browser runs verify that sending clears the matching row. API tests check facility isolation, direct role restrictions, retry safety, and rejection of a follow-up if the patient has already replied. The same browser runs verify that Overview opens the exact referral and focuses the reply field, and that the field is associated with the care team’s question. After sending, both runs verify the confirmation and its focus, the exact referral link, the saved reply and its timestamp, and the cleared dashboard prompt for that referral. They follow the staff dashboard’s longest-waiting reply link to the exact referral, compare its timestamp with the queue, verify that the queue displays elapsed waiting time, and check that approval clears the row and dashboard link. The browser checks confirm keyboard focus and the completed referral reference after approval, follow the next reply with the service filter and sort preserved, and verify that a second information request ends the filtered queue. The refresh checks add a reply from another session, verify that it appears without applying pending filter edits, and confirm that a failed refresh preserves the last results and timestamp. The desktop check also verifies that refreshing the queue leaves the open review draft in place. In both languages, a second staff session changes the service while the review panel is open. The stale request is rejected, the unsent text stays visible until reload, and the panel refreshes the exact referral and queue filters without retrying the request. The English and Arabic guided runs check the specialty breakdown with two services, download the CSV and compare its columns, counts, and UTC timestamps with the displayed snapshot, then open the Cardiology queue and verify that the Neurology referral is excluded. The specialty refresh check verifies that a failed request preserves the prior timestamp and download. A successful refresh clears the rows, download, and oldest-reply shortcut when the last referral leaves the queue, then restores them from the same snapshot when a new reply arrives. The 24-hour API test checks just before and at the cutoff, verifies the latest reply resets the elapsed time, and checks facility scope. Both browser walkthroughs verify that the facility shortcut and specialty count open the correct 24-hour filters and exclude recent replies. The CSV check includes the specialty’s 24-hour count, and the API test confirms the specialty counts at the boundary match the filtered queues. The browser runs claim a reply and verify the visible owner, unchanged filters, and focus on the referral link. They check that the ownership and escalation shortcuts show their own counts, open the matching rows, and reflect the latest snapshot after refresh. The escalation case flags an unassigned referral from a second staff session and verifies that it leaves the count while awaiting another patient reply. The queue-link check verifies the copied URL and manual fallback, confirms that search and referral IDs are omitted, and signs back in to the exact filtered staff queue. API tests cover role and facility scope, a stale referral version, a recent reply outside the 24-hour queue, a completed review, and an already-claimed referral. API tests also check service counts, oldest timestamps, and the dashboard link moving to the next-oldest pending reply. API tests also cover facility access, a second request and reply, and the dashboard count. Both runs verify the link from referral details to the exact booking and the consent badge after consent is granted. API tests also cover past appointments, waitlist membership, and separate consent and delivery states. [Patient referral progress screenshot](evidence/after/en-patient-referral-progress.jpg)

The browser checks start a timed review, record a step requiring help, retain it through role switches, complete the review from the filtered audit log, and download the record. The checks also cover an early stop and confirm that the review does not appear in the unfiltered audit log. The screenshots and CSV test measure scripted completion. [Timed review export screenshot](evidence/after/en-timed-usability-review.jpg) Independent reviewer completion time and Arabic terminology review are pending. [English desktop screenshot](evidence/after/en-guided-referral.jpg) · [Arabic mobile screenshot](evidence/after/ar-guided-referral.jpg)


## Navy and gold interface

Chromium verified the brand colors on staff sign-in, navigation, the staff dashboard, and the patient portal on both `main` and the preview. The checks covered English at 1440 px, Arabic at 390 px, and the clinical photographs in the desktop heroes. The measured contrast ratios were 7.75:1 for navy on peach gold, 15.97:1 for white on navy, and 16.05:1 for white on deep blue. The preview also passed the full browser journeys.

## Facility provider directory

The API test verifies that coordinators can save a draft, publish it to one facility, move it to another service at that facility, and hide it again. It checks patient and auditor write restrictions, isolation from a second facility, retry safety, and stale updates. The audit log can find the events by profile reference. It stores the reference and service without copying the profile text.

The English desktop and Arabic mobile browser checks publish a synthetic profile, find it by name as a patient, and confirm that it disappears after staff hide it. [Patient directory screenshot](evidence/after/en-patient-provider-directory.jpg)

## Referral intake routing

The English desktop and Arabic mobile walkthroughs verify that a reviewer can set a default owner for a service, a patient can submit through that service, and the assigned coordinator can find the referral in **Assigned to me**. The API test verifies facility and role boundaries, stale rule edits, safe submission retries, fallback for disabled owners, prospective-only changes, and the assignment audit event. [Routing screenshot](evidence/after/en-staff-referral-routing.jpg)

The routing overview reports active, unavailable, and unassigned defaults. The API test checks the unavailable count after the configured account is disabled and after the rule is repaired. The browser tests exercise the dashboard link to an unavailable rule using synthetic responses, check heading focus, and confirm that refreshing the summary retains the directory search. [Routing rules overview](evidence/after/en-staff-routing-rules.jpg)

The routing recovery test checks that a missed assignment is recorded once, the dashboard count matches its facility queue, and repairing a rule leaves earlier missed referrals visible. The queue uses intake events recorded after deployment. Assignment or approval clears that referral from the queue. Clearing the owner after an assignment leaves the referral in the normal unassigned queue. With an isolated demo database supplied through `CAREOPS_BROWSER_DEMO_DB`, the browser tests temporarily disable a synthetic coordinator, submit a referral, restore the account, and verify assignment from the recovery queue in English and Arabic. [Routing recovery screenshot](evidence/after/en-staff-routing-recovery.jpg)

The default-owner action checks the current referral, rule, and ownership versions before assignment. The API test covers stale updates, facility and role boundaries, unrelated referrals, preserving escalation, and the assignment audit event. The browser walkthroughs repair the rule, open the affected referral, confirm the displayed owner, assign it, and verify it in that owner’s queue. [Default owner action](evidence/after/en-staff-routing-default-recovery.jpg)

The routing rules list counts unresolved missed referrals under their current service. The API test compares both counts with their filtered queues after a service correction and verifies that approval or assignment clears the count. The English and Arabic walkthroughs open the service queue from its count and return to the routing rules after assignment. [Missed referrals by service](evidence/after/en-staff-routing-missed-by-service.jpg)

The routing backlog snapshot uses receipt order, with the referral reference as the tie-breaker, for the oldest open record in each service. The browser tests open that exact referral and compare the CSV with the displayed count and UTC timestamps in both languages. The CSV includes service codes, rule status, counts and timestamps. [Routing backlog snapshot](evidence/after/en-staff-routing-backlog-snapshot.jpg)

The 24-hour routing count uses elapsed time since receipt. The API test verifies one referral at exactly 24 hours and another one millisecond under, as well as facility scope and removal after assignment. The English and Arabic browser checks open the service’s 24-hour queue, assign the referral, and compare the updated CSV with the routing snapshot. [24-hour queue](evidence/after/en-staff-routing-waiting-24h.jpg)

The routing claim tests check both missed-referral queues, staff permissions, facility scope, the 24-hour cutoff, stale referral versions, and a second staff claim. Retrying the same claim records only one ownership event. Both browser languages verify that claiming clears the row and places the referral in **Assigned to me**. [Claim from the queue](evidence/after/en-staff-routing-claim.jpg)

The routing report test verifies reviewer-only access, facility isolation, the 30-day elapsed window, attribution to the original service after a correction, and open counts before and after assignment or approval. The English and Arabic walkthroughs compare the same service row before and after recovery. [Routing report](evidence/after/en-staff-routing-report.jpg)

The routing report supports 7-, 30-, and 90-day elapsed windows. The API test checks their boundaries and rejects unsupported periods. The English browser walkthrough switches periods, preserves the reply filters, verifies keyboard focus, and compares each downloaded CSV with the displayed data and UTC window. The Arabic mobile walkthrough opens the 90-day report. [Report periods and export](evidence/after/en-staff-routing-report-periods.jpg)

The routing comparison uses adjacent elapsed windows. An intake event at the shared boundary belongs only to the current window. The browser test includes a service with a miss only in the preceding window and compares the signed change and both UTC windows with the CSV. [Routing comparison](evidence/after/en-staff-routing-comparison.jpg)

The routing report’s service filter applies to both periods and uses the original intake service. Tests check invalid services, current and previous results, and an exact CSV download for a specialty with a miss only in the preceding period. The browser check also changes periods with the service filter active. [Service filter](evidence/after/en-staff-routing-report-service.jpg)

The miss-rate comparison uses all configured routing attempts as its denominator. The English browser fixture verifies a combined rate of one miss in three attempts, a filtered rate of one in two, a previous-period service with zero misses, and a period with no attempts. CSV checks distinguish an empty rate from a zero rate, and the Arabic mobile check verifies that the comparison follows the right-to-left layout. [Miss-rate comparison](evidence/after/en-staff-routing-miss-rates.jpg)

The open-miss link keeps the original specialty and exact report window when opening the recovery queue. The API test covers reassigned specialties, live approval, malformed scopes, and access across roles and facilities. The browser walkthrough checks the UTC window, focus, referral detail, and return to the specialty report. [Report recovery queue](evidence/after/en-staff-routing-open-misses.jpg)
