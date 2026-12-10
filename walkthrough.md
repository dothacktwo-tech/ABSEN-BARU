# Security Summary

**Reviewed Files**: 14
**Issues Resolved**: 5

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Missing Login & Device Rate Limiting | `server/routes/api.ts`, `server/routes/rfid.ts` | 327, 1697 | Authentication routes (`/api/auth/login`, `/api/auth/student-login`, `/api/auth/setup`), student password change, and RFID hardware token taps had no request rate limiting, enabling unlimited password or token guessing. | High | Fixed | Added a memory-bounded sliding-window rate limiter in `server/security.ts` that blocks repeated failed attempts with HTTP `429` and a `Retry-After` header, resetting automatically on valid sign-in. |
| Overly Broad Student Password Reset | `server/routes/api.ts` | 1786 | The `PUT /api/students/:id` route allowed Guru Piket accounts to submit `reset_password: true`, letting non-admin staff reset student portal passwords. | High | Fixed | Restricted student username edits, password updates, and password resets strictly to `req.user.role === 'admin'`. |
| Sessions Persisted After Password Change | `server/auth.ts` | 126, 148 | Signed session tokens stayed valid for up to 12 hours even after an account password was changed or reset. | High | Fixed | Embedded a password-version fingerprint (`pv`) derived from `password_hash` inside every signed token and verified it on every request so old sessions are revoked immediately when a password changes or is reset. |
| Missing HTTP Security Headers | `server.ts` | 47, 49 | Express sent the default `X-Powered-By` fingerprint header and omitted standard browser protection headers on responses. | Medium | Fixed | Disabled `X-Powered-By` and mounted `securityHeadersMiddleware` setting `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `X-DNS-Prefetch-Control: off`. |
| Sensitive Response Caching & Last-Admin Demotion | `server/routes/api.ts` | 1418, 1511 | Sensitive account, student, and device-token endpoints lacked `Cache-Control: no-store`, and an admin edit could demote the last remaining Administrator account. | Medium | Fixed | Added `Cache-Control: no-store` on all credential, user, student, and device-token routes, and added a guard blocking demotion of the final Administrator account. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Password Storage | `server/crypto.ts`, `server/routes/api.ts` | Staff and student passwords are salted and hashed with `scrypt` (`crypto.scryptSync`) and compared with constant-time `crypto.timingSafeEqual`; plaintext passwords are never stored or returned in API responses. |
| Database Queries | `server/db.ts`, `server/routes/api.ts`, `server/routes/rfid.ts` | All SQLite queries use parameterized prepared statements (`?` placeholders) so user input cannot alter SQL syntax. |
| Role & Session Access Control | `server/auth.ts`, `server.ts` | Bearer tokens use HMAC-SHA256 with constant-time verification; `requireAuth` rejects student tokens from staff routes, `requireAdmin` protects administrative actions, and WebSocket `/ws` handshakes validate signed staff tokens before accepting connections. |
| Token Storage & XSS Safety | `src/lib/api.ts`, `src/components/*` | Session tokens are kept in JavaScript memory (never saved to `localStorage`); React JSX renders all dynamic text safely without raw HTML injection. |
| Dependency Security | `package.json`, `bun.lock` | Ran `bun audit` across all 262 installed packages with 0 reported vulnerabilities. |

## PoC Verification

### Brute-Force Login & Token Guessing

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Brute-Force Rate Limiting |
| Impact | High |
| Affected File | `server/routes/api.ts:327` |
| Test Scenario | Sending 16 consecutive invalid `POST /api/auth/student-login` requests with wrong passwords from the same client IP and login identifier |

#### How It Was Fixed
Added a bounded in-memory sliding-window rate limiter in `server/security.ts` and enforced it on `/api/auth/login`, `/api/auth/student-login`, `/api/auth/setup`, `/api/student/password`, and invalid device token attempts on `/api/rfid/tap`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | 16 failed `POST /api/auth/student-login` requests arrive at `server/routes/api.ts:311` | Requests enter the student login handler |
| 2 | `checkRateLimit('student-login', rlKey, 15, 10 * 60 * 1000)` runs at `server/routes/api.ts:327` | Attempts 1–15 fail with `401`; attempt 16 exceeds the 15-attempt window |
| 3 | Handler sets `Retry-After` and returns `429` at `server/routes/api.ts:329-333` before querying SQLite | **Handled Safely** |

#### Conclusion
**Fix Verified** - Repeated password-guessing attempts are throttled automatically with HTTP `429` before reaching password verification.

### Non-Admin Attempt to Reset Student Password

#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Role Privilege Boundary |
| Impact | High |
| Affected File | `server/routes/api.ts:1786` |
| Test Scenario | Authenticated Guru Piket sends `PUT /api/students/:id` with `{ reset_password: true, password: "NewPassword!9" }` |

#### How It Was Fixed
Bound `username`, `password`, and `reset_password` updates strictly to `const isAdmin = req.user?.role === 'admin'`, ignoring any credential fields supplied by Guru Piket requests.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Guru Piket token passes `requireRoles('admin', 'piket')` at `server/routes/api.ts:1775` | Request enters the student update handler |
| 2 | `isAdmin` evaluates to `false` at `server/routes/api.ts:1785-1787`, forcing `resetPassword = false`, `rawPassword = ''`, and preserving `existingStudent.username` at line 1805 | Privileged credential fields are ignored |
| 3 | Password update branches at `server/routes/api.ts:1844-1856` are skipped | **Handled Safely** |

#### Conclusion
**Fix Verified** - Guru Piket can continue updating RFID cards and attendance data, while only Administrators can modify or reset student login credentials.

### Stolen Session Reuse After Password Reset

#### Summary
| Field | Value |
|---|---|
| Issue Type | Session Persistence After Credential Change |
| Impact | High |
| Affected File | `server/auth.ts:126` |
| Test Scenario | A student logs in, obtains a valid Bearer token, then the Administrator changes or resets that student's password and the previous token is replayed on `GET /api/student/dashboard` |

#### How It Was Fixed
Included a 12-character SHA-256 fingerprint (`pv`) of the current `password_hash` inside every signed token and verified it against the live database record on every authenticated request.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Student logs in and receives a token signed with `pv` matching the previous `password_hash` (`server/auth.ts:55,66`) | Session token issued |
| 2 | Admin updates or resets `password_hash` in SQLite (`server/routes/api.ts:1844-1856`) | Stored `password_hash` changes |
| 3 | Replayed token hits `verifySessionToken` at `server/auth.ts:126` where `parsed.pv !== computePasswordVersion(stu.password_hash)` returns `null` | Request rejected with `401` (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Changing or resetting a password immediately invalidates all previously issued sessions for that account.
