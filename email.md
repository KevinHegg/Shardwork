# Sign-in email

Use this copy in both the initial confirmation and magic link templates. Verify the URL and the code together in a test mailbox.

```text
Sign in to Shardwork

Enter this one-time code in the tab where you requested it.

{{ .Token }}

Or open this sign-in link.

{{ .ConfirmationURL }}

If you did not request this message, ignore it. Never share your code.
```
