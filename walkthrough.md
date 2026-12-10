# Security Summary

**Reviewed Files**: 20
**Issues Resolved**: 11

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Missing Login & Device Rate Limiting (Server Mode) | `server/routes/api.ts`, `server/routes/rfid.ts` | 327, 1697 | Authentication routes (`/api/auth/login`, `/api/auth/student-login`, `/api/auth/setup`), student password change, and RFID hardware token taps had no request rate limiting, enabling unlimited password or token guessing. | High | Fixed | Added a memory-bounded sliding-window rate limiter in `server/security.ts` that blocks repeated failed attempts with HTTP `429` and a `Retry-After` header, resetting automatically on valid sign-in. |
| Missing Login & Recovery Rate Limiting (Static Supabase Mode) | `src/lib/supabaseService.ts` | 236, 904, 960, 3752 | Staff login, student login, and student password recovery requests in direct Supabase mode had no throttling against repeated guessing or request flooding. | High | Fixed | Added a memory-bounded sliding-window rate limiter (`checkClientRateLimit` / `resetClientRateLimit`) enforcing strict per-account attempt limits on staff login, student login, and password recovery requests, returning HTTP `429` when exceeded and resetting on successful login. |
| PostgREST Filter Metacharacter Injection | `src/lib/supabaseService.ts` | 278, 282, 904, 960 | Login identifiers and search keywords interpolated into Supabase `.or(...)` filter strings could contain PostgREST syntax characters (such as quotes, commas, or parentheses) that alter filter clauses. | High | Fixed | Strengthened `sanitizeSearchTerm` and added `sanitizeLoginIdentifier` to strip filter syntax characters, bound identifier lengths, and wrap login identifiers in quoted PostgREST filter values. |
| Overly Broad Student Password Reset | `server/routes/api.ts` | 1786 | The `PUT /api/students/:id` route allowed Guru Piket accounts to submit `reset_password: true`, letting non-admin staff reset student portal passwords. | High | Fixed | Restricted student username edits, password updates, and password resets strictly to `req.user.role === 'admin'`. |
| Sessions Persisted After Password Change | `server/auth.ts` | 126, 148 | Signed session tokens stayed valid for up to 12 hours even after an account password was changed or reset. | High | Fixed | Embedded a password-version fingerprint (`pv`) derived from `password_hash` inside every signed token and verified it on every request so old sessions are revoked immediately when a password changes or is reset. |
| CSV Spreadsheet Formula Injection (Static Mode) | `src/lib/supabaseService.ts` | 4014 | Exported CSV cells starting with `=`, `+`, `-`, `@`, tab, or carriage return were written without neutralization, allowing crafted text to run as spreadsheet formulas when opened in Excel or Google Sheets. | Medium | Fixed | Updated `escapeCsvCell` to prefix potentially executable leading characters with a single quote (`'`) while preserving plain `-` empty-cell placeholders. |
| Weak Student Password Recovery Validation & Last-Admin Protection (Static Mode) | `src/lib/supabaseService.ts` | 268, 2392, 2456, 3752 | Direct Supabase mode did not enforce the full 4-rule password complexity policy inside password recovery requests, and allowed demoting or deleting the last remaining Administrator account. | Medium | Fixed | Enforced `isStrongStudentPassword` (minimum 8 characters, uppercase, digit, symbol) inside `handleStudentPasswordRequest` and added last-Administrator guards to both `handleUpdateUser` and `handleDeleteUser`. |
| Inline Event Handler Breaking Strict CSP | `index.html` | 12 | The Google Fonts `<link>` tag used an inline `onload="..."` handler, which is blocked under strict `script-src 'self'` Content Security Policy rules. | Medium | Fixed | Replaced the inline `onload` attribute with a standard `<link rel="stylesheet" ...>` stylesheet tag while retaining `preconnect` and `display=swap` for fast font loading. |
| Missing Static Hosting Hardening & CSP Headers | `public/.htaccess`, `.htaccess` | 1–42 | Apache static hosting configuration did not block directory listing, hidden dotfiles, or sensitive file extensions (`.env`, `.sql`, `.sqlite`, `.db`, `.log`, `.bak`, `.map`) and omitted `Content-Security-Policy` and `Strict-Transport-Security` headers. | Medium | Fixed | Added `Options -Indexes`, `<FilesMatch>` deny rules for dotfiles and sensitive extensions, root-level directory blocks for internal folders, conditional HSTS over HTTPS, and a strict `Content-Security-Policy` matching the Express server. |
| Missing HTTP Security Headers (Server Mode) | `server.ts` | 47, 49 | Express sent the default `X-Powered-By` fingerprint header and omitted standard browser protection headers on responses. | Medium | Fixed | Disabled `X-Powered-By` and mounted `securityHeadersMiddleware` setting `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `X-DNS-Prefetch-Control: off`. |
| Sensitive Response Caching & Last-Admin Demotion (Server Mode) | `server/routes/api.ts` | 1418, 1511 | Sensitive account, student, and device-token endpoints lacked `Cache-Control: no-store`, and an admin edit could demote the last remaining Administrator account. | Medium | Fixed | Added `Cache-Control: no-store` on all credential, user, student, and device-token routes, and added a guard blocking demotion of the final Administrator account. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Password Storage | `server/crypto.ts`, `src/lib/cryptoBrowser.ts`, `server/routes/api.ts`, `src/lib/supabaseService.ts` | Staff and student passwords are salted (16-byte cryptographic random salt) and hashed with `scrypt` (`N=16384, r=8, p=1`, 64-byte key) and verified using constant-time comparison; plaintext passwords are never stored or returned in API responses. |
| Database Queries | `server/db.ts`, `server/routes/api.ts`, `server/routes/rfid.ts`, `src/lib/supabaseService.ts` | SQLite queries use parameterized prepared statements (`?` placeholders), and Supabase queries use typed SDK builders with sanitized, quoted filter inputs. |
| Role & Session Access Control | `server/auth.ts`, `server.ts`, `src/lib/supabaseService.ts` | Bearer tokens use HMAC-SHA256 with constant-time verification; `requireAuth` rejects student tokens from staff routes, `requireAdmin` protects administrative actions, and WebSocket `/ws` handshakes validate signed staff tokens before accepting connections. |
| Token Storage & XSS Safety | `src/lib/api.ts`, `src/lib/studentCache.ts`, `src/components/*` | Session tokens are kept strictly in JavaScript memory (never persisted to `localStorage`); React JSX renders all dynamic content safely with zero `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or `new Function` usage. |
| Dependency Security | `package.json`, `bun.lock` | Ran `bun audit` across all 308 installed packages with 0 reported vulnerabilities. |

## PoC Verification

### Brute-Force Login & Token Guessing (Server & Static Modes)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Brute-Force Rate Limiting |
| Impact | High |
| Affected File | `server/routes/api.ts:327`, `src/lib/supabaseService.ts:236,904,960,3752` |
| Test Scenario | Sending consecutive invalid staff login, student login, or password recovery requests beyond the per-account threshold |

#### How It Was Fixed
Added bounded in-memory sliding-window rate limiters in both `server/security.ts` (Express mode) and `src/lib/supabaseService.ts` (Static Supabase mode) that reject excessive attempts with HTTP `429` before executing password verification or database writes, resetting automatically after a valid login.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | 11 failed staff login attempts (or 13 student login attempts) invoke `handleStaffLogin` (`src/lib/supabaseService.ts:904`) or `handleStudentLogin` (`src/lib/supabaseService.ts:960`) | Requests enter the authentication handler |
| 2 | `checkClientRateLimit` (`src/lib/supabaseService.ts:236`) records each failed attempt in a sliding 5-minute window and checks if `entry.count >= maxAttempts` | Threshold exceeded on the next attempt |
| 3 | Handler throws HTTP `429` with wait time before querying Supabase or hashing the candidate password (server mode mirrors this at `server/routes/api.ts:327-333`) | **Handled Safely** |

#### Conclusion
**Fix Verified** - Repeated password-guessing and recovery flooding attempts are throttled automatically in both Express server mode and Static Supabase mode.

### PostgREST Filter Manipulation on Login & Search

#### Summary
| Field | Value |
|---|---|
| Issue Type | Filter Syntax Injection |
| Impact | High |
| Affected File | `src/lib/supabaseService.ts:278,282,904,960` |
| Test Scenario | Submitting a crafted login identifier such as `admin,role.eq.admin)` or search string containing PostgREST delimiters `,()*"'` |

#### How It Was Fixed
Created `sanitizeLoginIdentifier` and hardened `sanitizeSearchTerm` to strip PostgREST control characters and cap input length, and wrapped sanitized login identifiers in quoted filter values inside `.or(...)`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Crafted identifier `admin,role.eq.admin)` is passed to `handleStaffLogin` (`src/lib/supabaseService.ts:904`) | Input reaches identifier sanitization |
| 2 | `sanitizeLoginIdentifier` (`src/lib/supabaseService.ts:282`) strips `,`, `(`, `)`, quotes, wildcards, and control characters | Metacharacters are removed cleanly |
| 3 | The sanitized identifier is placed inside quoted `.or(\`username.eq."\${safeId}",email.eq."\${safeId}"\`)` | Query matches only literal username/email equality (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Special characters cannot break out of or append extra filter conditions in Supabase PostgREST queries.

### CSV Spreadsheet Formula Execution on Attendance Export

#### Summary
| Field | Value |
|---|---|
| Issue Type | CSV Formula Injection |
| Impact | Medium |
| Affected File | `src/lib/supabaseService.ts:4014` |
| Test Scenario | Exporting an attendance CSV containing a student name or note starting with `=HYPERLINK("https://example.test","Click")` or `+CMD|...` |

#### How It Was Fixed
Updated `escapeCsvCell` in `src/lib/supabaseService.ts` to inspect trimmed cell values and prepend a single quote (`'`) whenever a non-placeholder value begins with `=`, `+`, `-`, `@`, `\t`, or `\r`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Exported row passes `=HYPERLINK(...)` into `escapeCsvCell` (`src/lib/supabaseService.ts:4014`) | Leading `=` matches the formula-prefix guard |
| 2 | `escapeCsvCell` prefixes `'` so the serialized cell becomes `"'=HYPERLINK(...)"` while leaving plain `'-'` placeholders untouched | Spreadsheet treats the cell strictly as plain text |
| 3 | Opening the downloaded `.csv` in Excel or Google Sheets displays the text safely without executing formulas | **Handled Safely** |

#### Conclusion
**Fix Verified** - Exported attendance reports in both Express and Static Supabase modes neutralize spreadsheet formulas automatically.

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

### Deleting or Demoting the Last Administrator (Static Mode)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Administrative Lockout Guard |
| Impact | Medium |
| Affected File | `src/lib/supabaseService.ts:2392,2456` |
| Test Scenario | Requesting to change the role of or delete the only remaining `admin` user account |

#### How It Was Fixed
Added an admin-count check in both `handleUpdateUser` and `handleDeleteUser` before modifying or removing an `admin` account, blocking the operation with HTTP `400` if no other Administrator exists.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request targets the sole `admin` account in `handleUpdateUser` (`src/lib/supabaseService.ts:2392`) or `handleDeleteUser` (`src/lib/supabaseService.ts:2456`) | Guard queries the count of `role = 'admin'` rows |
| 2 | Count is `<= 1` while attempting role demotion or deletion | Guard rejects the request with HTTP `400` |
| 3 | Administrator account remains intact | **Handled Safely** |

#### Conclusion
**Fix Verified** - The system can never be locked out by accidentally demoting or deleting the final Administrator account.
