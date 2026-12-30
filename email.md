# One-time sign-in links

Shardwork uses the hosted confirmation and sign-in emails. Both send a link. Leave the site URL set to the project root with a trailing slash. The page reads the session from the redirect, removes the authentication fragment and keeps the session in that tab.

For initial [owner setup](https://kevinhegg.github.io/Shardwork/?owner=1), open the link in Safari on the owner's iPhone. Continue in the newly opened tab. The owner goes directly to registration when no passkey has been registered. If the account check is unavailable, select **Set up Face ID** on the signed-in screen. Choose **Create passkey with Face ID** and confirm on the device. Store the recovery codes offline.

The beta uses Resend through Supabase Auth’s custom SMTP settings. Supabase Auth enforces its own hourly quota in addition to Resend’s daily and monthly limits. The built-in fallback sender is restricted to project team members and allows two emails per hour across the project. Shardwork pauses repeated requests for one minute and honors longer Retry-After responses up to one day. It stores only timing information with this pause. A change of email provider requires no client configuration.

## Configure or move the sender

1. Verify an approved sending subdomain in [Resend](https://resend.com/supabase). Use the exact DNS records shown for that domain. The beta uses a DKIM TXT record and two CNAME records for sending. Other domains may require MX and SPF records instead. Check DMARC alignment and the inherited policy. Preserve existing website records and inbound mail routing. Leave open and click tracking off so one-time links stay intact.
2. Connect only the Shardwork project. Use the native integration or supply a domain-restricted sending key as the SMTP password in Supabase Auth. Use `smtp.resend.com`, TLS on port `465`, username `resend`, the verified sender address and the display name Shardwork. Never copy the key into client files, logs or chat.
3. Review [Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits) when activating SMTP. Keep the one-minute resend interval. Check provider usage separately because the project hourly cap does not enforce daily or monthly quotas.
4. Check both confirmation and returning sign-in with authorized test recipients. Verify the From address, SPF, DKIM and DMARC results in the delivered mail. Confirm that each link opens the approved Pages URL and the verified owner reaches passkey setup. If delivery fails, revert to the built-in sender for team testing and pause wider sign-ups until it is fixed.

When moving to a new email domain, verify it first. Create a sending-only key scoped to the new domain. Update the sender address and SMTP password together and test both email flows before retiring the old credential. Keep the Pages URL and authentication redirects unchanged if only the email domain is moving.

Keep the sign-in link in both templates. The following is optional wording for the magic-link template.

```html
<p>Open this link once to sign in to Shardwork.</p>
<p><a href="{{ .ConfirmationURL }}">Sign in to Shardwork</a></p>
<p>Continue in the tab that opens. Keep this link private. If you did not request it, ignore this message.</p>
```
