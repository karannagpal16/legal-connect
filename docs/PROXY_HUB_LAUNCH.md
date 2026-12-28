# Proxy Hub launch: 1 January 2027

LC Admin → Settings → **Ready for launch?** shows which of these are done.

## 1. Before the site goes live

Do these in the Render dashboard (your service → Environment). Type the keys there yourself. Never send them in a chat.

| Setting | Value |
|---|---|
| `LAUNCH_MODE` | `proxy_hub` |
| `EMAIL_PROVIDER` | `resend` |
| `RESEND_API_KEY` | From Resend, after verifying the domain (below) |
| `FROM_EMAIL` | `Legal Connect <no-reply@legal-connect.in>` |
| `LC_DESK_EMAILS` | Any extra inboxes for LC alerts, separated by commas. Every admin account's own email gets them already |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Your live Razorpay keys. The live site reported these as set on 28 December 2026 |
| `RAZORPAY_WEBHOOK_SECRET` | The secret you choose when adding the webhook below |

- **Email (needed for launch):** at resend.com, add the domain `legal-connect.in`, copy the DNS records it shows to wherever the domain is managed, and wait for "Verified". Then create an API key for `RESEND_API_KEY`. Without this, LC gets no email and advocates cannot reset passwords. The free plan sends up to 100 emails a day.
- **Razorpay webhook:** use the address with **www**. The address without it redirects, and payment confirmations can be lost. Razorpay Dashboard → Webhooks → add `https://www.legal-connect.in/api/payments/webhook` with the events `payment.captured` and `order.paid`.
- **Render plan:** move off the free plan. A free service sleeps when nobody is visiting, which stops reminders, offer time limits and alert retries.
- **Database:** confirm that it is on a paid plan with backups.
- **LC Admin sign-in:** open `https://legal-connect.in/login?owner=1` and check that your admin account opens Dispatch.
- **Legal pages:** Privacy, Terms and Refunds still say "Draft — pending Indian counsel sign-off". Read the Proxy Hub sections and approve or correct them.

## Counter filing

An advocate e-files from their own login, then books **Counter filing of originals** at the other court. The proxy files the signed originals at the counter and sends back the stamped receipt and diary number.

1. When the proxy accepts, ask them for a delivery address and message it to the booking advocate.
2. The booking advocate enters the courier and tracking number. The proxy marks the originals received.
3. Everyone is alerted two days before the last day to file.

The last day is 7 working days (Monday to Friday) after the court accepts the e-filing. That number comes from the Delhi district courts' 2019 e-filing practice directions. **Check it against the current rules before relying on it.** Change it in LC Admin → Settings. Court holidays are not counted. Do not accept matters where limitation is about to expire.

## LawBot and the rest

LawBot and the AI assistant are off while `LAUNCH_MODE` is `proxy_hub`. Their pages say "coming soon". They come back with `full`.

## Android app

The app shows the website, so it updates by itself after the site is published. Try one booking in it before sharing it: UPI apps opening from the payment page, a photo upload, and an order download.

## 2. SMS (can follow after launch)

Indian operators deliver business SMS only after DLT registration.

1. Open an MSG91 account and complete its verification.
2. Register Legal Connect as a **Principal Entity** (also called Enterprise) on one operator's DLT portal. You receive an Entity ID. One registration works for every operator.
3. On the DLT portal, request the **PE-TM chain** with MSG91 (Walkover) as the telemarketer, and approve it when it comes back to you. Copy the telemarketer ID from MSG91's current help page. Then add the active chain in MSG91 under SMS → PE-TM Chain.
4. Register a 6-letter header that matches the brand, such as `LGLCON`. Add it in MSG91 as a Sender ID with your Entity ID.
5. Register each text in section 5 as a **Service Implicit** template. Every changing value needs a type. Some portals show the types as a list to pick from, or use a shorter tag name. Pick Numeric for `{#numeric#}` and Alphanumeric for the rest. The old `{#var#}` is no longer accepted for new templates.
6. Create the same texts as templates in MSG91, using the MSG91 version of each and its DLT template ID.
7. In Render, set `MSG91_AUTH_KEY`, and set `SMS_TEMPLATE_IDS` to this, with each ID replaced by the MSG91 template ID:

```
{"payment_received":"ID","proxy_assigned":"ID","proxy_confirmed":"ID","proxy_at_court":"ID","report_ready":"ID","order_added":"ID","lc_message":"ID","proxy_changed":"ID","booking_cancelled":"ID","refund_sent":"ID","work_offer":"ID","hearing_reminder":"ID","report_due":"ID","payout_sent":"ID","account_verified":"ID","lc_action":"ID"}
```

A template without an ID is skipped, and the others still go out.

## 3. WhatsApp (can follow after launch)

1. In Meta Business Manager, verify the business and add a phone number that is not already used in a WhatsApp app.
2. Create each template in section 5 as **Utility**, language **English (en)**, with the exact name shown.
3. In Render, set `WHATSAPP_ACCESS_TOKEN` (a permanent system-user token) and `WHATSAPP_PHONE_NUMBER_ID`.

