import { OIDCAuthMethodType, OIDCGrantType, OIDCResponseType } from 'src/app/proto/generated/zitadel/app_pb';

import { getAuthMethodFromPartialConfig, PK_JWT_METHOD } from './authmethods';

describe('getAuthMethodFromPartialConfig', () => {
  const pkJwtConfig = (grantTypesList: OIDCGrantType[]) => ({
    oidc: {
      responseTypesList: [OIDCResponseType.OIDC_RESPONSE_TYPE_CODE],
      grantTypesList,
      authMethodType: OIDCAuthMethodType.OIDC_AUTH_METHOD_TYPE_PRIVATE_KEY_JWT,
    },
  });

  it('recognises Private Key JWT with the Token Exchange grant', () => {
    expect(
      getAuthMethodFromPartialConfig(
        pkJwtConfig([OIDCGrantType.OIDC_GRANT_TYPE_AUTHORIZATION_CODE, OIDCGrantType.OIDC_GRANT_TYPE_TOKEN_EXCHANGE]),
      ),
    ).toBe(PK_JWT_METHOD.key);
  });

  it('recognises Private Key JWT with Refresh Token and Token Exchange grants', () => {
    expect(
      getAuthMethodFromPartialConfig(
        pkJwtConfig([
          OIDCGrantType.OIDC_GRANT_TYPE_AUTHORIZATION_CODE,
          OIDCGrantType.OIDC_GRANT_TYPE_REFRESH_TOKEN,
          OIDCGrantType.OIDC_GRANT_TYPE_TOKEN_EXCHANGE,
        ]),
      ),
    ).toBe(PK_JWT_METHOD.key);
  });
});
