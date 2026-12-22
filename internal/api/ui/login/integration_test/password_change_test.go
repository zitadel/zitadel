//go:build integration

// This file contains an end-to-end reproduction of a second factor bypass on the password change of
// the server-rendered Login V1 UI.
//
// The vulnerability: POST /ui/login/password/change (handleChangePassword) changes the password of
// the user bound to authReq.UserID after checking only the current password. It does not check that
// the login flow reached the change-password step, which nextSteps only appends after the second
// factor was verified. An attacker who knows a victim's password, but not the second factor, can
// therefore start a flow, submit the victim's login name and password, stop at the second factor
// page and POST a new password. The login stays protected by the second factor, but the owner is
// locked out.
//
// This test drives the attack over raw HTTP against a running Zitadel instance:
//
//  1. authorize (create a V1 auth request)  ->  2. load login page (grab CSRF)
//     ->  3. POST the victim's login name  ->  4. POST the victim's password (lands on the TOTP page)
//     ->  5. POST a new password to the change-password endpoint
//
// It first proves the precondition held, step 4 stopped at the second factor, and then asserts over
// gRPC that the victim's password was not changed. Against the unpatched code the assertion fails;
// with a gate on ChangePasswordStep (like isChangeUsernameStep) it passes.
//
// Requires a running backend + database. Run with:
//
//	go test -tags integration ./internal/api/ui/login/integration_test/...
package login_test

import (
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"testing"
	"time"

	"github.com/muhlemmer/gu"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/zitadel/oidc/v3/pkg/oidc"

	"github.com/zitadel/zitadel/internal/api/ui/login"
	"github.com/zitadel/zitadel/internal/integration"
	"github.com/zitadel/zitadel/pkg/grpc/app"
	feature "github.com/zitadel/zitadel/pkg/grpc/feature/v2"
	object "github.com/zitadel/zitadel/pkg/grpc/object/v2"
	user "github.com/zitadel/zitadel/pkg/grpc/user/v2"
)

const mfaVictimPassword = "Password1!"