Until SMS or WhatsApp is approved, alerts appear in the app. LC gets an email for every step that needs attention, and advocates get the important ones by email.

## 4. Test on the live site

1. LC Admin → Settings → **Send me a test alert**. An email should reach your inbox. Check the spam folder too.
2. Make one real booking between two advocates you know. Pay, assign, accept, report, add an order and confirm.
3. Record the payout, and make a second booking to cancel and refund.

## 5. Exact wording to register

Do not change a word. Operators reject an SMS that differs from its registered text.

### payment_received (Booking advocate)

- DLT: `Legal Connect: Payment received for booking {#alphanumeric#}. We are assigning a proxy counsel and will update you shortly.`
- Sample: Legal Connect: Payment received for booking PH1001. We are assigning a proxy counsel and will update you shortly.
- MSG91: `Legal Connect: Payment received for booking ##code##. We are assigning a proxy counsel and will update you shortly.`
- WhatsApp `ph_payment_received`: `Legal Connect: Payment received for booking {{1}}. We are assigning a proxy counsel and will update you shortly.`

### proxy_assigned (Booking advocate)

- DLT: `Legal Connect: A proxy counsel has been assigned to booking {#alphanumeric#} for {#alphanumeric#}. We are confirming their availability.`
- Sample: Legal Connect: A proxy counsel has been assigned to booking PH1001 for 29 Dec 10 am. We are confirming their availability.
- MSG91: `Legal Connect: A proxy counsel has been assigned to booking ##code## for ##time##. We are confirming their availability.`
- WhatsApp `ph_proxy_assigned`: `Legal Connect: A proxy counsel has been assigned to booking {{1}} for {{2}}. We are confirming their availability.`

### proxy_confirmed (Booking advocate)

- DLT: `Legal Connect: Booking {#alphanumeric#} is confirmed. Adv. {#alphanumeric#} will appear for you on {#alphanumeric#}. Sign in for the court and enrolment details.`
- Sample: Legal Connect: Booking PH1001 is confirmed. Adv. Rohan Mehra will appear for you on 29 Dec 10 am. Sign in for the court and enrolment details.
- MSG91: `Legal Connect: Booking ##code## is confirmed. Adv. ##name## will appear for you on ##time##. Sign in for the court and enrolment details.`
- WhatsApp `ph_proxy_confirmed`: `Legal Connect: Booking {{1}} is confirmed. Adv. {{2}} will appear for you on {{3}}. Sign in for the court and enrolment details.`

### proxy_at_court (Booking advocate)

- DLT: `Legal Connect: Your proxy counsel for booking {#alphanumeric#} has reached {#alphanumeric#}.`
- Sample: Legal Connect: Your proxy counsel for booking PH1001 has reached Saket Courts.
- MSG91: `Legal Connect: Your proxy counsel for booking ##code## has reached ##court##.`
- WhatsApp `ph_proxy_at_court`: `Legal Connect: Your proxy counsel for booking {{1}} has reached {{2}}.`

### report_ready (Booking advocate)

- DLT: `Legal Connect: The hearing report for booking {#alphanumeric#} is ready. Next date: {#alphanumeric#}. Sign in to read it.`
- Sample: Legal Connect: The hearing report for booking PH1001 is ready. Next date: 10 02 2027. Sign in to read it.
- MSG91: `Legal Connect: The hearing report for booking ##code## is ready. Next date: ##next_date##. Sign in to read it.`
- WhatsApp `ph_report_ready`: `Legal Connect: The hearing report for booking {{1}} is ready. Next date: {{2}}. Sign in to read it.`

### order_added (Booking advocate)

- DLT: `Legal Connect: The order for booking {#alphanumeric#} has been added. Sign in to download it.`
- Sample: Legal Connect: The order for booking PH1001 has been added. Sign in to download it.
- MSG91: `Legal Connect: The order for booking ##code## has been added. Sign in to download it.`
- WhatsApp `ph_order_added`: `Legal Connect: The order for booking {{1}} has been added. Sign in to download it.`

### lc_message (Both)

- DLT: `Legal Connect: You have a new message on booking {#alphanumeric#}. Sign in to read and reply.`
- Sample: Legal Connect: You have a new message on booking PH1001. Sign in to read and reply.
- MSG91: `Legal Connect: You have a new message on booking ##code##. Sign in to read and reply.`
- WhatsApp `ph_lc_message`: `Legal Connect: You have a new message on booking {{1}}. Sign in to read and reply.`

### proxy_changed (Booking advocate)

- DLT: `Legal Connect: The proxy counsel for booking {#alphanumeric#} is no longer available. We are arranging a replacement.`
- Sample: Legal Connect: The proxy counsel for booking PH1001 is no longer available. We are arranging a replacement.
- MSG91: `Legal Connect: The proxy counsel for booking ##code## is no longer available. We are arranging a replacement.`
- WhatsApp `ph_proxy_changed`: `Legal Connect: The proxy counsel for booking {{1}} is no longer available. We are arranging a replacement.`

