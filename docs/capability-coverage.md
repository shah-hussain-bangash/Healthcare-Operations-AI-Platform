# Capability coverage

The [requirements PDF](healthcare-ai-capabilities-490.pdf) is the source of truth for titles and IDs. The catalog includes its 490 entries. The statuses describe coverage in the current source. An entry marked planned is available for discovery in the catalog.

| PDF IDs | Coverage | Current source |
| --- | --- | --- |
| 2 | Supported workflow | Provisioned workforce accounts, OIDC SSO, and server-side role checks. MFA policy is configured at the identity provider. |
| 1, 4 | Partial | Facility-scoped accounts and records, and a defined service list. Provisioning runs through a CLI. |
| 8 | Partial | Audited FHIR R4 draft ServiceRequest download after approval. |
| 13 | Partial | Referral submission deduplication and stale-write checks. |
| 16, 20 | Partial | Responsive Arabic–English patient referral portal and structured intake. |
| 22, 23 | Partial | Input validation, human review and approval, requests for information, and patient resubmission. |
| 26 | Partial | Status tracking in the portal through review and approval. |
| 27 | Supported workflow | Patients book from approved referrals and can reschedule or cancel future appointments. Coordinators and reviewers manage facility slots. |
| 28 | Partial | Patients can opt in to a waitlist. Staff see candidate referrals in order of joining and book eligible freed slots by service. |
| 113 | Partial | Filterable facility referral queue. |
| 130 | Partial | Role-gated approval and manual reviewer workflow. |
| 141, 142 | Partial | Append-only application audit events, local session revocation, and protected cookies. Encryption at rest is deployment infrastructure. |
| 148 | Partial | Referral counts, seven-day intake activity, and service breakdown. |
| 155 | Partial | Patient and care-team messaging within a facility-scoped referral, with access and send events recorded in the audit log. |
| All other IDs | Planned | Catalog entries available for future implementation. |

The application interface includes Arabic translations and right-to-left layout. The catalog preserves the English titles from the PDF.
