# One-time email codes

Use the same code-only template for Confirm signup and Magic link. Supabase verifies the code as type `email` in the requesting tab. A security scanner opening a message cannot redeem a link. Keep the code private. Check institutional quarantine if the email never arrives.

For [owner setup](https://kevinhegg.github.io/Shardwork/?owner=1), enter the code in Safari, register the passkey and store the recovery codes offline.

The beta uses Resend through Supabase Auth’s custom SMTP settings. Supabase Auth enforces its own hourly quota in addition to Resend’s daily and monthly limits. The built-in fallback sender is restricted to project team members and allows two emails per hour across the project. Shardwork pauses repeated requests for one minute and honors longer Retry-After responses up to one day. It stores only timing information with this pause. A change of email provider requires no client configuration.

## Configure or move the sender

1. Verify an approved sending subdomain in [Resend](https://resend.com/supabase). Use the exact DNS records shown for that domain. The beta uses a DKIM TXT record and two CNAME records for sending. Other domains may require MX and SPF records instead. Check DMARC alignment and the inherited policy. Preserve existing website records and inbound mail routing. Leave open and click tracking off for privacy.
2. Connect only the Shardwork project. Use the native integration or supply a domain-restricted sending key as the SMTP password in Supabase Auth. Use `smtp.resend.com`, TLS on port `465`, username `resend`, the verified sender address and the display name Shardwork. Never copy the key into client files, logs or chat.
3. Review [Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits) when activating SMTP. Keep the one-minute resend interval. Check provider usage separately because the project hourly cap does not enforce daily or monthly quotas.
4. Check both confirmation and returning sign-in with authorized test recipients. Verify the From address, SPF, DKIM and DMARC results in the delivered mail. Confirm that each code works once and the verified owner reaches passkey setup. If delivery fails, revert to the built-in sender for team testing and pause wider sign-ups until it is fixed.

When moving to a new email domain, verify it first. Create a sending-only key scoped to the new domain. Update the sender address and SMTP password together and test both email flows before retiring the old credential. Keep the Pages URL and authentication redirects unchanged if only the email domain is moving.

Set the subject to “Your Shardwork sign-in code” and use this body in both templates.

```html
<h2>Your Shardwork sign-in code</h2>
<p>Enter this code in the Shardwork tab where you requested it.</p>
<p style="font-size:30px;letter-spacing:4px"><strong>{{ .Token }}</strong></p>
<p>Keep this code private. Never put it in a chat. If you did not request it, ignore this message.</p>
```
