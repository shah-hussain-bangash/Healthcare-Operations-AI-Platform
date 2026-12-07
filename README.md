# CareOps

CareOps is a bilingual healthcare operations portfolio application. A patient can discover a service, submit a referral, respond to a request for information, book an appointment, message the care team, and control sharing with a named recipient. Staff coordinate the queue, initiate authorised exchange, and review audit evidence.

## Run the synthetic demo

Use Node.js 24.

```sh
npm ci --ignore-scripts
npm run demo
```

Open [CareOps sign-in](http://localhost:3000/signin). Choose **Patient portal** or **Staff workspace**. Use the same demo facility when switching roles. Text size and English or Arabic are available in the header. The default demo stores synthetic data in `data/demo.sqlite`. To run with fresh, disposable state, set `DB_PATH=:memory:` before startup.

| Role | Main tasks |
| --- | --- |
| Patient | Browse services, submit and track their own referrals, respond, book, join a waitlist, message and manage consent |
| Coordinator | Review facility referrals, request information, assign work, manage slots and book for opted-in patients |
| Reviewer | Review and approve referrals, manage scheduling and safety records, initiate approved exchange and inspect audit evidence |
| Auditor | Read facility metadata and audit events |

Follow the [patient-to-staff walkthrough](docs/walkthrough.md) or review the [verification report](docs/verification.md) for screenshots and commands.

## Architecture and scope

- `public/` contains the bilingual HTML, CSS and JavaScript workspace. The staff overview opens filtered queues built from the database.
- `src/` contains the Node HTTP API, OIDC and session handling, facility and patient authorisation, SQLite persistence, scheduling, and FHIR R4 exchange. One replica uses a local SQLite volume in WAL mode.
- An optional loopback model suggests source-linked operational handover events. The review panel shows recorded events and requires staff review before copying a draft. It ships disabled. [AI review packet](docs/ai-evaluation.md)
- The staff **Capability catalog** indexes 490 PDF requirements and tracks their implementation status. [Coverage](docs/capability-coverage.md)

The demo simulates exchange inside the app. The integration suite also checks a local HTTPS FHIR fixture. Receiver acceptance, independent Arabic and usability review, and operational approval are tracked in the [readiness register](docs/readiness.md). See [deployment and recovery](docs/deployment.md) for configuration and limitations.

## Contribute

Run `npm test` with Node.js 24 and OpenSSL. Regenerate the requirements index with `npm run catalog:generate` using Python 3 and Poppler, then check the catalog diff. Use synthetic records, add a regression test for changed workflows, and submit a pull request with reproduction steps and observed results.
