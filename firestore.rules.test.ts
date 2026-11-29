/**
 * Phase 0 Security Rules Test Suite for TailLog (/photos/{photoId}).
 * Run against Firebase Local Emulator Suite when testing locally with @firebase/rules-unit-testing.
 */

export interface DirtyDozenCase {
  name: string;
  actor: { uid?: string; emailVerified?: boolean } | null;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    name: '1. Unauthenticated get on photo',
    actor: null,
    operation: 'get',
    path: 'photos/photo_001',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '2. Cross-tenant get by another authenticated user',
    actor: { uid: 'user_bob', emailVerified: true },
    operation: 'get',
    path: 'photos/photo_alice_001',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '3. Unscoped list query across all users',
    actor: { uid: 'user_bob', emailVerified: true },
    operation: 'list',
    path: 'photos',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '4. Identity spoofing ownerUid on create',
    actor: { uid: 'user_alice', emailVerified: true },
    operation: 'create',
    path: 'photos/photo_spoof',
    payload: { id: 'photo_spoof', ownerUid: 'user_bob' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '5. Unverified email write attempt',
    actor: { uid: 'user_alice', emailVerified: false },
    operation: 'create',
    path: 'photos/photo_unverified',
    payload: { id: 'photo_unverified', ownerUid: 'user_alice' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '6. Shadow field injection on update',
    actor: { uid: 'user_alice', emailVerified: true },
    operation: 'update',
    path: 'photos/photo_alice_001',
    payload: { registration: 'B-209M', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '7. Path variable ID poisoning',
    actor: { uid: 'user_alice', emailVerified: true },
    operation: 'create',
    path: 'photos/invalid$id!with*chars',
    payload: { id: 'invalid$id!with*chars', ownerUid: 'user_alice' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '8. Immutable ownerUid/createdAt tampering on update',
    actor: { uid: 'user_alice', emailVerified: true },
    operation: 'update',
    path: 'photos/photo_alice_001',
    payload: { ownerUid: 'user_bob', fileName: 'tampered.CR3' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '9. Client-spoofed timestamp on create',
    actor: { uid: 'user_alice', emailVerified: true },
    operation: 'create',
    path: 'photos/photo_bad_time',
    payload: { id: 'photo_bad_time', ownerUid: 'user_alice', createdAt: '1999-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '10. Invalid enum / type poisoning on update',
    actor: { uid: 'user_alice', emailVerified: true },
    operation: 'update',
    path: 'photos/photo_alice_001',
    payload: { confidence: 'certain', recordStatus: 'published', verified: 'yes' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '11. Oversized string resource exhaustion',
    actor: { uid: 'user_alice', emailVerified: true },
    operation: 'update',
    path: 'photos/photo_alice_001',
    payload: { registration: 'B'.repeat(200) },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '12. Cross-tenant delete attempt',
    actor: { uid: 'user_bob', emailVerified: true },
    operation: 'delete',
    path: 'photos/photo_alice_001',
    expected: 'PERMISSION_DENIED',
  },
];
