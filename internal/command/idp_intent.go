package command

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"net/url"
	"slices"
	"strings"

	"github.com/crewjam/saml/samlsp"
	"github.com/zitadel/oidc/v3/pkg/oidc"

	"github.com/zitadel/zitadel/internal/api/authz"
	http_util "github.com/zitadel/zitadel/internal/api/http"
	"github.com/zitadel/zitadel/internal/command/preparation"
	"github.com/zitadel/zitadel/internal/crypto"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/idp"
	"github.com/zitadel/zitadel/internal/idp/providers/apple"
	"github.com/zitadel/zitadel/internal/idp/providers/azuread"
	"github.com/zitadel/zitadel/internal/idp/providers/github"
	"github.com/zitadel/zitadel/internal/idp/providers/jwt"
	"github.com/zitadel/zitadel/internal/idp/providers/ldap"
	"github.com/zitadel/zitadel/internal/idp/providers/oauth"
	openid "github.com/zitadel/zitadel/internal/idp/providers/oidc"
	"github.com/zitadel/zitadel/internal/idp/providers/saml"
	"github.com/zitadel/zitadel/internal/repository/idpintent"
	"github.com/zitadel/zitadel/internal/zerrors"
)

func (c *Commands) prepareCreateIntent(writeModel *IDPIntentWriteModel, idpID, successURL, failureURL string, loginHint string, idpArguments map[string]any) preparation.Validation {
	return func() (_ preparation.CreateCommands, err error) {
		if idpID == "" {
			return nil, zerrors.ThrowInvalidArgument(nil, "COMMAND-x8j2bk", "Errors.Intent.IDPMissing")
		}
		successURL, err := url.Parse(successURL)
		if err != nil {
			return nil, zerrors.ThrowInvalidArgument(nil, "COMMAND-x8j3bk", "Errors.Intent.SuccessURLMissing")
		}
		failureURL, err := url.Parse(failureURL)
		if err != nil {
			return nil, zerrors.ThrowInvalidArgument(nil, "COMMAND-x8j4bk", "Errors.Intent.FailureURLMissing")
		}
		return func(ctx context.Context, filter preparation.FilterToQueryReducer) ([]eventstore.Command, error) {
			trustedRedirectURLs, err := c.checkIntentRedirectURLs(ctx, successURL, failureURL)
			if err != nil {
				return nil, err
			}
			err = getIDPIntentWriteModel(ctx, writeModel, filter)
			if err != nil {
				return nil, err
			}
			exists, err := ExistsIDP(ctx, filter, idpID)
			if !exists || err != nil {
				return nil, zerrors.ThrowPreconditionFailed(err, "COMMAND-39n221fs", "Errors.IDPConfig.NotExisting")
			}
			return []eventstore.Command{
				idpintent.NewStartedEvent(ctx,
					IDPIntentAggregateFromWriteModel(&writeModel.WriteModel),
					successURL,
					failureURL,
					idpID,
					loginHint,
					idpArguments,
					trustedRedirectURLs,
				),
			}, nil
		}, nil
	}
}

// checkIntentRedirectURLs decides where the browser may be sent at the end of an IdP intent, with the intent token.
// Any authenticated user can start an intent. Without a limit, the intent token of whoever signs in
// would be sent to a URL of the caller's choice.
//
// Callers with session.write on the instance (login clients, custom login UIs, instance owners) already create sessions
// for any user and may use any URL, including the custom scheme or app link of a native app.
// They are responsible for checking it against the redirect URIs of the app the flow belongs to.
// This is reported as trusted and stored on the intent, as the URLs are checked again before the redirect.
// All other callers are limited to the domains of the instance, see [isInstanceRedirectURL].
func (c *Commands) checkIntentRedirectURLs(ctx context.Context, redirectURLs ...*url.URL) (trusted bool, err error) {
	// intents without a redirect (LDAP) have no URLs
	if !slices.ContainsFunc(redirectURLs, func(redirectURL *url.URL) bool { return *redirectURL != (url.URL{}) }) {
		return false, nil
	}
	// With the instance as resource owner, only a membership on the instance grants the permission, not one on an organization.
	if c.checkPermission(ctx, domain.PermissionSessionWrite, authz.GetInstance(ctx).InstanceID(), "") == nil {
		return true, nil
	}
	for _, redirectURL := range redirectURLs {
		if !isInstanceRedirectURL(ctx, redirectURL) {
			return false, zerrors.ThrowInvalidArgument(nil, "COMMAND-Kp7dW", "Errors.Intent.RedirectURLNotAllowed")
		}
	}
	return false, nil
}

