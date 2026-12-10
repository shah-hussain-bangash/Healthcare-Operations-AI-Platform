# Capability coverage

The [requirements PDF](healthcare-ai-capabilities-490.pdf) is the source of truth for titles and IDs. The catalog includes its 490 entries. The statuses describe coverage in the current source. An entry marked planned is available for discovery in the catalog.

| PDF IDs | Coverage | Current source |
| --- | --- | --- |
| 2 | Supported workflow | Provisioned workforce accounts, OIDC SSO, and server-side role checks. MFA policy is configured at the identity provider. |
| 1 | Partial | Facility-scoped accounts and records. Provisioning runs through a CLI. |
| 4 | Partial | Staff maintain facility service listings in two languages with locations, accessibility details, and intake availability. |
| 5 | Partial | Patients explicitly grant or withdraw sharing consent per referral for a configured receiving clinic. |
| 8 | Partial | Audited FHIR R4 draft downloads and consent-gated delivery of a ServiceRequest to one configured recipient. |
| 13 | Partial | Referral submission deduplication, stale-write checks, and FHIR conditional creation with a stable referral identifier. |
| 16, 20 | Partial | Responsive Arabic–English patient referral portal and structured intake. |
| 17 | Supported workflow | Search facility services in English or Arabic, filter by open intake, review access details, and start a preselected referral. |
| 22 | Supported workflow | Required intake fields are validated. Staff request missing information and the patient sends a separate reply. Both workspaces retain the question and response, and the original reason stays in place for current portal submissions. |
| 23 | Supported workflow | Staff review and correct the destination service before approval. Correction rationale and history are staff-scoped. Reviewer approval applies to the current referral version. |
| 26 | Partial | Status tracking through approval and outbound delivery, including the receiving system reference when available. |
| 27 | Supported workflow | Patients book from approved referrals and can reschedule or cancel future appointments. Booking, rescheduling, and cancelling open the saved appointment details. After cancellation, patients can book another time if the referral is still approved and has no scheduled appointment. Patients can follow links between previous and replacement appointments. They can download an iCalendar file for a confirmed future appointment and download the revised file after rescheduling. Patients can filter the Appointments page to upcoming visits or booking history and combine that view with reply-status filters. Coordinators and reviewers manage facility slots. |
| 28 | Supported workflow | Patients opt in to the waitlist and can open an entry after joining or from the full list. Entries show the first available same-service slot without a patient booking overlap. The dashboard shows when a patient is waiting for a matching time or shows the first eligible opening. Booking from the dashboard or waitlist preselects the displayed time when available. Staff recover released slots from the queue, with eligibility checked again when saving. |
| 29 | Partial | The patient inbox reminds signed-in patients about scheduled appointments within their chosen window. The default is 48 hours. The patient dashboard shows the unread scheduling count and links to scheduling updates. The next appointment card shows when the reminder becomes available or links to scheduling updates once it is available. The Scheduling updates filter shows reminders, booking confirmations, reschedules, and cancellations. Patients can show unread scheduling notices only or mark scheduling updates as read together while preserving unread referral and message updates. Reminders and new booking updates open the associated booking and offer a return to the inbox's active filter and page. |
| 113 | Partial | Filterable facility referral queue with staff assignment, ownership, manual escalation, and an inbox for patient messages awaiting a reply, with configurable deadlines, an overdue queue, and one-step self-assignment. |
| 115 | Supported workflow | Staff report facility safety incidents and near misses. Clinical reviewers apply category and patient-impact labels, record follow-up, and close cases. Reports and changes are access-controlled and audited. |
| 116 | Supported workflow | Clinical reviewers can detect recurring incidents and near misses from classified facility reports. The rule groups two or more incidents by category and normalized location over 30 UTC calendar days and links to the reports. |
| 117 | Supported workflow | Patients submit and track portal complaints. Facility staff classify them, review counts by category and status, and record a patient-visible response. |
| 118 | Supported workflow | Reviewers calculate facility safety measures for incident classification, corrective action verification, and sampled-case review. The portal shows the supporting records and downloads reference-based evidence for each selected UTC date range. |
| 119 | Supported workflow | Reviewers save up to 25 randomly selected classified incidents from a facility and date range, record a finding for each case, and track linked corrective actions through assignment, evidence, and verification. |
| 130 | Partial | Role-gated approval and manual reviewer workflow. |
| 141 | Supported workflow | Append-only application audit events with facility-scoped investigation by record reference, event type, UTC date range, and pagination. |
| 142 | Partial | Local session revocation and protected cookies. Encryption at rest is deployment infrastructure. |
| 143 | Partial | Staff delivery queue with rejected and unconfirmed states and manual retry following a fresh consent and receiver check. |
| 148 | Partial | Database-derived referral counts, ownership and delivery exception queues, and oldest pending referrals. Staff can also see median patient reply time and the share of measured replies within the configured target. |
| 153 | Partial | Withdrawal blocks new sends and retries through CareOps. Management of previously delivered copies is handled by the recipient. |
| 154 | Partial | Patients can enable or disable in-portal appointment reminders and choose 2, 24, or 48 hours of notice from the inbox or patient dashboard. |
| 155 | Partial | Patient and care-team messaging within a facility-scoped referral. Staff can open unresolved threads from their dashboard. Patients can open recent threads from the dashboard or browse all of their referral conversations by latest sender or unread replies. Read status is shared with the patient inbox. Patients can start appointment questions from their booking, and care teams can filter unanswered appointment questions and see the linked appointment in the referral thread. Staff choose the booking when a referral has pending questions about multiple appointments. The appointment queue keeps the referral visible until each booking receives its own reply. After sending, staff see how many bookings on that referral still need a reply, or confirmation that all are answered. Staff resume on the same queue page while it has results. If the referral still needs another reply, keyboard focus returns to its Reply button when it remains visible. When it leaves the list, focus moves to the next available Reply button, or to the queue when there are no results. Reply queues show when the first unanswered message arrived alongside the reply deadline and any newer patient message. The staff dashboard links to referrals whose earliest appointment reply is due within the configured triage window, which defaults to two hours. It also links to overdue appointment questions and breaks down waiting and overdue counts by service for referrals and individual bookings. Staff can switch between all facility referrals, their own assigned referrals, and unassigned referrals. The selected view stays in the dashboard URL. Staff can see and export referrals due soon or overdue work by service and ownership. The Due soon snapshot shows qualifying referrals, the number of their bookings due within the configured window, and their earliest deadline. The All services row totals the selected scope and links to the matching referral queues across services. Staff can filter the dashboard and CSV by specialty. Staff can copy a link to share the backlog filters and sort order with another authorized staff member. Appointment reply queues link directly to that summary with matching specialty, ownership and overdue filters. The dashboard shows the configured reply target and explains how overdue counts roll into the totals. The dashboard and CSV show the earliest outstanding reply deadline by service and for the selected scope as a whole. The dashboard marks missed deadlines and links each deadline to the corresponding reply queue. Staff can sort services by backlog volume or by earliest reply deadline. The CSV follows the same order. Staff can refresh those counts and download the same snapshot as a CSV with the UTC timestamp and reply target. The reply form lists bookings by earliest deadline and shows the deadline and latest unanswered appointment message for the selected booking. It marks bookings due soon and overdue in the picker and deadline details. When several bookings are pending, staff can select the earliest deadline and review that booking’s question before sending. New replies from the queue quote the specific patient message they answer. If the thread changes while staff are drafting, they can refresh it and keep their text. Patients can see which bookings are awaiting a reply in Appointments, on the next appointment card, and in the booking conversation. Appointments can be filtered to unread replies or bookings awaiting a reply. Replies sent from the staff reply queue carry that appointment context so patients can reopen the exchange from their booking. Newly linked replies show an unread badge on that booking and share read status with the inbox. Patients can open unread appointment replies from the dashboard, switch to all appointment replies, mark those replies as read together, and open the exact reply in the booking conversation. Access and send events appear in the audit log. |
| 232 | Partial | Reviewers and coordinators assign and escalate referrals within their facility. Changes are audited. Other care workflows and automated escalation policies remain planned. |
| 268 | Supported workflow | Staff can filter referrals without an active owner. Reviewers also see a count and filtered queue of open corrective actions with an unavailable assignee, and can reassign the action there. |
| 427 | Supported workflow | Staff capture phone and in-person complaints using a facility referral. The dashboard compares portal, phone, and in-person volumes by recorded language against the previous 7-, 30-, or 90-day period. Older complaints retain unspecified language. |
| All other IDs | Planned | Catalog entries available for future implementation. |

