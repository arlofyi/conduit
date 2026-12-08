# Conduit auth.md

How an agent or a command-line client gets credentials for the services described on this site.

## Who this is for

An agent acting for a person who uses Conduit Code. There is no way for an agent to register by itself: every credential is approved by a signed-in person in a browser.

## What needs sign-in and what does not

| Thing | Sign-in |
| --- | --- |
| This website, its docs, `llms.txt` | None. Everything is public. |
| Conduit, the desktop app | None. It has no account. |
| Conduit Code, the command-line agent | None for the program itself. |
| Conduit Cloud, the hosted model service behind Conduit Code | Required. Described below. |

## Conduit Cloud

- Service: `https://cloud.conduitcode.dev`
- Method: OAuth 2.0 Device Authorization Grant ([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628))
- Credential: a bearer access token, plus a refresh token

Conduit Cloud does not publish OAuth discovery metadata yet. The endpoints below are the source of truth until it does.

### The normal way

Run this and let the person approve it:

```sh
conduit login
```

It performs the steps below and stores the tokens. Prefer it to calling the endpoints yourself.

### Step 1: ask for a code

```http
POST https://cloud.conduitcode.dev/auth/device/code
Content-Type: application/json

{"client_name": "My agent"}
```

`client_name` is optional and is the name the person sees in their device list. The body may also be form-encoded.

```json
{
  "device_code": "...",
  "user_code": "...",
  "verification_uri": "https://cloud.conduitcode.dev/device",
  "verification_uri_complete": "https://cloud.conduitcode.dev/device?code=...",
  "expires_in": 600,
  "interval": 5
}
```

### Step 2: the person approves

Show the person `verification_uri_complete`, or `verification_uri` and `user_code`. They sign in and approve. An agent must not open that page and approve for them.

### Step 3: poll for the token

```http
POST https://cloud.conduitcode.dev/auth/device/token
Content-Type: application/json

{"device_code": "..."}
```

Poll no faster than `interval` seconds. Until approval the answer is HTTP 400 with one of:

| `error` | Meaning |
| --- | --- |
| `authorization_pending` | Not approved yet. Keep polling. |
| `slow_down` | Polled too soon. Wait longer. |
| `access_denied` | The person refused. Stop. |
| `expired_token` | Ten minutes passed. Start again from step 1. |
| `invalid_grant` | Unknown code, or one already used. Start again. |

On approval:

```json
{ "access_token": "...", "token_type": "bearer", "expires_in": 3600, "refresh_token": "..." }
```

A device code yields a token exactly once.

### Using the credential

```http
Authorization: Bearer <access_token>
```

The API is under `https://cloud.conduitcode.dev/v1/`. HTTP 401 with code `token_expired` means refresh.

### Refresh

```http
POST https://cloud.conduitcode.dev/auth/token
Content-Type: application/json

{"grant_type": "refresh_token", "refresh_token": "..."}
```

The answer has the same shape as step 3 and carries a new refresh token. Store it and discard the old one: presenting a replaced refresh token after a short grace period revokes the grant. A device that has not refreshed for 30 days must sign in again.

### Sign out

```http
POST https://cloud.conduitcode.dev/auth/revoke
Content-Type: application/json

{"token": "<access or refresh token>"}
```

Answers HTTP 200 whether or not the token was known ([RFC 7009](https://www.rfc-editor.org/rfc/rfc7009)). `conduit logout` does this.

## Rules for agents

1. Never ask the person for a password, and never type one.
2. Never approve a code yourself. Approval is the person's decision.
3. Keep tokens out of logs, commits and messages.
4. Do not create accounts or start a subscription for someone.