// isInstanceRedirectURL reports whether a URL can only lead to a domain of the instance or one of its trusted domains.
// That is either a relative URL, which resolves to the host of the IdP callback,
// or an absolute http(s) URL with a plain host (the same rule as for the origin of a notification),
// so the host that is checked against the domains is the host a browser navigates to.
// The domains are the ones of the (cached) instance in the context.
func isInstanceRedirectURL(ctx context.Context, redirectURL *url.URL) bool {
	if redirectURL == nil || redirectURL.User != nil {
		return false
	}
	// "//other.example" has a host and is checked as an absolute URL
	if redirectURL.Scheme == "" && redirectURL.Host == "" {
		return true
	}
	if redirectURL.Scheme != "http" && redirectURL.Scheme != "https" {
		return false
	}
	if _, err := http_util.ValidateHost(redirectURL.Host); err != nil {
		return false
	}
	instance := authz.GetInstance(ctx)
	isHost := func(domain string) bool { return strings.EqualFold(domain, redirectURL.Hostname()) }
	return slices.ContainsFunc(instance.InstanceDomains(), isHost) || slices.ContainsFunc(instance.InstanceTrustedDomains(), isHost)
}

// CheckRedirectURL must be called before the browser is redirected to the success or failure URL of the intent.
// The URLs were checked when the intent was started, but an intent started before that check existed
// still holds the URLs it was given. Such an intent has no TrustedRedirectURLs
// and is therefore only redirected to a domain of the instance.
func (wm *IDPIntentWriteModel) CheckRedirectURL(ctx context.Context, redirectURL *url.URL) error {
	if wm.TrustedRedirectURLs || isInstanceRedirectURL(ctx, redirectURL) {
		return nil
	}
	return zerrors.ThrowPreconditionFailed(nil, "COMMAND-Ty4nR", "Errors.Intent.RedirectURLNotAllowed")
}

func (c *Commands) CreateIntent(ctx context.Context, intentID, idpID, successURL, failureURL, resourceOwner, loginHint string, idpArguments map[string]any) (*IDPIntentWriteModel, *domain.ObjectDetails, error) {
	if intentID == "" {
		var err error
		intentID, err = c.idGenerator.Next()
		if err != nil {
			return nil, nil, err
		}
	}
	writeModel := NewIDPIntentWriteModel(intentID, resourceOwner, c.maxIdPIntentLifetime)

	//nolint: staticcheck
	cmds, err := preparation.PrepareCommands(ctx, c.eventstore.Filter, c.prepareCreateIntent(writeModel, idpID, successURL, failureURL, loginHint, idpArguments))
	if err != nil {
		return nil, nil, err
	}
	pushedEvents, err := c.eventstore.Push(ctx, cmds...)
	if err != nil {
		return nil, nil, err
	}
	err = AppendAndReduce(writeModel, pushedEvents...)
	if err != nil {
		return nil, nil, err
	}
	return writeModel, writeModelToObjectDetails(&writeModel.WriteModel), nil
}

func (c *Commands) GetProvider(ctx context.Context, idpID string, idpCallback string, samlRootURL string) (idp.Provider, error) {
	writeModel, err := IDPProviderWriteModel(ctx, c.eventstore.Filter, idpID)
	if err != nil {
		return nil, err
	}
	if writeModel.IDPType != domain.IDPTypeSAML {
		return writeModel.ToProvider(idpCallback, c.idpConfigEncryption, c.httpClient)
	}
	return writeModel.ToSAMLProvider(
		samlRootURL,
		c.idpConfigEncryption,
		c.httpClient,
		func(ctx context.Context, intentID string) (*samlsp.TrackedRequest, error) {
			intent, err := c.GetActiveIntent(ctx, intentID)
			if err != nil {
				return nil, err
			}
			return &samlsp.TrackedRequest{
				SAMLRequestID: intent.RequestID,
				Index:         intentID,
				URI:           intent.SuccessURL.String(),
			}, nil
		},
		func(ctx context.Context, intentID, samlRequestID string) error {
			intent, err := c.GetActiveIntent(ctx, intentID)
			if err != nil {
				return err
			}
			return c.RequestSAMLIDPIntent(ctx, intent, samlRequestID)
		},
	)
}

