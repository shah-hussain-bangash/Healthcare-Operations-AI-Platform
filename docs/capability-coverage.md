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
| 17 | Partial | Patients browse their facility’s services, review access details, and start a referral with the service preselected. |
| 22, 23 | Partial | Input validation, human review and approval, requests for information, and patient resubmission. |
| 26 | Partial | Status tracking through approval and outbound delivery, including the receiving system reference when available. |
| 27 | Supported workflow | Patients book from approved referrals and can reschedule or cancel future appointments. Coordinators and reviewers manage facility slots. |
| 28 | Partial | Patients can opt in to a waitlist. Staff see candidate referrals in order of joining and book eligible freed slots by service. |
| 29 | Partial | The patient inbox reminds signed-in patients about scheduled appointments within 48 hours. |
| 113 | Partial | Filterable facility referral queue with staff assignment, ownership queues, and manual escalation. |
| 115 | Supported workflow | Staff report facility safety incidents and near misses. Clinical reviewers apply category and patient-impact labels, record follow-up, and close cases. Reports and changes are access-controlled and audited. |
| 116 | Supported workflow | Clinical reviewers can detect recurring incidents and near misses from classified facility reports. The rule groups two or more incidents by category and normalized location over 30 UTC calendar days and links to the reports. |
| 117 | Supported workflow | Patients submit and track portal complaints. Facility staff classify them, review counts by category and status, and record a patient-visible response. |
| 118 | Supported workflow | Reviewers calculate facility safety measures for incident classification, corrective action verification, and sampled-case review. The portal shows the supporting records and downloads reference-based evidence for each selected UTC date range. |
| 119 | Supported workflow | Reviewers save up to 25 randomly selected classified incidents from a facility and date range, record a finding for each case, and track linked corrective actions through assignment, evidence, and verification. |
| 130 | Partial | Role-gated approval and manual reviewer workflow. |
| 141, 142 | Partial | Append-only application audit events, local session revocation, and protected cookies. Encryption at rest is deployment infrastructure. |
| 143 | Partial | Staff delivery queue with rejected and unconfirmed states and manual retry following a fresh consent and receiver check. |
| 148 | Partial | Database-derived referral counts, ownership and delivery exception queues, and oldest pending referrals with links to the corresponding records. |
| 153 | Partial | Withdrawal blocks new sends and retries through CareOps. Management of previously delivered copies is handled by the recipient. |
| 154 | Partial | Patients can enable or disable appointment reminders in their portal. |
| 155 | Partial | Patient and care-team messaging within a facility-scoped referral, with access and send events recorded in the audit log. |
| 232 | Partial | Reviewers and coordinators assign and escalate referrals within their facility. Changes are audited. Other care workflows and automated escalation policies remain planned. |
| 268 | Partial | Staff can identify and filter referrals without an active owner, including referrals whose assignee was disabled. Detection across other care tasks remains planned. |
| 427 | Partial | Staff can see seven-day complaint volume and category totals for portal submissions. Cross-channel and language-specific trend analysis remain planned. |
| All other IDs | Planned | Catalog entries available for future implementation. |

The application interface includes Arabic translations and right-to-left layout. The catalog preserves the English titles from the PDF.

The staff sidebar links to the capability catalog separately from the operational queues. The catalog can be filtered by area, coverage, or source PDF page. The optional extractive handover is documented separately and does not upgrade PDF coverage labels.
