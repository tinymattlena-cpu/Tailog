# TailLog Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
- Every `/photos/{photoId}` document belongs exclusively to `ownerUid == request.auth.uid`.
- Only authenticated, email-verified users (`request.auth != null && request.auth.token.email_verified == true`) may create, update, or delete `/photos/{photoId}`.
- Every `photoId` path parameter and `id`/`ownerUid` field must match `^[a-zA-Z0-9_\-]+$` with length <= 128.
- Every string field has strict `.size()` limits synchronized verbatim with `firebase-blueprint.json` (including optional rich aircraft details: `builtDate`, `firstFlightDate`, `aircraftAgeText`, `msn`, `lineNumber`, `icaoHex`, `engines`, `operatorIcao`, `sourceRelativePath`).
- Optional `burstCount` is bounded `[1, 200]`, `sharpnessScore` is bounded `[0, 100000]`, and `burstFileNames` is strictly capped at `<= 50` string items (`<= 260` chars).
- `id`, `ownerUid`, `createdAt`, `fileName`, `fileFormat`, `fileSizeBytes`, `cameraMake`, `cameraModel`, `lensModel`, `focalLength`, `aperture`, `shutterSpeed`, `iso`, and `thumbnailDataUrl` are immutable after creation.
- `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
- `allow list` strictly enforces `existing().ownerUid == request.auth.uid` with zero `get()`/`exists()` calls.

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Read/List**: Anonymous client reads `/photos/photo-1` or lists `/photos`.
2. **Cross-Tenant Read**: User B attempts `get` on User A's `/photos/photo-a`.
3. **Unscoped List Query**: User B queries `/photos` without filtering `ownerUid == userB.uid`.
4. **Identity Spoofing on Create**: User A creates `/photos/p1` with `ownerUid: "user-b"`.
5. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts create/update/delete.
6. **Shadow / Ghost Field Injection**: User A creates or updates `/photos/p1` adding an undeclared key `isAdmin: true`.
7. **ID Poisoning**: User A writes to `/photos/../../bad$id` or an ID > 128 characters.
8. **Immutable Field Tampering**: User A updates `ownerUid`, `createdAt`, or `fileName` on an existing photo.
9. **Client Timestamp Spoofing**: User A creates a doc with a backdated `createdAt` instead of `request.time`.
10. **Value Type / Enum Poisoning**: User A updates `confidence` to `"guaranteed"`, `recordStatus` to `"published"`, or sets `verified` to `"yes"`.
11. **Denial-of-Wallet Oversized String**: User A injects a 500KB string into `thumbnailDataUrl` (> 220000) or 10KB into `registration` (> 32).
12. **Cross-Tenant Delete**: User B attempts to delete User A's `/photos/photo-a`.
