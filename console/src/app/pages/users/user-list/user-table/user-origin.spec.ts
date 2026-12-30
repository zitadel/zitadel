import { buildUserOriginLookup, getUserOrigin, userOriginFromLinkCount } from './user-origin';

describe('userOriginFromLinkCount', () => {
  it('should classify a user with IDP links as federated', () => {
    expect(userOriginFromLinkCount(1)).toBe('federated');
    expect(userOriginFromLinkCount(3)).toBe('federated');
  });

  it('should classify a user without IDP links as local', () => {
    expect(userOriginFromLinkCount(0)).toBe('local');
  });
});

describe('buildUserOriginLookup', () => {
  it('should collect federated and loaded user ids', () => {
    const lookup = buildUserOriginLookup([
      { userId: 'federated-user', linkCount: 2 },
      { userId: 'local-user', linkCount: 0 },
    ]);

    expect(lookup.federatedUserIds).toEqual(new Set(['federated-user']));
    expect(lookup.loadedUserIds).toEqual(new Set(['federated-user', 'local-user']));
  });

  it('should return empty sets for no results', () => {
    const lookup = buildUserOriginLookup([]);

    expect(lookup.federatedUserIds.size).toBe(0);
    expect(lookup.loadedUserIds.size).toBe(0);
  });
});

describe('getUserOrigin', () => {
  const lookup = buildUserOriginLookup([
    { userId: 'federated-user', linkCount: 1 },
    { userId: 'local-user', linkCount: 0 },
  ]);

  it('should return federated for a user with IDP links', () => {
    expect(getUserOrigin('federated-user', lookup)).toBe('federated');
  });

  it('should return local for a loaded user without IDP links', () => {
    expect(getUserOrigin('local-user', lookup)).toBe('local');
  });

  it('should return unknown for a user that has not been loaded', () => {
    expect(getUserOrigin('unknown-user', lookup)).toBe('unknown');
    expect(getUserOrigin(undefined, lookup)).toBe('unknown');
  });
});