func (c *Commands) GetActiveIntent(ctx context.Context, intentID string) (*IDPIntentWriteModel, error) {
	intent, err := c.GetIntentWriteModel(ctx, intentID, "")
	if err != nil {
		return nil, err
	}
	if intent.State == domain.IDPIntentStateUnspecified {
		return nil, zerrors.ThrowNotFound(nil, "IDP-gy3ctgkqe7", "Errors.Intent.NotStarted")
	}
	if intent.State != domain.IDPIntentStateStarted {
		// we still need to return the intent to be able to redirect to the failure url
		return intent, zerrors.ThrowInvalidArgument(nil, "IDP-Sfrgs", "Errors.Intent.NotStarted")
	}
	return intent, nil
}

func (c *Commands) AuthFromProvider(ctx context.Context, idpID, idpCallback, samlRootURL string, loginHint string) (state string, session idp.Session, err error) {
	state, err = c.idGenerator.Next()
	if err != nil {
		return "", nil, err
	}
	provider, err := c.GetProvider(ctx, idpID, idpCallback, samlRootURL)
	if err != nil {
		return "", nil, err
	}
	var params []idp.Parameter
	if loginHint != "" {
		params = append(params, idp.LoginHintParam(loginHint))
	}
	session, err = provider.BeginAuth(ctx, state, params...)
	return state, session, err
}

func getIDPIntentWriteModel(ctx context.Context, writeModel *IDPIntentWriteModel, filter preparation.FilterToQueryReducer) error {
	events, err := filter(ctx, writeModel.Query())
	if err != nil {
		return err
	}
	if len(events) == 0 {
		return nil
	}
	writeModel.AppendEvents(events...)
	return writeModel.Reduce()
}

func (c *Commands) SucceedIDPIntent(ctx context.Context, writeModel *IDPIntentWriteModel, idpUser idp.User, idpSession idp.Session, userID string) (string, error) {
	token, err := c.generateIntentToken(writeModel.AggregateID)
	if err != nil {
		return "", err
	}
	accessToken, refreshToken, idToken, err := tokensForSucceededIDPIntent(idpSession, c.idpConfigEncryption)
	if err != nil {
		return "", err
	}
	idpInfo, err := json.Marshal(idpUser)
	if err != nil {
		return "", err
	}
	cmd := idpintent.NewSucceededEvent(
		ctx,
		IDPIntentAggregateFromWriteModel(&writeModel.WriteModel),
		idpInfo,
		idpUser.GetID(),
		idpUser.GetPreferredUsername(),
		userID,
		accessToken,
		refreshToken,
		idToken,
		idpSession.ExpiresAt(),
	)
	err = c.pushAppendAndReduce(ctx, writeModel, cmd)
	if err != nil {
		return "", err
	}
	return token, nil
}

func (c *Commands) SucceedSAMLIDPIntent(ctx context.Context, writeModel *IDPIntentWriteModel, idpUser idp.User, userID string, session *saml.Session) (string, error) {
	token, err := c.generateIntentToken(writeModel.AggregateID)
	if err != nil {
		return "", err
	}
	idpInfo, err := json.Marshal(idpUser)
	if err != nil {
		return "", err
	}
	assertionData, err := xml.Marshal(session.Assertion)
	if err != nil {
		return "", err
	}
	assertionEnc, err := crypto.Encrypt(assertionData, c.idpConfigEncryption)
	if err != nil {
		return "", err
	}
	cmd := idpintent.NewSAMLSucceededEvent(
		ctx,
		IDPIntentAggregateFromWriteModel(&writeModel.WriteModel),
		idpInfo,
		idpUser.GetID(),
		idpUser.GetPreferredUsername(),
		userID,
		assertionEnc,
		session.ExpiresAt(),
	)
	err = c.pushAppendAndReduce(ctx, writeModel, cmd)
	if err != nil {
		return "", err
	}
	return token, nil
}

func (c *Commands) RequestSAMLIDPIntent(ctx context.Context, writeModel *IDPIntentWriteModel, requestID string) error {
	return c.pushAppendAndReduce(ctx, writeModel, idpintent.NewSAMLRequestEvent(
		ctx,
		IDPIntentAggregateFromWriteModel(&writeModel.WriteModel),
		requestID,
	))
}

