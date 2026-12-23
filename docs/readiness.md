# Remaining work and release boundaries

| Priority | Remaining work | Owner or dependency |
| --- | --- | --- |
| P0 before live data | Refresh pinned image digests, rescan against the release-day vulnerability database, and triage the remaining package findings. The hardened image measured zero critical and zero high findings, with 30 medium and 14 low. [Container verification](verification.md#container-hardening-follow-up) | Engineering and security review |
| P0 before live data | Agree on identity lifecycle, encryption and key management, retention and residency, monitoring, audit retention, clinical workflow acceptance, and incident response. The app uses a single SQLite replica. | Deploying organisation |
| P0 before sending to a receiver | Run the receiver preflight and complete the profile, consent, delivery and retry acceptance checks with the approved receiver. [Staging checklist](deployment.md#receiver-preflight-and-acceptance) | Approved receiver and interoperability reviewers |
| P1 before relying on generated context | Run fresh semantic cases with the configured model. Review omissions and chronology. Establish acceptable failure and latency thresholds and authorise the host and model. | Operations reviewer and engineering |
| P1 before portfolio usability acceptance | Run the walkthrough with independent users in English and Arabic. Record completion, errors, and recovery observations. Review terminology with a fluent Arabic reviewer and keyboard flow with assistive technology. | Volunteer reviewers |
| P1 before operational cutover | Measure recovery time and data-loss bounds in approved staging with encrypted off-host backups. The local synthetic drill verified restored session revocation, account replay and reconciliation with the HTTPS fixture. [Recovery evidence](verification.md#sqlite-recovery-follow-up) | Operations and security |
| P2 | Expand automated accessibility coverage and assess other lengthy histories. Audit and exchange records reflow at narrow widths, and audit history supports reference search and shorter pages. [Audit verification](verification.md#audit-history-filtering) | Local engineering |

The image finding totals count package rows, so one advisory can appear more than once. The [scanner output](evidence/container-scan.json) lists the previous image’s high and critical findings. The [hardened image scan](evidence/container-scan-distroless.json) records the follow-up counts. The npm lockfile audit covers a different set of packages than the image scan.

## Portfolio release and reviewer session

Before publishing a tagged release, review the draft pull request and confirm that its release commit passes CI. Smoke-test patient and staff sign-in in the target environment. Use an isolated synthetic-data deployment for public demos and verify that demo accounts have access only to that deployment. Assign a reviewer for delivery exceptions and confirm how staff will monitor the dashboard warning and reconcile unconfirmed deliveries. External notifications require a deployment monitoring service and an assigned owner. [Deployment and recovery](deployment.md)

The packaged CI smoke runs the container as UID 1000 without network access. It signs in as a demo patient and a demo coordinator, checks the facility and role, and opens each role’s dashboard API. Test the target deployment separately with its configured identity provider.

For a five-minute reviewer session, start a timed review in a fresh browser tab. Ask each participant to finish at the filtered audit log without coaching. Then ask them to explain how the portal handles a changed slot or an unconfirmed delivery. Run the same scenario in English and Arabic. Download the outcome and elapsed time from the guide. Record terminology issues and changes based on feedback separately. Independent reviewer results are still pending. [Guided walkthrough](walkthrough.md)

Approved receiver access, regulatory review, hospital adoption, deployment approval, and clinical or production acceptance remain unverified. The capability catalog documents 490 requirements and their current coverage.
