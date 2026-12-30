# One-time sign-in links

Shardwork uses the hosted confirmation and sign-in emails. Both send a link. Leave the site URL set to the project root with a trailing slash. The page reads the session from the redirect, removes the authentication fragment and keeps the session in that tab.

For initial [owner setup](https://kevinhegg.github.io/Shardwork/?owner=1), open the link in Safari on the owner's iPhone. Continue in the newly opened tab. The owner goes directly to registration when no passkey has been registered. If the account check is unavailable, select **Set up Face ID** on the signed-in screen. Choose **Create passkey with Face ID** and confirm on the device. Store the recovery codes offline.

The built-in sender allows two emails per hour across the project. Only request one link. When rate limited, wait an hour from the last sent email before requesting a new one. The client uses local timestamps and any available Retry-After response to pause repeat requests. No email addresses or sign-in links are saved with those timestamps.

If a custom sender is configured later, keep the sign-in link in both templates. The following is optional wording for the magic-link template.

```html
<p>Open this link once to sign in to Shardwork.</p>
<p><a href="{{ .ConfirmationURL }}">Sign in to Shardwork</a></p>
<p>Continue in the tab that opens. Keep this link private. If you did not request it, ignore this message.</p>
```
