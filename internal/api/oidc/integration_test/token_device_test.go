//go:build integration

package oidc_test

import (
	"context"
	"net/url"
	"slices"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/zitadel/oidc/v3/pkg/client/rp"
	"github.com/zitadel/oidc/v3/pkg/oidc"

	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/integration"
	"github.com/zitadel/zitadel/pkg/grpc/app"
	"github.com/zitadel/zitadel/pkg/grpc/auth"
	oidc_pb "github.com/zitadel/zitadel/pkg/grpc/oidc/v2"
)

func TestServer_DeviceAuth(t *testing.T) {
	project := Instance.CreateProject(CTX, t, "", integration.ProjectName(), false, false)
	client, err := Instance.CreateOIDCClient(CTX, redirectURI, logoutRedirectURI, project.GetId(), app.OIDCAppType_OIDC_APP_TYPE_NATIVE, app.OIDCAuthMethodType_OIDC_AUTH_METHOD_TYPE_NONE, false, app.OIDCGrantType_OIDC_GRANT_TYPE_DEVICE_CODE)
	require.NoError(t, err)

	tests := []struct {
		name     string
		scope    []string
		decision func(t *testing.T, id string)
		wantErr  error
	}{
		{
			name:  "authorized",
			scope: []string{},
			decision: func(t *testing.T, id string) {
				sessionID, sessionToken, _, _ := Instance.CreateVerifiedWebAuthNSession(t, CTXLOGIN, User.GetUserId())
				_, err = Instance.Client.OIDCv2.AuthorizeOrDenyDeviceAuthorization(CTXLOGIN, &oidc_pb.AuthorizeOrDenyDeviceAuthorizationRequest{
					DeviceAuthorizationId: id,
					Decision: &oidc_pb.AuthorizeOrDenyDeviceAuthorizationRequest_Session{
						Session: &oidc_pb.Session{
							SessionId:    sessionID,
							SessionToken: sessionToken,
						},
					},
				})
				require.NoError(t, err)
			},
		},
		{
			name:  "authorized, with ZITADEL",
			scope: []string{oidc.ScopeOpenID, oidc.ScopeProfile, oidc.ScopeEmail, domain.ProjectScopeZITADEL},
			decision: func(t *testing.T, id string) {
				sessionID, sessionToken, _, _ := Instance.CreateVerifiedWebAuthNSession(t, CTXLOGIN, User.GetUserId())
				_, err = Instance.Client.OIDCv2.AuthorizeOrDenyDeviceAuthorization(CTXLOGIN, &oidc_pb.AuthorizeOrDenyDeviceAuthorizationRequest{
					DeviceAuthorizationId: id,
					Decision: &oidc_pb.AuthorizeOrDenyDeviceAuthorizationRequest_Session{
						Session: &oidc_pb.Session{
							SessionId:    sessionID,
							SessionToken: sessionToken,
						},
					},
				})
				require.NoError(t, err)
			},
		},
		{
			name:  "denied",
			scope: []string{oidc.ScopeOpenID, oidc.ScopeProfile, oidc.ScopeEmail, domain.ProjectScopeZITADEL},
			decision: func(t *testing.T, id string) {
				_, err = Instance.Client.OIDCv2.AuthorizeOrDenyDeviceAuthorization(CTXLOGIN, &oidc_pb.AuthorizeOrDenyDeviceAuthorizationRequest{
					DeviceAuthorizationId: id,
					Decision: &oidc_pb.AuthorizeOrDenyDeviceAuthorizationRequest_Deny{
						Deny: &oidc_pb.Deny{},
					},
				})
				require.NoError(t, err)
			},
			wantErr: oidc.ErrAccessDenied(),
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {

			provider, err := rp.NewRelyingPartyOIDC(CTX, Instance.OIDCIssuer(), client.GetClientId(), "", "", tt.scope)
			require.NoError(t, err)
			deviceAuthorization, err := rp.DeviceAuthorization(CTX, tt.scope, provider, nil)
			require.NoError(t, err)
			// The instance requires the login v2, which the integration config serves at the root:
			// the device page is next to its login page.
			assert.Equal(t, Instance.OIDCIssuer()+"/device", deviceAuthorization.VerificationURI)
			assert.Equal(t, deviceAuthorization.VerificationURI+"?user_code="+url.QueryEscape(deviceAuthorization.UserCode), deviceAuthorization.VerificationURIComplete)

			relyingPartyDone := make(chan struct{})
			go func() {
				ctx, cancel := context.WithTimeout(CTX, 1*time.Minute)
				defer func() {
					cancel()
					relyingPartyDone <- struct{}{}
				}()
				tokens, err := rp.DeviceAccessToken(ctx, deviceAuthorization.DeviceCode, time.Duration(deviceAuthorization.Interval)*time.Second, provider)
				require.ErrorIs(t, err, tt.wantErr)

				if tokens == nil {
					return
				}
				_, err = Instance.Client.Auth.GetMyUser(integration.WithAuthorizationToken(CTX, tokens.AccessToken), &auth.GetMyUserRequest{})
				if slices.Contains(tt.scope, domain.ProjectScopeZITADEL) {
					require.NoError(t, err)
				} else {
					require.Error(t, err)
				}
			}()

			var req *oidc_pb.GetDeviceAuthorizationRequestResponse
			retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
			assert.EventuallyWithT(t, func(collectT *assert.CollectT) {
				req, err = Instance.Client.OIDCv2.GetDeviceAuthorizationRequest(CTXLOGIN, &oidc_pb.GetDeviceAuthorizationRequestRequest{
					UserCode: deviceAuthorization.UserCode,
				})
				assert.NoError(collectT, err)
			}, retryDuration, tick)

			tt.decision(t, req.GetDeviceAuthorizationRequest().GetId())

			<-relyingPartyDone
		})
	}
}