### booking_cancelled (Both)

- DLT: `Legal Connect: Booking {#alphanumeric#} has been cancelled. Sign in for details.`
- Sample: Legal Connect: Booking PH1001 has been cancelled. Sign in for details.
- MSG91: `Legal Connect: Booking ##code## has been cancelled. Sign in for details.`
- WhatsApp `ph_booking_cancelled`: `Legal Connect: Booking {{1}} has been cancelled. Sign in for details.`

### refund_sent (Booking advocate)

- DLT: `Legal Connect: A refund of Rs {#numeric#} for booking {#alphanumeric#} has been sent. Reference: {#alphanumeric#}.`
- Sample: Legal Connect: A refund of Rs 382 for booking PH1001 has been sent. Reference: UTR123456.
- MSG91: `Legal Connect: A refund of Rs ##amount## for booking ##code## has been sent. Reference: ##ref##.`
- WhatsApp `ph_refund_sent`: `Legal Connect: A refund of Rs {{1}} for booking {{2}} has been sent. Reference: {{3}}.`

### work_offer (Proxy)

- DLT: `Legal Connect: Proxy work {#alphanumeric#} at {#alphanumeric#} on {#alphanumeric#} is assigned to you. Sign in now to see the fee and reply before the offer expires.`
- Sample: Legal Connect: Proxy work PH1001 at Saket Courts on 29 Dec 10 am is assigned to you. Sign in now to see the fee and reply before the offer expires.
- MSG91: `Legal Connect: Proxy work ##code## at ##court## on ##time## is assigned to you. Sign in now to see the fee and reply before the offer expires.`
- WhatsApp `ph_work_offer`: `Legal Connect: Proxy work {{1}} at {{2}} on {{3}} is assigned to you. Sign in now to see the fee and reply before the offer expires.`

### hearing_reminder (Proxy)

- DLT: `Legal Connect: Reminder for booking {#alphanumeric#} at {#alphanumeric#} on {#alphanumeric#}. Sign in and mark when you reach court.`
- Sample: Legal Connect: Reminder for booking PH1001 at Saket Courts on 29 Dec 10 am. Sign in and mark when you reach court.
- MSG91: `Legal Connect: Reminder for booking ##code## at ##court## on ##time##. Sign in and mark when you reach court.`
- WhatsApp `ph_hearing_reminder`: `Legal Connect: Reminder for booking {{1}} at {{2}} on {{3}}. Sign in and mark when you reach court.`

### report_due (Proxy)

- DLT: `Legal Connect: The hearing report or order for booking {#alphanumeric#} is due. Sign in to submit it.`
- Sample: Legal Connect: The hearing report or order for booking PH1001 is due. Sign in to submit it.
- MSG91: `Legal Connect: The hearing report or order for booking ##code## is due. Sign in to submit it.`
- WhatsApp `ph_report_due`: `Legal Connect: The hearing report or order for booking {{1}} is due. Sign in to submit it.`

### payout_sent (Proxy)

- DLT: `Legal Connect: Your fee of Rs {#numeric#} for booking {#alphanumeric#} has been paid. Reference: {#alphanumeric#}.`
- Sample: Legal Connect: Your fee of Rs 382 for booking PH1001 has been paid. Reference: UTR123456.
- MSG91: `Legal Connect: Your fee of Rs ##amount## for booking ##code## has been paid. Reference: ##ref##.`
- WhatsApp `ph_payout_sent`: `Legal Connect: Your fee of Rs {{1}} for booking {{2}} has been paid. Reference: {{3}}.`

### account_verified (New advocate)

- DLT: `Legal Connect: Adv. {#alphanumeric#}, your account is verified. You can now book a proxy counsel and accept proxy work.`
- Sample: Legal Connect: Adv. Rohan Mehra, your account is verified. You can now book a proxy counsel and accept proxy work.
- MSG91: `Legal Connect: Adv. ##name##, your account is verified. You can now book a proxy counsel and accept proxy work.`
- WhatsApp `ph_account_verified`: `Legal Connect: Adv. {{1}}, your account is verified. You can now book a proxy counsel and accept proxy work.`

### lc_action (LC desk)

- DLT: `Legal Connect desk: {#alphanumeric#}. Booking {#alphanumeric#}. Sign in to act.`
- Sample: Legal Connect desk: Assign a proxy. Booking PH1001. Sign in to act.
- MSG91: `Legal Connect desk: ##what##. Booking ##code##. Sign in to act.`
- WhatsApp `ph_lc_action`: `Legal Connect desk: {{1}}. Booking {{2}}. Sign in to act.`

## Going back

Set `LAUNCH_MODE` to `full` in Render and redeploy. Clients, interns, Chamber Vault and every other screen return. No data is removed by either setting.

## Trying changes on a computer

`pnpm build`, then `pnpm preview:local`, then open http://localhost:4320. It uses a private test database and sends nothing.
