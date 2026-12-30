export type UserOrigin = 'federated' | 'local' | 'unknown';

export interface UserOriginLookup {
  readonly federatedUserIds: ReadonlySet<string>;
  readonly loadedUserIds: ReadonlySet<string>;
}

export interface UserIdpLinkResult {
  readonly userId: string;
  readonly linkCount: number;
}

/**
 * A human user with at least one linked identity provider is a federated
 * user, a user without any link is a local ZITADEL user.
 */
export function userOriginFromLinkCount(linkCount: number): 'federated' | 'local' {
  return linkCount > 0 ? 'federated' : 'local';
}

export function buildUserOriginLookup(results: Iterable<UserIdpLinkResult>): Required<UserOriginLookup> {
  const federatedUserIds = new Set<string>();
  const loadedUserIds = new Set<string>();

  for (const { userId, linkCount } of results) {
    loadedUserIds.add(userId);
    if (userOriginFromLinkCount(linkCount) === 'federated') {
      federatedUserIds.add(userId);
    }
  }

  return { federatedUserIds, loadedUserIds };
}

/**
 * Users whose IDP links could not be loaded stay 'unknown' instead of being
 * mistaken for local users.
 */
export function getUserOrigin(userId: string | undefined, lookup: UserOriginLookup): UserOrigin {
  if (!userId) {
    return 'unknown';
  }
  if (lookup.federatedUserIds.has(userId)) {
    return 'federated';
  }
  return lookup.loadedUserIds.has(userId) ? 'local' : 'unknown';
}
