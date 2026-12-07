# Patient-to-staff walkthrough

Start an isolated demo. Use Meridian Medical Center for every role and enter fictional text.

1. **Patient** — Open **Browse services**, find Cardiology, and start a referral from its listing. Enter “Synthetic follow-up” and submit. Record the displayed referral reference.
2. **Coordinator** — Sign in at the same facility. Open **Referrals → Referral queue**. Search the reference, open the referral, and request more information. Ask for a preferred time.
3. **Patient** — Open the update or referral. Reply with a fictional preference and resubmit. The referral returns to the review queue.
4. **Reviewer** — Open the referral, review the response, confirm the approval checkbox and approve it.
5. **Patient** — Open the approved referral and choose **Book appointment**. Pick an available time. Check the time zone in the chooser and appointment workspace. If there are no suitable times, join the waitlist to let staff book a suitable available time.
6. **Reviewer or coordinator** — Open **Referral messages** and send a fictional follow-up. Switch to the patient and read the reply in **Patient inbox** or the referral thread. Reminders appear in the portal inbox.
7. **Patient** — In **Consent and referral exchange**, read the scope and grant consent for the named demo recipient.
8. **Reviewer** — Open the same panel, confirm sending, and check that delivery is marked delivered. Open **Referrals → Referral exchange** and **Audit log** to see the delivery and corresponding event. The demo receiver is simulated. The local HTTPS fixture tests an unconfirmed response and conditional retry against one logical receiver record.

When a loopback model is configured, **Draft handover with AI** appears in the staff referral. Generate the draft, open the numbered sources, and review the recorded events and any AI suggestions. The copy action requires checking the review box. [Model configuration and results](ai-evaluation.md)

For a two-minute portfolio demonstration, show the patient submission, the filtered staff queue, the referral timeline after booking, and the delivery and audit evidence. Then switch to Arabic and resize to a mobile-width window. The [verification report](verification.md) links the recorded browser runs.