func (c *Commands) generateIntentToken(intentID string) (string, error) {
	return c.idpConfigEncryption.EncryptToken(intentID)
}

func (c *Commands) SucceedLDAPIDPIntent(ctx context.Context, writeModel *IDPIntentWriteModel, idpUser idp.User, userID string, session *ldap.Session) (string, error) {
	token, err := c.generateIntentToken(writeModel.AggregateID)
	if err != nil {
		return "", err
	}
	idpInfo, err := json.Marshal(idpUser)
	if err != nil {
		return "", err
	}
	attributes := make(map[string][]string, len(session.Entry.Attributes))
	for _, item := range session.Entry.Attributes {
		attributes[item.Name] = item.Values
	}
	cmd := idpintent.NewLDAPSucceededEvent(
		ctx,
		IDPIntentAggregateFromWriteModel(&writeModel.WriteModel),
		idpInfo,
		idpUser.GetID(),
		idpUser.GetPreferredUsername(),
		userID,
		attributes,
		session.ExpiresAt(),
	)
	err = c.pushAppendAndReduce(ctx, writeModel, cmd)
	if err != nil {
		return "", err
	}
	return token, nil
}

// FailIDPIntent marks the intent as failed, but only if it is still in the started state.
//
// The intent passed by the caller might be outdated: some clients (e.g. an iOS in-app browser (WKWebView))
// deliver the IdP callback twice within a few milliseconds. Both requests pass [Commands.GetActiveIntent],
// the first one succeeds the intent and the second one fails (e.g. because the IdP refuses to redeem
// the same authorization code twice). Without checking the current state, the failed event of the second
// request would overwrite the already succeeded intent.
// Therefore, the current state is loaded again and no event is pushed if the intent is no longer started.
// No error is returned in that case, so callers can still redirect to the failure URL as before.
func (c *Commands) FailIDPIntent(ctx context.Context, writeModel *IDPIntentWriteModel, reason string) error {
	current, err := c.GetIntentWriteModel(ctx, writeModel.AggregateID, writeModel.ResourceOwner)
	if err != nil {
		return err
	}
	if current.State != domain.IDPIntentStateStarted {
		return nil
	}
	cmd := idpintent.NewFailedEvent(
		ctx,
		IDPIntentAggregateFromWriteModel(&writeModel.WriteModel),
		reason,
	)
	return c.pushAppendAndReduce(ctx, writeModel, cmd)
}

func (c *Commands) GetIntentWriteModel(ctx context.Context, id, resourceOwner string) (*IDPIntentWriteModel, error) {
	writeModel := NewIDPIntentWriteModel(id, resourceOwner, c.maxIdPIntentLifetime)
	err := c.eventstore.FilterToQueryReducer(ctx, writeModel)
	if err != nil {
		return nil, err
	}
	return writeModel, err
}

// tokensForSucceededIDPIntent extracts the oidc.Tokens if available for the succeeded event payload.
// It also encrypts the access token and refresh token (if set).
func tokensForSucceededIDPIntent(session idp.Session, encryptionAlg crypto.EncryptionAlgorithm) (*crypto.CryptoValue, *crypto.CryptoValue, string, error) {
	var tokens *oidc.Tokens[*oidc.IDTokenClaims]
	switch s := session.(type) {
	case *oauth.Session:
		tokens = s.Tokens
	case *openid.Session:
		tokens = s.Tokens
	case *jwt.Session:
		tokens = s.Tokens
	case *github.Session:
		tokens = s.Tokens()
	case *azuread.Session:
		tokens = s.Tokens()
	case *apple.Session:
		tokens = s.Tokens
	default:
		return nil, nil, "", nil
	}
	if tokens == nil {
		return nil, nil, "", nil
	}
	if tokens.Token == nil || tokens.AccessToken == "" {
		return nil, nil, tokens.IDToken, nil
	}
	accessToken, err := crypto.Encrypt([]byte(tokens.AccessToken), encryptionAlg)
	if err != nil {
		return nil, nil, tokens.IDToken, err
	}
	var refreshToken *crypto.CryptoValue
	if tokens.RefreshToken != "" {
		refreshToken, err = crypto.Encrypt([]byte(tokens.RefreshToken), encryptionAlg)
		if err != nil {
			return nil, nil, tokens.IDToken, err
		}
	}

	return accessToken, refreshToken, tokens.IDToken, nil
}