func TestServer_DeviceAuth_invalid_client(t *testing.T) {
	project := Instance.CreateProject(CTX, t, "", integration.ProjectName(), false, false)
	client, err := Instance.CreateOIDCClient(CTX, redirectURI, logoutRedirectURI, project.GetId(), app.OIDCAppType_OIDC_APP_TYPE_NATIVE, app.OIDCAuthMethodType_OIDC_AUTH_METHOD_TYPE_NONE, false, app.OIDCGrantType_OIDC_GRANT_TYPE_DEVICE_CODE)
	require.NoError(t, err)

	scope := []string{oidc.ScopeOpenID, oidc.ScopeProfile, oidc.ScopeEmail}

	provider, err := rp.NewRelyingPartyOIDC(CTX, Instance.OIDCIssuer(), client.GetClientId(), "", "", scope)
	require.NoError(t, err)

	deviceAuthorization, err := rp.DeviceAuthorization(CTX, scope, provider, nil)
	require.NoError(t, err)

	relyingPartyDone := make(chan struct{})
	go func() {
		ctx, cancel := context.WithTimeout(CTX, 1*time.Minute)
		defer func() {
			cancel()
			relyingPartyDone <- struct{}{}
		}()

		var req *oidc_pb.GetDeviceAuthorizationRequestResponse
		retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
		assert.EventuallyWithT(t, func(collectT *assert.CollectT) {
			req, err = Instance.Client.OIDCv2.GetDeviceAuthorizationRequest(CTXLOGIN, &oidc_pb.GetDeviceAuthorizationRequestRequest{
				UserCode: deviceAuthorization.UserCode,
			})
			assert.NoError(collectT, err)
		}, retryDuration, tick)
		sessionID, sessionToken, _, _ := Instance.CreateVerifiedWebAuthNSession(t, CTXLOGIN, User.GetUserId())
		_, err = Instance.Client.OIDCv2.AuthorizeOrDenyDeviceAuthorization(CTXLOGIN, &oidc_pb.AuthorizeOrDenyDeviceAuthorizationRequest{
			DeviceAuthorizationId: req.GetDeviceAuthorizationRequest().GetId(),
			Decision: &oidc_pb.AuthorizeOrDenyDeviceAuthorizationRequest_Session{
				Session: &oidc_pb.Session{
					SessionId:    sessionID,
					SessionToken: sessionToken,
				},
			},
		})
		require.NoError(t, err)

		otherClient, err := Instance.CreateOIDCClient(CTX, redirectURI, logoutRedirectURI, project.GetId(), app.OIDCAppType_OIDC_APP_TYPE_NATIVE, app.OIDCAuthMethodType_OIDC_AUTH_METHOD_TYPE_NONE, false, app.OIDCGrantType_OIDC_GRANT_TYPE_DEVICE_CODE)
		require.NoError(t, err)

		otherProvider, err := rp.NewRelyingPartyOIDC(CTX, Instance.OIDCIssuer(), otherClient.GetClientId(), "", "", scope)
		require.NoError(t, err)
		tokens, err := rp.DeviceAccessToken(ctx, deviceAuthorization.DeviceCode, time.Duration(deviceAuthorization.Interval)*time.Second, otherProvider)
		require.ErrorIs(t, err, oidc.ErrInvalidClient())
		require.ErrorContains(t, err, "client_id does not correspond to the client_id in the authorization request")
		require.Nil(t, tokens)
	}()

	<-relyingPartyDone
}