The application interface includes Arabic translations and right-to-left layout. The catalog preserves the English titles from the PDF.

The staff sidebar links to the capability catalog separately from the operational queues. The catalog can be filtered by area, coverage, or source PDF page. The optional extractive handover is documented separately and does not upgrade PDF coverage labels.

## Remaining partial coverage

| PDF ID | Work still needed |
| --- | --- |
| 1 | Organization-level facility administration and role lifecycle with explicit access boundaries. |
| 4 | Provider profiles and organization-wide directory management. |
| 5 | Broader consent scopes and policy reconciliation with receiving systems. |
| 8 | HL7 v2 adapters and approved receiver acceptance of the configured FHIR profile. |
| 13 | Delivery reconciliation across connected systems, including safe retry after ambiguous responses. |
| 16 | Expand bilingual patient access as more care workflows ship and validate with independent users. |
| 20 | Structured documents and intake from connected systems. |
| 26 | Inbound acknowledgment and status reconciliation with connected receivers. |
| 29 | Configured reminder delivery beyond the portal and validated no-show forecasting. |
| 113 | Administrative routing rules and an inbox for other work types. |
| 130 | Configurable approval policies and fallback beyond the referral workflow. |
| 142 | Deployment-backed encryption and secrets management plus access review evidence. |
| 143 | Integration monitoring, operator notifications, and documented recovery against staging receivers. |
| 148 | Clinical and financial measures alongside the current referral operations metrics. |
| 153 | Confirm downstream revocation with recipients and track their acknowledgment. |
| 154 | Verified contact channels and preferences for each configured channel. |
| 155 | Extend secure messaging beyond referral threads and verify handling in the target deployment. |
| 232 | Extend ownership and escalation beyond referrals and add policy-driven escalation. |

Supported workflows describe what can be demonstrated in CareOps. See the [release boundaries](readiness.md) for deployment and live-data acceptance.
