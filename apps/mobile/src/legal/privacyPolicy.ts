/**
 * Privacy policy content (QM-46), shown at /privacy and linked from the Play listing.
 * Every statement must match the real data flows; update this file when they change
 * (e.g. push notifications going live, or QM-50 account deletion shipping).
 */
import { CLINIC_REVIEW_NOTICE } from "@qm/shared";

export const PRIVACY_LEGAL_NAME = "Q Private Limited";
export const PRIVACY_CONTACT_EMAIL = "qprivatelimitedcompany@gmail.com";

export type PolicySection = { heading: string; paragraphs: string[]; bullets?: string[] };

export const privacyPolicy: { effectiveDate: string; intro: string; sections: PolicySection[] } = {
  effectiveDate: "24 December 2026",
  intro: `Queue Manager is run by ${PRIVACY_LEGAL_NAME} ("we", "us"). This policy explains what we collect when you use the Queue Manager app or website, why, and the choices you have.`,
  sections: [
    {
      heading: "What we collect",
      paragraphs: ["We collect only what the queue needs to work:"],
      bullets: [
        "Account details: your name, email address, and a password, which we store only as a one-way hash. Organisation name for clinics and counters.",
        `Clinic review: ${CLINIC_REVIEW_NOTICE} Our reviewer is emailed the clinic's name, category and locations and the owner's email address, and may leave the owner a short note explaining a decision.`,
        "Phone number: needed to join a queue. We use it only for turn alerts, and only if you turn them on.",
        "Queue details: the queues you join, your token number, status and times (joined, called, completed).",
        "Walk-in details entered by front-desk staff: the visitor's name and phone number, and optionally age and gender.",
        "Visit notes: short notes staff may add to a visit. The notes field asks staff to keep them non-clinical.",
        "Technical data: your IP address, used briefly to limit repeated requests and protect accounts. We don't store it in our database; our hosting providers may keep short-lived request logs.",
      ],
    },
    {
      heading: "What we don't collect",
      paragraphs: [
        "We don't collect your location, contacts, photos, health or medical records, payment details, or advertising IDs. We don't use advertising or third-party analytics trackers.",
      ],
    },
    {
      heading: "How we use it",
      paragraphs: ["We use your information only to run Queue Manager:"],
      bullets: [
        "to sign you in, keep your account secure and email you a link if you ask to reset your password;",
        "to show your place in the queue, and to show staff the live queue they manage;",
        "to send turn alerts (see below);",
        "to give clinics and counters totals for their own queues, such as people served, average wait and no-show rate.",
      ],
    },
    {
      heading: "SMS alerts",
      paragraphs: [
        "When your turn is near, and when the desk calls you, we can send one SMS to your phone number, if it is an Indian mobile number. We send it only if you agree: in the app, you turn on “Text me when my turn is near” before joining. You choose each time you join, and you can turn alerts off, or back on, for a visit already in progress with the same switch on your ticket. If you are added at the desk as a walk-in, we text you only if you agree there and read back a one-time code we send to your phone; that confirmation allows alerts for that visit only, and we keep it with the visit's record. Those alerts end with your visit; to stop them sooner, ask the front desk to turn them off, which also removes that confirmation from the visit's record. A message already being sent may still arrive. Each message contains only your token number and, when your turn is near, how many people are ahead of you: never your name or the clinic's name. We send them through our messaging provider, Twilio, which receives your phone number and the message only to deliver it. We keep a delivery log (channel, status, time and any error) to check that alerts arrive.",
        "To stop our alerts being misused, we limit how many go to one phone number, one account and one clinic each day. To count them per phone number, we keep a coded form of the number, which can only be matched to it with our secret key. We keep it for about 48 hours after each message, also if you delete your account in that time, and then erase it at the next alert we send; our database backups keep copies for up to about 31 days.",
        "We send a one-time code by SMS through Twilio to confirm your phone before we text you; we keep only that you confirmed it and when. If you have an account, alerts go to the phone on it when they are sent, and only while it is confirmed: if you change it, confirm the new one. If you were added at the desk, they go to the number you gave there. The confirmation is never used to sign you in or to recover your account. While a code is pending we keep your number with it for up to about 10 minutes, and a coded form of the number for about 48 hours, to limit how many codes one number gets, also if you delete your account in that time.",
      ],
    },
    {
      heading: "Who we share it with",
      paragraphs: [
        "We don't sell your information or share it for advertising. It is seen only by:",
      ],
      bullets: [
        "the clinic or counter whose queue you join, and its staff, who see your name, token, status and times, your age and gender if given, any visit notes and, if you were added at the desk and agreed to alerts, whether you confirmed your phone, so they can serve you. The clinic also sees totals for its own queues;",
        "service providers that run Queue Manager for us: Render (hosting; our servers are in Singapore and the website is served through its global network), Neon (database, in Singapore), Twilio (SMS) and Resend (account emails, and clinic review emails to our reviewer). They may only use the data to provide their service to us;",
        "authorities, if the law requires it.",
      ],
    },
    {
      heading: "How we protect it",
      paragraphs: [
        "All traffic uses HTTPS. Passwords and sign-in tokens are stored only as hashes. Each role sees only what it needs: visitors see their own entries, staff see the queues they are assigned to.",
      ],
    },
    {
      heading: "How long we keep it",
      paragraphs: [
        "We keep your account details for as long as your account is open, and queue history so clinics and counters can see their own totals. When you delete your account, we delete your account details and sign-ins, cancel any queue you're in, remove your name, phone number, notes, age and gender from your past queue entries, and clear the details of alerts sent to you, keeping only anonymous records for those totals. Deleting a clinic owner's account also deletes any note our reviewer left for the owner.",
        "If you were added at the desk as a walk-in, we remove your name and phone number from the visit's record about 90 days after the visit, the next time a queue is used after that. The rest of the record stays, so the clinic's totals stay right: the token number, status and times, whether you agreed to alerts and confirmed your phone, your age and gender if you gave them, any visit notes as staff typed them, and the delivery log of any alerts. If we texted you, Twilio keeps its own message records for as long as its own rules say.",
        "Our database backups keep copies of removed details for up to about 31 days after we remove them.",
      ],
    },
    {
      heading: "Deleting your account and your rights",
      paragraphs: [
        "You can delete your account yourself, in the app or on the website: open the Profile tab and choose Delete account. Our account deletion page (/delete-account) explains the steps without signing in.",
        `Clinic owner accounts are deleted by request, so the clinic's staff aren't cut off. To delete one, or to see or correct what we hold about you, email ${PRIVACY_CONTACT_EMAIL} from the address you signed up with. We reply within 30 days. You can update your phone number at any time in the Profile tab.`,
        "If you joined a queue as a walk-in, ask the clinic or counter, or email us with the phone number you gave. We remove both your name and number from the visit's record, so after about 90 days we can no longer find your visit by your name or number; tell us the clinic, the date and your token number instead.",
      ],
    },
    {
      heading: "Children",
      paragraphs: [
        "Queue Manager isn't directed at children. A parent or guardian can join a queue on a child's behalf.",
      ],
    },
    {
      heading: "Changes to this policy",
      paragraphs: [
        "If we change this policy, we'll post the new version on this page and update the date at the top before the change takes effect.",
      ],
    },
    {
      heading: "Contact us",
      paragraphs: [
        `${PRIVACY_LEGAL_NAME}. For privacy questions, requests or complaints, email ${PRIVACY_CONTACT_EMAIL}.`,
      ],
    },
  ],
};
