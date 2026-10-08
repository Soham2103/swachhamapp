# WhatsApp Daily Report — Meta setup

The code is built and now matches your template, `daily_report_by_admin`.

| | |
|---|---|
| Template | `daily_report_by_admin` |
| Language | `en_US` — matches `WHATSAPP_TEMPLATE_LANG` ✅ |
| Category | Utility ✅ |
| Header | Document ✅ |
| Body | 1 variable ✅ (the code sends 1) |
| **Status** | **PENDING** ⏳ — see step 1 |

Verified against your live account by
`backend/scripts/smoke_daily_report_whatsapp.ts`, which re-checks all of the
above every time it runs.

---

## 1. Wait for Meta to approve the template

It is **PENDING**. Until it reads APPROVED, every send fails with
`(#132001) template does not exist` or a pending-template error — nothing
is wrong with the code when that happens.

Utility templates are usually approved in minutes to a few hours. Check with:

```bash
cd backend && npm run whatsapp:templates
```

Look for `daily_report_by_admin … en_US … APPROVED`.

### What the message will look like

Your template body is:

```
Daily report for {{1}} is attached.
```

The server fills `{{1}}` with the period and the report type, so the
recipient sees:

> **Daily report for 07-Oct-2026 (B2B) is attached.**
> 📄 DailyReport_B2B_07-10-2026.pdf

The period and segment go in that one slot deliberately: the chat list
shows only this line, and "Daily report is attached" three times in a week
is three identical messages. The order count and the totals are on the
first page of the PDF.

> ### ⚠️ If you ever edit the template, mind the variable count
> Meta refuses the **whole** message when the number of parameters sent
> does not match the template's own count (error #132000) — nothing is
> delivered at all. Adding a `{{2}}` to the body means changing
> `sendDailyReportNow` in `backend/src/services/dailyReportWhatsApp.service.ts`
> to send two. The smoke test asserts the two agree, so it will tell you.

---

## 2. Environment variables

Already set in `backend/.env`. **Still to add in Railway:**

```
WHATSAPP_DAILY_REPORT_TEMPLATE=daily_report_by_admin
DAILY_REPORT_WHATSAPP_SEND_AT=07:00
DAILY_REPORT_WHATSAPP_SEGMENT=B2B,B2C
DAILY_REPORT_WHATSAPP_ENABLED=false
```

- `SEND_AT` is **business time** (`BUSINESS_TZ_OFFSET`, `+05:30`), 24-hour
  `HH:MM`. The report covers **the day before**, so a morning time is
  right — at 07:00 on the 9th you get the 8th's report.
- `SEGMENT` takes `B2B`, `B2C`, or **both as `B2B,B2C`** — which sends
  **two separate messages**, because B2B and B2C are two different reports
  and one PDF cannot be both. The order you write them is the order they
  arrive. Spacing and case don't matter; an unrecognised word is dropped
  and logged rather than quietly becoming B2B. The manual
  View/Print/Save/Share buttons are unchanged and still produce either
  report on demand.
- Leave `ENABLED=false` until step 4 passes.

With `B2B,B2C` the recipient gets both each morning:

> **Daily report for 07-Oct-2026 (B2B) is attached.** 📄
> **Daily report for 07-Oct-2026 (B2C) is attached.** 📄

One failing send does not stop the other — each is independent and each is
logged on its own line, so the morning's log says exactly which went.

`WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ACCESS_TOKEN` are already set on
this deployment and are reused — no new credentials.

---

## 3. Apply the migration on Railway

```bash
node scripts/runMigration.js ../database/migrations/082_app_settings.sql
```

Creates `app_settings`, which holds the recipient. Already applied locally;
it needs running once against Railway.

---

## 4. Save the number and test

1. Open **Super Admin → Reports → Daily Report**.
2. In **WhatsApp Daily Report**, enter the number **with its country code** —
   `+91 98765 43210`. A bare ten digits is refused on purpose: assuming it
   is Indian would send a hotel's turnover to whoever holds that number
   somewhere else.
3. **SAVE NUMBER**. The status line should read
   *"Saved. The scheduled send is switched off on the server…"*
4. Once the template is APPROVED, press **SEND THIS REPORT NOW**. This
   sends the real report through the real template to the real number — the
   whole chain, not a simulation.
5. When it arrives, set `DAILY_REPORT_WHATSAPP_ENABLED=true` and redeploy.
   The status line then reads *"The B2B Daily Report is sent to +91… every
   day at 07:00."*

If the status says something is missing, it names the thing to fix. It
checks in order: server credentials → template → saved number → schedule.

---

## Things that will bite you

**The 24-hour window does not apply.** Templates can be sent to any number
at any time; that restriction is for free-form messages. The recipient does
**not** need to message you first.

**The recipient must have WhatsApp** on that number and must not have
blocked your business number. A number with no WhatsApp account returns
`(#131026) Message undeliverable`.

**Test numbers.** If the WhatsApp Business account is still unverified,
Meta delivers only to numbers on your test-recipient list
(WhatsApp Manager → API Setup). Add the recipient there, or complete
business verification.

**Document limit is 100 MB** — far above any Daily Report. The filename the
recipient sees is the report's own, e.g. `DailyReport_B2B_07-10-2026.pdf`.

---

## What the app can and cannot see

The Super Admin sets **who** the report goes to. The app never holds the
phone number id or the access token: those stay in the server environment,
are read only by `whatsapp.service.ts`, and reach the screen as two
booleans ("the server is / is not configured"). Only Super Admins can read
or change the recipient — every other role gets a 403, which
`smoke_daily_report_whatsapp_routes.ts` asserts for each one.

If no valid number is saved, nothing is sent and the screen says so.

---

## The two test suites

```bash
cd backend
npx ts-node scripts/smoke_daily_report_whatsapp.ts         # 36 assertions
npx ts-node scripts/smoke_daily_report_whatsapp_routes.ts  # 20 assertions
```

The first covers number validation, storage, the refusal to send without a
recipient, that no credential is exposed, and that the template on your
account still matches what the code sends. The second boots the app and
proves every non-Super-Admin role is refused. Neither sends a WhatsApp
message, and both restore the saved recipient when they finish.
