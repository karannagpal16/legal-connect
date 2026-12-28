# Proxy Hub launch: 1 January 2027

LC Admin → Settings → **Ready for launch?** shows which of these are done.

## 1. Before the site goes live

Do these in the Render dashboard (your service → Environment). Type the keys there yourself. Never send them in a chat.

| Setting | Value |
|---|---|
| `LAUNCH_MODE` | `proxy_hub` |
| `LC_DESK_PHONES` | Mobile numbers of LC staff, separated by commas |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Your live Razorpay keys |
| `RAZORPAY_WEBHOOK_SECRET` | The secret you choose when adding the webhook below |
| `EMAIL_PROVIDER`, `RESEND_API_KEY`, `FROM_EMAIL` | `resend`, and your Resend details. Needed for password resets |

- **Razorpay webhook:** Razorpay Dashboard → Webhooks → add `https://legal-connect.in/api/payments/webhook` with the events `payment.captured` and `order.paid`.
- **Render plan:** move off the free plan. A free service sleeps when nobody is visiting, which stops reminders, offer time limits and alert retries.
- **Database:** confirm that it is on a paid plan with backups.
- **LC Admin sign-in:** open `https://legal-connect.in/login?owner=1` and check that your admin account opens Dispatch.
- **Legal pages:** Privacy, Terms and Refunds still say "Draft — pending Indian counsel sign-off". Read the Proxy Hub sections and approve or correct them.

## 2. SMS

Indian operators deliver business SMS only after DLT registration.

1. Open an MSG91 account and complete its verification.
2. Register Legal Connect as an entity on an operator's DLT portal, then register a sender ID (header).
3. Register each text in section 5 as a **Service Implicit** template.
4. Create the same texts as templates in MSG91, using the MSG91 version of each.
5. In Render, set `MSG91_AUTH_KEY`, and set `SMS_TEMPLATE_IDS` to this, with each ID replaced by the MSG91 template ID:

```
{"payment_received":"ID","proxy_assigned":"ID","proxy_confirmed":"ID","proxy_at_court":"ID","report_ready":"ID","order_added":"ID","lc_message":"ID","proxy_changed":"ID","booking_cancelled":"ID","refund_sent":"ID","work_offer":"ID","hearing_reminder":"ID","report_due":"ID","payout_sent":"ID","account_verified":"ID","lc_action":"ID"}
```

A template without an ID is skipped, and the others still go out.

## 3. WhatsApp

1. In Meta Business Manager, verify the business and add a phone number that is not already used in a WhatsApp app.
2. Create each template in section 5 as **Utility**, language **English (en)**, with the exact name shown.
3. In Render, set `WHATSAPP_ACCESS_TOKEN` (a permanent system-user token) and `WHATSAPP_PHONE_NUMBER_ID`.

Until SMS or WhatsApp is approved, bookings still work. Alerts appear in the app, and the important ones go by email.

## 4. Test on the live site

1. LC Admin → Settings → **Send a test alert to my phone**. Your admin account needs a mobile number for this.
2. Make one real booking between two advocates you know. Pay, assign, accept, report, add an order and confirm.
3. Record the payout, and make a second booking to cancel and refund.

## 5. Exact wording to register

Do not change a word. Operators reject an SMS that differs from its registered text.

### payment_received (Booking advocate)

- DLT: `Legal Connect: Payment received for booking {#var#}. We are assigning a proxy counsel and will update you shortly.`
- MSG91: `Legal Connect: Payment received for booking ##code##. We are assigning a proxy counsel and will update you shortly.`
- WhatsApp `ph_payment_received`: `Legal Connect: Payment received for booking {{1}}. We are assigning a proxy counsel and will update you shortly.`

### proxy_assigned (Booking advocate)

- DLT: `Legal Connect: A proxy counsel has been assigned to booking {#var#} at {#var#} on {#var#}. We are confirming their availability.`
- MSG91: `Legal Connect: A proxy counsel has been assigned to booking ##code## at ##court## on ##time##. We are confirming their availability.`
- WhatsApp `ph_proxy_assigned`: `Legal Connect: A proxy counsel has been assigned to booking {{1}} at {{2}} on {{3}}. We are confirming their availability.`

### proxy_confirmed (Booking advocate)

- DLT: `Legal Connect: Booking {#var#} is confirmed. Adv. {#var#}, enrolment {#var#}, will appear at {#var#} on {#var#}.`
- MSG91: `Legal Connect: Booking ##code## is confirmed. Adv. ##name##, enrolment ##enrol##, will appear at ##court## on ##time##.`
- WhatsApp `ph_proxy_confirmed`: `Legal Connect: Booking {{1}} is confirmed. Adv. {{2}}, enrolment {{3}}, will appear at {{4}} on {{5}}.`

### proxy_at_court (Booking advocate)

- DLT: `Legal Connect: Your proxy counsel for booking {#var#} has reached {#var#}.`
- MSG91: `Legal Connect: Your proxy counsel for booking ##code## has reached ##court##.`
- WhatsApp `ph_proxy_at_court`: `Legal Connect: Your proxy counsel for booking {{1}} has reached {{2}}.`

### report_ready (Booking advocate)