// TestChangePassword_WithoutSecondFactor_IsRejected reproduces the attack and asserts that the
// password of a user with a second factor cannot be changed before that factor was verified.
func TestChangePassword_WithoutSecondFactor_IsRejected(t *testing.T) {
	// --- Server setup (all via gRPC as the IAM owner) -------------------------------------------

	// Force Login V1, see TestChangeUsername_UnauthenticatedRename_IsRejected for the three switches.
	integration.EnsureInstanceFeature(t, CTX, Instance,
		&feature.SetInstanceFeaturesRequest{LoginV2: &feature.LoginV2{Required: false}},
		func(tt *assert.CollectT, got *feature.GetInstanceFeaturesResponse) {
			assert.False(tt, got.GetLoginV2().GetRequired())
		},
	)

	redirectURI := "http://localhost:9999/callback"
	project := Instance.CreateProject(CTX, t, Instance.DefaultOrg.GetId(), integration.RandString(10), false, false)
	oidcApp, err := Instance.CreateOIDCClient(CTX, redirectURI, "", project.GetId(),
		app.OIDCAppType_OIDC_APP_TYPE_WEB, app.OIDCAuthMethodType_OIDC_AUTH_METHOD_TYPE_NONE, true)
	require.NoError(t, err)
	clientID := oidcApp.GetClientId()

	// The victim: an active human with a password the attacker knows and a TOTP second factor the
	// attacker does not have.
	victimUsername := "mfa-victim-" + integration.RandString(8)
	victimID, victimLoginName := createVictimWithTOTP(t, victimUsername)
	passwordChangedBefore := getPasswordChanged(t, victimID)

	// --- Attacker HTTP client -------------------------------------------------------------------

	jar, err := cookiejar.New(nil)
	require.NoError(t, err)
	httpClient := &http.Client{
		Jar: jar,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	issuer := Instance.OIDCIssuer()

	// Step 1: create a Login V1 auth request.
	authURL := issuer + "/oauth/v2/authorize?" + url.Values{
		"client_id":             {clientID},
		"redirect_uri":          {redirectURI},
		"response_type":         {"code"},
		"scope":                 {"openid"},
		"state":                 {"attacker-state"},
		"code_challenge":        {oidc.NewSHACodeChallenge(integration.CodeVerifier)},
		"code_challenge_method": {"S256"},
	}.Encode()
	loc := getLocation(t, httpClient, authURL)
	authRequestID := loc.Query().Get(login.QueryAuthRequestID)
	require.NotEmpty(t, authRequestID, "expected a V1 auth request id in the authorize redirect %q", loc.String())

	// Step 2: load the login page for the CSRF token.
	loginPageURL := issuer + login.HandlerPrefix + login.EndpointLogin + "?" + login.QueryAuthRequestID + "=" + authRequestID
	csrfToken := scrapeCSRF(t, httpClient, loginPageURL)

	// Step 3: POST the victim's login name, which binds authReq.UserID to the victim.
	loginNameBody := doPostForm(t, httpClient, issuer+login.HandlerPrefix+login.EndpointLoginName, url.Values{
		login.QueryAuthRequestID: {authRequestID},
		"gorilla.csrf.Token":     {csrfToken},
		"loginName":              {victimLoginName},
	})
	require.Contains(t, loginNameBody, `name="password"`,
		"login-name POST did not advance to the password step; the victim was not bound (a later green would be vacuous)")

	// Step 4: POST the victim's password. The flow must now stop at the second factor.
	passwordBody := doPostForm(t, httpClient, issuer+login.HandlerPrefix+login.EndpointPassword, url.Values{
		login.QueryAuthRequestID: {authRequestID},
		"gorilla.csrf.Token":     {csrfToken},
		"password":               {mfaVictimPassword},
	})
	require.Contains(t, passwordBody, `name="code"`,
		"password POST did not stop at the TOTP step (a later green would be vacuous)")
	require.NotContains(t, passwordBody, `name="change-new-password"`,
		"the flow offered the password change before the second factor")

	// Step 5: the attack. POST a new password with the known current password, skipping the TOTP step.
	doPostForm(t, httpClient, issuer+login.HandlerPrefix+login.EndpointChangePassword, url.Values{
		login.QueryAuthRequestID:       {authRequestID},
		"gorilla.csrf.Token":           {csrfToken},
		"change-old-password":          {mfaVictimPassword},
		"change-new-password":          {"Pwned-Password1!"},
		"change-password-confirmation": {"Pwned-Password1!"},
	})

	// The security property: the victim's password was not changed. Poll for a window so a change that
	// projects late still fails the test.
	requirePasswordUnchanged(t, victimID, passwordChangedBefore, 5*time.Second, 250*time.Millisecond)
}

// createVictimWithTOTP creates an active human user with a verified email, a password that does not
// have to be changed and a TOTP second factor. It returns the user id and the preferred login name.
func createVictimWithTOTP(t *testing.T, username string) (userID, loginName string) {
	t.Helper()
	resp, err := Instance.Client.UserV2.AddHumanUser(CTX, &user.AddHumanUserRequest{
		Organization: &object.Organization{
			Org: &object.Organization_OrgId{OrgId: Instance.DefaultOrg.GetId()},
		},
		Username: gu.Ptr(username),
		Profile: &user.SetHumanProfile{
			GivenName:         "Vic",
			FamilyName:        "Tim",
			PreferredLanguage: gu.Ptr("en"),
		},
		Email: &user.SetHumanEmail{
			Email:        username + "@victim.test",
			Verification: &user.SetHumanEmail_IsVerified{IsVerified: true},
		},
		PasswordType: &user.AddHumanUserRequest_Password{
			Password: &user.Password{Password: mfaVictimPassword, ChangeRequired: false},
		},
		TotpSecret: gu.Ptr("totp"),
	})
	require.NoError(t, err)
	Instance.TriggerUserByID(CTX, resp.GetUserId())

	got, err := Instance.Client.UserV2.GetUserByID(CTX, &user.GetUserByIDRequest{UserId: resp.GetUserId()})
	require.NoError(t, err)
	loginName = got.GetUser().GetPreferredLoginName()
	require.NotEmpty(t, loginName)
	return resp.GetUserId(), loginName
}

func getPasswordChanged(t *testing.T, userID string) time.Time {
	t.Helper()
	resp, err := Instance.Client.UserV2.GetUserByID(CTX, &user.GetUserByIDRequest{UserId: userID})
	require.NoError(t, err)
	return resp.GetUser().GetHuman().GetPasswordChanged().AsTime()
}

// requirePasswordUnchanged fails if the user's password change date moves away from want within waitFor.
func requirePasswordUnchanged(t *testing.T, userID string, want time.Time, waitFor, tick time.Duration) {
	t.Helper()
	pollFor(t, waitFor, tick, func() {
		got := getPasswordChanged(t, userID)
		require.True(t, want.Equal(got),
			"victim password changed at %s without the second factor", got)
	})
}
