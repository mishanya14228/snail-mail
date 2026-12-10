# Setting up Google sign-in for Snail

Snail signs in to Google accounts with **your own** OAuth client, so no third party sits between
you and your mail. You create the client once in Google Cloud (about 10 minutes) and paste its
ID and secret into Snail.

Snail asks Google for these permissions:

| Scope | Used for |
|---|---|
| `https://mail.google.com/` | Reading, triaging and sending mail over IMAP and SMTP |
| `https://www.googleapis.com/auth/calendar` | Reading and editing your calendars |
| `openid`, `email`, `profile` | Knowing which account signed in |

Tokens stay on your Mac: the refresh token goes into the macOS Keychain (or Snail's private
secrets file in development builds), and nothing is sent anywhere except Google.

## 1. Create or pick a project

1. Open <https://console.cloud.google.com/> and sign in.
   - **Google Workspace:** sign in with an account of the organization whose mail you will read.
     This lets you make the app *Internal* (step 3), which avoids weekly re-sign-ins.
2. In the project picker at the top, choose **New project**, name it (for example "Snail") and create
   it. Make sure the new project is selected.

## 2. Enable the APIs

Open **APIs & Services → Library** and enable:

- **Google Calendar API** (required).
- **Gmail API** (recommended; Snail reads mail over IMAP, but enabling it does no harm and avoids
  surprises with workspace policies).

## 3. Configure the Google Auth Platform

Open **Google Auth Platform** (search for it in the console's search bar, or go through
**APIs & Services → OAuth consent screen**). If it shows **Get started**, click it and fill in:

- **App information:** app name "Snail" and your email as the support email.
- **Audience:**
  - **Internal** if it is offered (Google Workspace). Only people in your organization can sign
    in, and sign-ins do not expire after 7 days. Choose this whenever you can.
  - **External** otherwise (personal Gmail accounts). The app starts in *Testing*.
- **Contact information:** your email.
- Accept the policy and click **Create**.

If you chose **External**:

1. Open **Audience** and, under **Test users**, add every Google address you will use in Snail.
2. Expect to sign in again about **once a week**. Google expires refresh tokens of apps in
   *Testing* after 7 days when they use the Gmail scope. Snail marks the account
   "Needs sign-in" and one click on **Sign in again** fixes it. Publishing the app to
   *In production* would remove the limit, but Google then requires a verification and security
   review for the Gmail scope, which is not practical for a personal app.

Adding scopes under **Data Access** is optional: Snail asks for them at sign-in.

## 4. Create the desktop client

1. Open **Google Auth Platform → Clients** and click **Create client**.
2. **Application type:** *Desktop app*. Name: "Snail on my Mac".
3. Click **Create**. Google shows the **Client ID** (ends in `.apps.googleusercontent.com`) and the
   **Client secret**. Copy both now: the secret may only be shown in full once (you can add a new
   secret later from the client's page).

A desktop client secret is not really secret (Google says as much for installed apps). Snail also
uses PKCE and a loopback redirect on `127.0.0.1`, which is what keeps the sign-in safe.

## 5. Add the client and sign in

1. In Snail open **Settings → Accounts → Add account → Google**.
2. Paste the client ID and client secret and save.
3. Click **Sign in with Google**. Your browser opens Google's consent page:
   - With an External app in Testing, Google warns that it "hasn't verified this app". Click
     **Continue** (it is your own app).
   - Allow all requested permissions, including mail and calendar.
4. The browser tab says you can return to Snail, and the account appears and starts syncing.

Repeat step 5.3 for each Google account. One client works for every account; accounts from a
different Workspace organization may need their own client if their admin restricts third-party
apps.

## Troubleshooting

| What you see | What to do |
|---|---|
| `Error 403: access_denied` in the browser | External app: add the address under **Audience → Test users**. Workspace: an admin may have to allow the app under *Security → API controls*. |
| `Error 400: redirect_uri_mismatch` | The client is not a *Desktop app*. Create a new client of type Desktop app. |
| `invalid_client` | The client ID or secret was pasted incompletely. Paste both again in Settings. |
| The account turns "Needs sign-in" after a week | Expected for External apps in Testing. Click **Sign in again**. |
| IMAP login fails with "IMAP access is disabled" | Workspace admins can turn off IMAP for the organization (*Apps → Gmail → End User Access*). |
| Signed in with the wrong Google account | Remove the account in Settings and sign in again, choosing the right account in the browser. |

To revoke Snail's access entirely, remove the account in Snail and then remove "Snail" at
<https://myaccount.google.com/permissions>.
