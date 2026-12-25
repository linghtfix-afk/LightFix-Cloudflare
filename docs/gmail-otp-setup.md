# Gmail OTP setup (workers.dev)

The Worker OAuth callback URI is:

`https://lightfix.service-fix.workers.dev/api/admin/auth/gmail/callback`

## Cloudflare Worker settings

In the `lightfix` Worker production environment, set:

- Secret `GMAIL_CLIENT_ID`: OAuth client ID from Google Cloud.
- Secret `GMAIL_CLIENT_SECRET`: OAuth client secret.
- Secret `GMAIL_TOKEN_KEY`: a random value of at least 32 characters. The Worker derives an AES-GCM key from it with SHA-256 and uses that to encrypt the Gmail refresh token in D1.
- Variable `GMAIL_SENDER`: the Gmail address that authorizes and sends OTP, such as `linghtfix@gmail.com`.

Keep these values in Production. Preview deployments need separate values and a separate Gmail connection.

## Database and connection

1. Apply the additive D1 schema migration with `npm run db:remote` before making the new Worker code live.
2. Before Gmail is connected, use the existing password and Authenticator login to access Admin.
3. Open Admin → LINE notifications / OTP email, choose “Connect Gmail sender,” and authorize the sender account.
4. Confirm Gmail shows as connected, then test login OTP with a staff account that has a unique email address.

The OAuth client must include the callback URI above and the `gmail.send` scope. The sender account must be allowed by the Google OAuth consent screen. Google OAuth apps in Testing issue refresh tokens that expire after seven days, so move the consent app to a suitable production state before relying on this for real use.

## Staff email addresses

New technician and admin registration requests require a unique email address for OTP delivery. An admin must add an email to each existing account before that person can use email OTP. Once Gmail is connected, login prefers password plus emailed OTP. Password plus Authenticator remains available as a recovery path for accounts that already have Authenticator enabled.

## Limitations and recovery

- Gmail account and API sending limits apply.
- If `GMAIL_TOKEN_KEY` is lost or changed, the encrypted D1 token can no longer be read; connect Gmail again after rotating the key.
- Keep the three secret values out of source control, browser code, and chat.
