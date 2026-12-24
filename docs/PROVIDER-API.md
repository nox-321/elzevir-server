# Provider API: sending a book

One route lets an external program (a script, a scheduled task, another application) add books to an account's library. Code that runs inside the server does not need it: see [`MODULES.md`](MODULES.md).

```
POST /provider/v1/books
Authorization: Bearer <token>
Content-Type: multipart/form-data; boundary=…
```

It adds **one** EPUB or CBZ to the library of the account the token belongs to. The import is the same as from the website: metadata is read and cleaned up, the cover is extracted, and duplicates are recognized by fingerprint.

## Example

```bash
curl --fail-with-body -X POST https://elzevir.example.com/provider/v1/books \
  -H "Authorization: Bearer $ELZEVIR_TOKEN" \
  -F "file=@Le Phare éteint.epub"
```

```json
{ "status": "added", "id": 42 }
```

## Token

- Each account creates and revokes its own tokens in **Settings → Sending books → Upload tokens**. A token is shown **only once**: the server keeps its SHA-256 fingerprint.
- Format: `elz_` followed by 43 characters (32 random bytes in base64url).
- It only opens this route. It cannot read, change or delete anything.
- 10 tokens at most per account, each with a name, a creation date and a last use date. Use one per program, so that you can revoke them separately.
- Revoking a token takes effect at once, even for a book being sent. Deleting the account deletes its tokens. While the account has a temporary password, they are refused.
- Send it in the `Authorization` header, never in the address. The server does not write it to its logs.

A provider never needs the account's password.

## Conditions

- **HTTPS is required** (or `X-Forwarded-Proto: https` from a trusted proxy, see `TRUST_PROXY`), unless `OPDS_ALLOW_HTTP=true`.
- **Not callable from a web page**: a request with an `Origin` header is refused, and no CORS header is sent.
- Authentication is checked **before** the body is read.

## Body

`multipart/form-data` with **exactly one** file part.

| Field | Required | Contents |
|---|---|---|
| `file` | yes | the book. Its file name (UTF-8) ends in `.epub` or `.cbz`; it is used as the title if the book has none |

Other text fields are ignored, up to 50 fields of 64 KB each. The type is checked from the **contents**; the part's own `Content-Type` is ignored.

## Limits

| Limit | Value |
|---|---|
| EPUB size | 100 MB |
| CBZ size | 300 MB |
| Time to send a book | 1 hour; dropped after 1 to 2 minutes of silence |
| Books sent, per account | 300 per 15 minutes, refused ones included |
| Failed authentications | 10 per address per 15 minutes |

These failures are counted separately: a misconfigured program does not lock anyone out of the website. A request without an `Authorization` header gets a `401` but is not counted.

Your reverse proxy may have stricter limits. Behind Traefik, raise `respondingTimeouts.readTimeout` ([`DEPLOY.md`](DEPLOY.md#envoi-de-gros-fichiers), in French); behind nginx, `client_max_body_size` ([`INSTALL.md`](INSTALL.md#2-https)).

## Responses

All in JSON unless stated otherwise, with `Cache-Control: no-store`. **Rely on the HTTP status and the `status` field**, never on the text of `error`, which is translated into the account's language.

| Code | Body | Meaning | Try again? |
|---|---|---|---|
| 201 | `{"status":"added","id":42}` | added to the library | — |
| 200 | `{"status":"present","id":42}` | the account already has it, possibly in its trash; nothing changed | no |
| 409 | `{"status":"removed","error":"…"}` | the account deleted it for good; it is not put back | no |
| 400 | `{"error":"…"}` | no file, several files, truncated or unreadable form | once fixed |
| 401 | `{"error":"…"}` with `WWW-Authenticate: Bearer` | token missing, unknown or revoked | no |
| 403 | `{"error":"…"}` | plain HTTP, `Origin` header, or temporary password | no |
| 408 | empty | too slow or interrupted | yes |
| 413 | `{"error":"…"}` | file too large | no |
| 415 | `{"error":"…"}` | extension other than `.epub` or `.cbz` | no |
| 422 | `{"error":"…"}` | invalid contents (unreadable EPUB or CBZ, or a renamed CBR) | no |
| 429 | `{"error":"…"}` with `Retry-After` (seconds) | too many books sent, or too many failures | after the delay |
| 500 | `{"error":"…"}` | server error | yes, later |

A response may contain fields not listed here: ignore them.

- **Sending the same file again is safe**: the second time answers `present`. After a lost connection, just send it again, without checking anything first.
- There is no partial resume: an interrupted upload starts over.
- If another account already has the file, the answer is `added` and reveals nothing about that account.
- With one common library (`LIBRARY_MODE=shared`), a book deleted for everyone answers `removed`.
- `id` identifies the book in this account's library (`/books/42` on the website).

## Stability

Under `/v1`, fields may be added to the responses, and optional fields to the request. Any incompatible change will use `/v2`.