- DLT: `Legal Connect: The hearing report for booking {#var#} is ready. Next date: {#var#}. Sign in to read it.`
- MSG91: `Legal Connect: The hearing report for booking ##code## is ready. Next date: ##next_date##. Sign in to read it.`
- WhatsApp `ph_report_ready`: `Legal Connect: The hearing report for booking {{1}} is ready. Next date: {{2}}. Sign in to read it.`

### order_added (Booking advocate)

- DLT: `Legal Connect: The order for booking {#var#} has been added. Sign in to download it.`
- MSG91: `Legal Connect: The order for booking ##code## has been added. Sign in to download it.`
- WhatsApp `ph_order_added`: `Legal Connect: The order for booking {{1}} has been added. Sign in to download it.`

### lc_message (Both)

- DLT: `Legal Connect: You have a new message on booking {#var#}. Sign in to read and reply.`
- MSG91: `Legal Connect: You have a new message on booking ##code##. Sign in to read and reply.`
- WhatsApp `ph_lc_message`: `Legal Connect: You have a new message on booking {{1}}. Sign in to read and reply.`

### proxy_changed (Booking advocate)

- DLT: `Legal Connect: The proxy counsel for booking {#var#} is no longer available. We are arranging a replacement.`
- MSG91: `Legal Connect: The proxy counsel for booking ##code## is no longer available. We are arranging a replacement.`
- WhatsApp `ph_proxy_changed`: `Legal Connect: The proxy counsel for booking {{1}} is no longer available. We are arranging a replacement.`

### booking_cancelled (Both)

- DLT: `Legal Connect: Booking {#var#} has been cancelled. Sign in for details.`
- MSG91: `Legal Connect: Booking ##code## has been cancelled. Sign in for details.`
- WhatsApp `ph_booking_cancelled`: `Legal Connect: Booking {{1}} has been cancelled. Sign in for details.`

### refund_sent (Booking advocate)

- DLT: `Legal Connect: A refund of Rs {#var#} for booking {#var#} has been sent. Reference: {#var#}.`
- MSG91: `Legal Connect: A refund of Rs ##amount## for booking ##code## has been sent. Reference: ##ref##.`
- WhatsApp `ph_refund_sent`: `Legal Connect: A refund of Rs {{1}} for booking {{2}} has been sent. Reference: {{3}}.`

### work_offer (Proxy)

- DLT: `Legal Connect: Proxy work {#var#} at {#var#} on {#var#} is assigned to you. Fee Rs {#var#}. Sign in and reply within {#var#} minutes.`
- MSG91: `Legal Connect: Proxy work ##code## at ##court## on ##time## is assigned to you. Fee Rs ##amount##. Sign in and reply within ##minutes## minutes.`
- WhatsApp `ph_work_offer`: `Legal Connect: Proxy work {{1}} at {{2}} on {{3}} is assigned to you. Fee Rs {{4}}. Sign in and reply within {{5}} minutes.`

### hearing_reminder (Proxy)

- DLT: `Legal Connect: Reminder for booking {#var#} at {#var#} on {#var#}. Sign in and mark when you reach court.`
- MSG91: `Legal Connect: Reminder for booking ##code## at ##court## on ##time##. Sign in and mark when you reach court.`
- WhatsApp `ph_hearing_reminder`: `Legal Connect: Reminder for booking {{1}} at {{2}} on {{3}}. Sign in and mark when you reach court.`

### report_due (Proxy)

- DLT: `Legal Connect: The hearing report or order for booking {#var#} is due. Sign in to submit it.`
- MSG91: `Legal Connect: The hearing report or order for booking ##code## is due. Sign in to submit it.`
- WhatsApp `ph_report_due`: `Legal Connect: The hearing report or order for booking {{1}} is due. Sign in to submit it.`

### payout_sent (Proxy)

- DLT: `Legal Connect: Your fee of Rs {#var#} for booking {#var#} has been paid. Reference: {#var#}.`
- MSG91: `Legal Connect: Your fee of Rs ##amount## for booking ##code## has been paid. Reference: ##ref##.`
- WhatsApp `ph_payout_sent`: `Legal Connect: Your fee of Rs {{1}} for booking {{2}} has been paid. Reference: {{3}}.`

### account_verified (New advocate)

- DLT: `Legal Connect: Adv. {#var#}, your account is verified. You can now book a proxy counsel and accept proxy work.`
- MSG91: `Legal Connect: Adv. ##name##, your account is verified. You can now book a proxy counsel and accept proxy work.`
- WhatsApp `ph_account_verified`: `Legal Connect: Adv. {{1}}, your account is verified. You can now book a proxy counsel and accept proxy work.`

### lc_action (LC desk)

- DLT: `Legal Connect desk: {#var#}. Booking {#var#}. Sign in to act.`
- MSG91: `Legal Connect desk: ##what##. Booking ##code##. Sign in to act.`
- WhatsApp `ph_lc_action`: `Legal Connect desk: {{1}}. Booking {{2}}. Sign in to act.`

## Going back

Set `LAUNCH_MODE` to `full` in Render and redeploy. Clients, interns, Chamber Vault and every other screen return. No data is removed by either setting.

## Trying changes on a computer

`pnpm build`, then `pnpm preview:local`, then open http://localhost:4320. It uses a private test database and sends nothing.
