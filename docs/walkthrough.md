# Patient-to-staff walkthrough

## Watch the 47-second walkthrough

[Watch the captioned walkthrough (.mp4)](evidence/after/careops-referral-walkthrough.mp4)

The recording uses screens captured during one synthetic referral journey. The video has captions and plays without audio.

| Time | What happens |
| --- | --- |
| 0:00 | Staff see referral counts, work queues, and appointment shortcuts for their facility. |
| 0:06 | The patient selects Cardiology and submits a referral with a fictional follow-up note. |
| 0:13 | The coordinator requests more information. The patient responds, and a reviewer approves the referral. |
| 0:20 | The patient selects an available appointment and sees the booking confirmation. |
| 0:26 | The patient grants consent for the named demo recipient. |
| 0:33 | The reviewer submits the exchange, and CareOps displays the simulated delivery receipt. |
| 0:40 | The reviewer opens the audit log with the referral reference selected and confirms the recorded activity. |

## Try it in CareOps

Start an isolated demo, then choose **Guided referral demo** on the sign-in page. The guide keeps the synthetic referral in the current browser tab, prefills the next workspace and facility, and links to the same forms used by the rest of the app. Complete the sign-in for each role when prompted. [Open the local guide](http://localhost:3000/signin?workspace=patient#demo-guide)

The guide includes recovery notes at booking and delivery. The browser check closes a selected slot from a second staff session and confirms that the patient can select a refreshed option. [Verification results](verification.md#guided-referral-and-delivery-alerts)

### Practice unconfirmed delivery

1. After the patient grants consent, sign in as the reviewer and open the exchange panel from the guide. Select **Practice recovery with an unconfirmed first delivery**, confirm the recipient, and send.
2. Close the panel and open **Unconfirmed deliveries** from the guide to see the exact referral. From the staff dashboard, the same queue accepts either the eight-character reference or the full referral ID. Open the referral’s exchange details.
3. Confirm the recipient and choose **Retry delivery**. Check the simulated receipt. When the referral leaves the unconfirmed queue, **Show all statuses for this reference** keeps the search and shows the confirmed delivery. Open the audit log from the guide and find both events.

On the staff dashboard, **Referral deliveries need attention** breaks unconfirmed deliveries into **Consent granted** and **Consent needed**. Each count opens the matching exchange queue, where the consent column shows the current state for the selected recipient. Use **Refresh delivery counts** to recheck both counts and see the server’s last-checked time. **Oldest unconfirmed update** opens the unconfirmed queue with the oldest delivery update first. [Dashboard screenshot](evidence/after/en-consent-dashboard.jpg) If the patient withdraws consent after an attempt, the exchange details explain why retry is blocked. After the patient grants consent again, refresh the exchange details before retrying. [Consent-needed queue screenshot](evidence/after/en-exchange-consent-needed.jpg)

The exercise is optional and available in demo mode. The HTTPS fixture separately verifies conditional retry against a receiver that already holds the resource. [Unconfirmed queue screenshot](evidence/after/en-guided-unconfirmed-delivery.jpg)

### Run a timed usability review

1. Use a fresh browser tab and choose **Start timed review** before creating the demo referral. Switching roles in the same tab keeps the timer and the review.
2. Ask the participant to use the guide without coaching. If they need help, choose **Mark this step as needing help** before moving on. Use **Stop review early** if they cannot continue.
3. Verify the simulated delivery event in the filtered audit log, then choose **Finish timed review**. The guide offers **Download review CSV** after the review ends.

The one-row CSV contains the language at the start, outcome, elapsed seconds, last step, and steps requiring help. It excludes names, referral references, and referral text. The app stores the review in the current tab and sends no usability data to a server. Download the result before starting another demo referral. Record qualitative observations separately.

### Explore the workflow manually

To explore without the guide, use Meridian Medical Center for every role and enter fictional text.

1. **Patient** — Open **Browse services**, find Cardiology, and start a referral from its listing. Enter “Synthetic follow-up” and submit. Record the displayed referral reference.
2. **Coordinator** — Sign in at the same facility. Open **Referrals → Referral queue**. Search the reference, open the referral, and request more information. Ask for a preferred time. Open **Work queues → Waiting for patient** to find the outstanding request, see when it was sent, and reread the question. Use **Refresh requests** to check again or **Copy queue link** to hand over the filtered list. Choose **Follow up** to write a message in the referral conversation with the outstanding question visible. After sending, check **Last follow-up** on that queue row. The time applies to the current request. **Requests needing follow-up** shows requests at least 24 hours old with no follow-up recorded. Sending from that queue removes the row, and a second stale send is blocked.
3. **Patient** — On **Overview**, choose **Respond to request**. Read the care team’s question above the reply field, enter a fictional preference, then select **Send reply to care team**. You can also reply from **My referrals**. The confirmation shows the referral reference. Open **Details** to check the saved reply and see when it was sent. The referral returns to the review queue.
4. **Reviewer** — On **Overview**, go to **Work queues → Patient replies to review**. Select **Longest waiting reply** to open that referral directly. Use **Patient replies by specialty** to compare waiting counts and open one specialty’s queue, or open the full queue to compare elapsed wait times. Use **Refresh counts** on the specialty summary to check for new replies, then choose **Download CSV** to save its counts and oldest reply times for handover. Use **Patient replies waiting 24+ hours** to check long-waiting referrals across specialties, or choose the **Waiting 24+ hours** count on one specialty’s row. Use **Assigned to me** to open your replies, **Unassigned referrals** to find replies without an active owner, or **Escalated replies** to find flagged replies still awaiting review. Choose **Claim** beside an unassigned reply to take ownership from the queue. Review the latest question, answer, and timestamp. For this demo, confirm the approval checkbox and approve it. The confirmation shows the referral reference. If other replies match the current filters, **Review next reply** opens the first one in the selected sort order. If the referral changes in another session, choose **Reload referral details** and review the current record before submitting again. Reload clears unsent edits. To hand over a filtered queue, choose **Copy queue link**. The link starts at page one and leaves out the referral search and selection. **Assigned to me** is relative to the staff member who opens it. To update just the queue, select **Refresh replies**. The **Last checked** time updates after a successful refresh, and any open review draft stays in place.
5. **Patient** — Open the approved referral and choose **Book appointment**. Pick an available time. Check the time zone in the chooser and appointment workspace. If there are no suitable times, join the waitlist to let staff book a suitable available time. The **Referral progress** section opens the appointment or waitlist entry for that referral and shows consent and delivery separately.
6. **Reviewer or coordinator** — Open **Referral messages** and send a fictional follow-up. Switch to the patient and read the reply in **Patient inbox** or the referral thread. Reminders appear in the portal inbox.
7. **Patient** — In **Consent and referral exchange**, read the scope and grant consent for the named demo recipient.
8. **Reviewer** — Open the same panel, confirm sending, and check that delivery is marked delivered. Open **Referrals → Referral exchange** and **Audit log** to see the delivery and corresponding event. The demo receiver is simulated. The local HTTPS fixture tests an unconfirmed response and conditional retry against one logical receiver record.

When a loopback model is configured, **Draft handover with AI** appears in the staff referral. Generate the draft, open the numbered sources, and review the recorded events and any AI suggestions. The copy action requires checking the review box. [Model configuration and results](ai-evaluation.md)

The [verification report](verification.md) links the recorded browser runs.
