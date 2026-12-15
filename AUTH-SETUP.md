# Supabase Auth and Resend

The public site is https://relioclips.com. Supabase Auth sends transactional email through Resend SMTP. Keep the Supabase Site URL at `https://relioclips.com/login` for clients without a redirect. Keep existing sign-in, signup and password recovery redirects. In [URL Configuration](https://supabase.com/dashboard/project/isdplhahgggundbohmlr/auth/url-configuration) allow these exact production destinations as well.

```text
https://relioclips.com/app/
https://relioclips.com/app/create
https://relioclips.com/app/live/new
https://relioclips.com/app/?from=phone
https://relioclips.com/app/create?from=phone
https://relioclips.com/app/live/new?from=phone
https://relioclips.com/pricing?plan=tier1
https://relioclips.com/pricing?plan=creator
https://relioclips.com/pricing?plan=studio
```

The older phone URL remains valid for links already sent. Supabase falls back to the Site URL for a destination outside the allowlist. Add local test origins separately.

## Rollout

1. Apply [the export and funnel migration](../supabase/migrations/202612150001_exports_and_funnel.sql) and then [the analysis quote migration](../supabase/migrations/202612150002_analysis_quote.sql) after the earlier migrations. Verify [event permissions and 4K history](../supabase/tests/exports_and_funnel_test.sql) and [minute estimates](../supabase/tests/analysis_quote_test.sql) on a disposable database. Confirm that PostgREST exposes `my_analysis_quote` to signed-in users before switching the site over. The quote reads the cost and remaining balance together. Only the analysis gateway reserves minutes.
2. Update both the **body and subject** in the [Supabase email templates](https://supabase.com/dashboard/project/isdplhahgggundbohmlr/auth/templates). For Confirm signup use [confirm-signup.html](../supabase/email-templates/confirm-signup.html) and [its one-line subject](../supabase/email-templates/confirm-signup.subject.txt). For Magic Link use [magic-link.html](../supabase/email-templates/magic-link.html) and [its one-line subject](../supabase/email-templates/magic-link.subject.txt). Preserve the Go template conditions and `{{ .ConfirmationURL }}`. New accounts get the first template, returning accounts the second. The ordinary confirmation and account-deletion code branches must keep working. Keep email link rewriting and click tracking off for authentication mail.
3. In Resend, register `https://relioclips.com/api/resend` for [email.delivered](https://resend.com/docs/webhooks/emails/delivered) on Relio’s sending domain. Set the endpoint signing secret as `RESEND_WEBHOOK_SECRET` (the `whsec_` value) in Vercel production alongside the existing server-only `SUPABASE_SERVICE_ROLE_KEY`. Deploy the site and API together. No Resend API key is needed by the site.
4. Verify with a test address for each workflow and both account states. The subject must be exactly `Open Relio for videos` or `Open Relio for live streams`. Open the fresh link on a computer and check the file picker or the stream form. Verify one delivery in the database even if the notification is retried. A normal signup or delete-account code should produce no handoff event.

## Reading the counts

Run [the read-only report](../supabase/rollout/funnel.sql) in the Supabase SQL editor for the last 30 days. First analyses and exports include people who started directly on a computer. Dividing those totals by deliveries would overstate what can be inferred about the phone handoff.

- `demo_started` and `demo_finished` can include autoplay. `demo_engaged` counts an intentional action once per home page. `sample_opened`, `sample_edited` and `sample_exported` report the chosen example without its text.
- `demo_email_sent` means Supabase accepted the OTP request. `demo_email_delivered` means a [signed Resend event](https://resend.com/docs/webhooks/verify-webhooks-requests) confirmed the recipient’s mail server accepted the message. Inbox placement and reading are unknown. The webhook only stores a digest of a random Resend message ID for deduplication. No addresses, message bodies or sign-in links are stored in analytics.
- `handoff_arrived` indicates an authenticated visit to a marked link on a supported computer. `first_analysis_started` and `first_export` count once per account across video and live workflows. A live session start and a successful live download count respectively. Existing usage and export records seed the flags where available. Deleting the account also deletes its flags.
- These are aggregate counts. There is no cross-device user identifier in the event stream. Browser events respect the live-domain and `?notrack` gates. Server delivery notifications are independent of browser telemetry.

Run `node --test UI/api/_resend.test.js UI/analytics-check.js` offline to check the signature, retry, privacy and counting logic.
