# Google Play Listing: Queue Manager (`QM-46`, `QM-36`)

Everything needed for the Play Console listing. Steps that need the Play Console account are tracked in `QM-36`. The Play account-deletion requirement is `QM-50`.

## 1. Store Listing

| Field | Value |
| :--- | :--- |
| **App name** (≤30) | Queue Manager |
| **Short description** (≤80) | Skip the waiting room. Join queues and track your turn live. |
| **Category** | Business (not *Medical*: the app manages queues and doesn't handle clinical data) |
| **Tags** | Queue, Appointments, Waiting list, Clinic |
| **Contact email** | `qprivatelimitedcompany@gmail.com` |
| **Privacy policy URL** | `https://queue-manager-web-q4co.onrender.com/privacy` (content: `apps/mobile/src/legal/privacyPolicy.ts`) |
| **Developer / legal name** | Q Private Limited |
| **Account deletion URL** (Data safety) | `https://queue-manager-web-q4co.onrender.com/delete-account` |

**Full description** (≤4000):

> Queue Manager replaces crowded waiting rooms with a live digital queue.
>
> **For visitors and patients**
> - Join a queue at a clinic or service counter from your phone.
> - See your token number and how many people are ahead of you, updated live.
> - Get an SMS or WhatsApp alert when your turn is near, so you can wait anywhere.
>
> **For front-desk operators**
> - Add walk-in visitors in seconds (name, phone, optional age and gender).
> - See the live queue, call the next person and mark no-shows.
>
> **For service providers**
> - Run the desk: call next, start and complete visits, add short non-clinical notes.
> - Track daily insights: people served, average wait, online vs walk-in, and no-show rate.
>
> Works on Android and on the web, including iPhone (add it to your home screen from Safari).

## 2. Graphics

| Asset | File | Spec |
| :--- | :--- | :--- |
| App icon | `brand/store/play-store-icon-512.png` | 512×512, 32-bit PNG |
| Feature graphic | `brand/store/feature-graphic-1024x500.png` | 1024×500 |
| Phone screenshots | `brand/store/screenshots/01…06-*.png` | 1080×1920 (9:16), captured from a local stack with seed data |

Screenshots, in listing order:
1. `01-welcome`: sign in or create an account
2. `02-user-live-position`: a visitor's token and people ahead
3. `03-operator-walk-in`: fast walk-in intake
4. `04-operator-live-queue`: the live queue with Start / No-Show / Call Next
5. `05-provider-insights`: the provider's daily insights
6. `06-profile`: account details and phone for alerts

## 3. Data Safety (draft answers)

| Question | Answer |
| :--- | :--- |
| Does the app collect or share user data? | **Collects** |
| Data encrypted in transit? | **Yes** (HTTPS / TLS only) |
| Can users request deletion? | **Yes**: in the app and on the web (Profile → Delete account, `QM-50`). Clinic owners by email |

| Data type | Collected | Shared | Purpose | Optional? |
| :--- | :--- | :--- | :--- | :--- |
| Name | Yes | No¹ | Account management, app functionality (queue display) | Required |
| Email address | Yes | No | Account management (sign-in, password reset emails via Resend) | Required |
| Phone number | Yes | No¹ | App functionality (turn alerts via SMS/WhatsApp) | Required for visitors |
| Other info (age, gender of walk-ins) | Yes | No | App functionality (operator intake) | Optional |
| App activity: other actions (queue joins, timestamps) | Yes | No | App functionality, analytics (provider insights) | Required |
| Other user-generated content (non-clinical visit notes, written by staff) | Yes | No | App functionality | Optional |

¹ Only the phone number goes to the SMS/WhatsApp provider (Twilio), with a fixed message holding the token number and the count ahead, only to deliver the user's own alerts. No name, the user's or the location's, is sent (QM-129). Under Play's definitions, transfers to a service provider acting on our behalf are **not** "sharing".

Not collected: location, contacts, photos, health or medical records, financial info, device IDs or advertising IDs.

## 4. Content Rating (questionnaire)

- **Category**: Utility, productivity, communication or other.
- **Answers**:
  - no violence, sexual content, profanity, drugs, gambling or user-generated public content
  - users don't interact with or share content publicly
  - no location sharing
  - no digital purchases
- **Expected rating**: Everyone / PEGI 3 / IARC 3+.
- **Target audience** (separate Play section): 18 and over. The privacy policy says the app isn't directed at children.

## 5. Releasing to Google Play

1. **Founder (`QM-36`)**:
   - Create the Play Console account. A personal account must run a **closed test with 12+ testers for 14 days** before production; an organization account needs a D-U-N-S number.
   - Create the app *Queue Manager* with package `com.queuemanager.app`.
2. **Service account**:
   - In Google Cloud, create a service account and grant it **Release manager** access in Play Console → Users & permissions.
   - Upload its JSON key to EAS: `cd apps/mobile && npx eas-cli credentials` → Android → Google Service Account → upload key for submissions.
   - The key stays with EAS, never in Git or GitHub secrets.
3. **First upload**: Google requires the very first `.aab` to be uploaded manually in Play Console (Internal testing → Create release). Build it with **Actions → Mobile EAS Build** (`profile: production`, `submit: false`) and download the `.aab` from the Expo link.
4. **Later releases**: run **Actions → Mobile EAS Build** with `profile: production` and `submit: true`. EAS builds the `.aab` and submits it to the **internal** track as a **draft** (`eas.json` → `submit.production`). Promote it in Play Console.
5. **Closed test, then production**:
   - Add 12+ testers (email list or Google Group) to a closed track and keep them opted in for 14 consecutive days.
   - Then apply for production access in Play Console.
