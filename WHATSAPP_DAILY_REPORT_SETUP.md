# WhatsApp Daily Report — Meta setup

Everything in the app and on the server is built. What remains is the Meta
template (yours to submit) and four environment variables.

Read this in order. Steps 1–3 are one-time; step 4 is where you confirm it
works before switching the schedule on.

---

## 1. Create the template in Meta Business Manager

**WhatsApp Manager → Message templates → Create template**

| Field | Value |
|---|---|
| **Name** | `daily_report_pdf` (lowercase, underscores — Meta's rule) |
| **Category** | **Utility** |
| **Language** | **English (US)** — see the warning below |
| **Header** | **Media → Document** |
| **Body** | the text below, with four variables |
| **Footer** | optional, e.g. `Swachham · automated daily report` |
| **Buttons** | none |

> ### ⚠️ The language must be English (US)
> Your server sends `en_US` (`WHATSAPP_TEMPLATE_LANG` in `backend/.env`).
> A template approved under plain **English** (`en`) is a *different*
> template to Meta, and every send fails with
> `template name does not exist in the translation`.
> Either pick **English (US)** here, or change `WHATSAPP_TEMPLATE_LANG` to
> match what you picked. Do not leave them different.

### Body text — paste exactly

```
Swachham Daily Report

Report: {{1}}
Period: {{2}}
Orders: {{3}}
Total (incl. GST): Rs. {{4}}

The full report is attached as a PDF.
```

### Sample values — Meta requires these to approve

| Variable | Meaning | Sample to enter |
|---|---|---|
| `{{1}}` | report type | `B2B` |
| `{{2}}` | the period covered | `2026-10-07` |
| `{{3}}` | how many orders | `116` |
| `{{4}}` | total including tax, whole rupees | `1,93,231` |

For the **header sample**, Meta asks you to upload an example document.
Upload any small PDF — a report you generate from
**Reports → Daily Report → Generate** is ideal, because it is exactly the
kind of file that will be sent.

### The parameter order is a contract

The server fills `{{1}}`–`{{4}}` in that order
(`dailyReportWhatsApp.service.ts`, documented on
`WHATSAPP_DAILY_REPORT_TEMPLATE` in `backend/src/config/env.ts`). You may
reword the sentences around the variables freely — "Orders:" can become
"Number of orders:" — but **do not reorder or remove the variables**
without changing the server to match, or the figures land under the wrong
labels.

Approval for a Utility template is usually minutes to a few hours.

---

## 2. Set four environment variables

In Railway (and `backend/.env` locally):

```
WHATSAPP_DAILY_REPORT_TEMPLATE=daily_report_pdf
DAILY_REPORT_WHATSAPP_SEND_AT=07:00
DAILY_REPORT_WHATSAPP_SEGMENT=B2B
DAILY_REPORT_WHATSAPP_ENABLED=false
```

- `SEND_AT` is **business time** (`BUSINESS_TZ_OFFSET`, currently `+05:30`),
  in 24-hour `HH:MM`. The report covers **the day before**, so a morning
  time is right — at 07:00 on the 9th you get the 8th's report.
- `SEGMENT` is `B2B` or `B2C`. One segment, because one template describes
  one report. The manual View/Print/Save/Share buttons are unchanged and
  still produce either.
- Leave `ENABLED=false` until step 4 passes.

Nothing else is needed: `WHATSAPP_PHONE_NUMBER_ID` and
`WHATSAPP_ACCESS_TOKEN` are already set on this deployment and are reused.

---

## 3. Apply the migration

```bash
node scripts/runMigration.js ../database/migrations/082_app_settings.sql
```

Creates `app_settings`, which holds the recipient. Already applied locally;
it needs running once against Railway.

---

## 4. Save the number and test

1. Open **Super Admin → Reports → Daily Report**.
2. In **WhatsApp Daily Report**, enter the number **with its country code** —
   `+91 98765 43210`. A bare ten digits is refused on purpose.
3. **SAVE NUMBER**. The status line should read:
   *"Saved. The scheduled send is switched off on the server…"*
4. Press **SEND THIS REPORT NOW**. This sends the real report, through the
   real template, to the real number — the whole chain.
5. When that arrives, set `DAILY_REPORT_WHATSAPP_ENABLED=true` and redeploy.
   The status line then reads *"The B2B Daily Report is sent to +91… every
   day at 07:00."*

If the status says something is missing, it names the thing to fix. The
order it checks in is: server credentials → template → saved number →
schedule switch.

---

## Things that will bite you

**The 24-hour window does not apply.** Templates can be sent to any number
at any time; that restriction is for free-form messages. You do **not** need
the recipient to message you first.

**The recipient must have WhatsApp** on that number, and must not have
blocked your business number. A number with no WhatsApp account returns
`(#131026) Message undeliverable`.

**Test numbers.** If your WhatsApp Business account is still unverified,
Meta only delivers to numbers on your test-recipient list
(WhatsApp Manager → API Setup). Add the recipient there, or complete
business verification.

**Document limit is 100 MB** — far above any Daily Report, so not a concern.
The filename the recipient sees is the report's own
(`DailyReport_B2B_07-10-2026.pdf`).

**Checking what is approved:**

```bash
npm run whatsapp:templates
```

Lists every template on the account with its name, language and status —
the quickest way to confirm the name and language you actually got.

---

## What the app can and cannot see

The Super Admin can set **who** the report goes to. The app never holds the
phone number id or the access token: those stay in the server environment,
are read only by `whatsapp.service.ts`, and reach the screen as two
booleans ("the server is / is not configured"). Only Super Admins can read
or change the recipient — every other role gets a 403, which
`smoke_daily_report_whatsapp_routes.ts` asserts for each one.

If no valid number is saved, nothing is sent and the screen says so.
