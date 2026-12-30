package oidc

import (
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/zitadel/oidc/v3/pkg/oidc"
	"github.com/zitadel/oidc/v3/pkg/op"

	"github.com/zitadel/zitadel/internal/domain"
)

// ResourceIndicator registers one API for one OAuth client on a specific issuer.
// IntrospectionClientID identifies the confidential client operated by the API.
type ResourceIndicator struct {
	Issuer                string
	URI                   string
	ClientID              string
	IntrospectionClientID string
	Scopes                []string
}

type resourceRegistry []ResourceIndicator

func (r resourceRegistry) validate() error {
	for i, entry := range r {
		uri, err := url.Parse(entry.URI)
		if err != nil || !strings.HasPrefix(entry.URI, "https://") || uri.Hostname() == "" || uri.User != nil ||
			op.ValidateResourceIndicators([]string{entry.URI}) != nil || entry.Issuer == "" || entry.ClientID == "" || entry.IntrospectionClientID == "" {
			return fmt.Errorf("invalid OIDC resource registration at index %d", i)
		}
		if r[:i].lookup(entry.Issuer, entry.ClientID, entry.URI) != nil {
			return fmt.Errorf("duplicate OIDC resource registration at index %d", i)
		}
		for _, scope := range entry.Scopes {
			if scope == "" || strings.ContainsAny(scope, " \t\r\n") || strings.HasPrefix(scope, "urn:zitadel:") || standardScope(scope) {
				return fmt.Errorf("invalid OIDC resource scope at index %d", i)
			}
		}
	}
	return nil
}

func standardScope(scope string) bool {
	switch scope {
	case oidc.ScopeOpenID, oidc.ScopeProfile, oidc.ScopeEmail, oidc.ScopeAddress, oidc.ScopePhone, oidc.ScopeOfflineAccess, ScopeUserGroups:
		return true
	}
	return false
}

func (r resourceRegistry) lookup(issuer, clientID, uri string) *ResourceIndicator {
	for i := range r {
		if r[i].Issuer == issuer && r[i].ClientID == clientID && r[i].URI == uri {
			return &r[i]
		}
	}
	return nil
}

// op filters unsupported scopes before CreateAuthRequest. Only expose the
// client's configured scopes to that filter. Check the selected API below.
func (r resourceRegistry) clientScopes(issuer, clientID string) (scopes []string) {
	for _, entry := range r {
		if entry.Issuer == issuer && entry.ClientID == clientID {
			scopes = append(scopes, entry.Scopes...)
		}
	}
	return scopes
}

func (r resourceRegistry) authorize(issuer string, req *oidc.AuthRequest) error {
	if len(req.Resource) == 0 {
		allowed := r.clientScopes(issuer, req.ClientID)
		for _, scope := range req.Scopes {
			if slices.Contains(allowed, scope) {
				return oidc.ErrInvalidScope()
			}
		}
		return nil
	}
	if len(req.Resource) != 1 || req.ResponseType != oidc.ResponseTypeCode {
		return oidc.ErrInvalidTarget()
	}
	return r.check(issuer, req.ClientID, req.Resource[0], req.Scopes)
}

func (r resourceRegistry) check(issuer, clientID, uri string, scopes []string) error {
	entry := r.lookup(issuer, clientID, uri)
	if entry == nil {
		return oidc.ErrInvalidTarget()
	}
	for _, scope := range scopes {
		if !standardScope(scope) && !strings.HasPrefix(scope, "urn:zitadel:") && !slices.Contains(entry.Scopes, scope) {
			return oidc.ErrInvalidScope()
		}
	}
	return nil
}

// Omission retains the original grant, including on rotation. Never fall
// back to a project audience when a registration is removed.
func (r resourceRegistry) exchange(issuer, clientID string, audience, scopes, requested []string) error {
	if !domain.IsResourceAudience(audience) {
		if len(requested) > 0 {
			return oidc.ErrInvalidTarget()
		}
		return nil
	}
	if len(requested) > 0 && !slices.Equal(requested, audience) {
		return oidc.ErrInvalidTarget()
	}
	return r.check(issuer, clientID, audience[0], scopes)
}

func (r resourceRegistry) introspection(issuer string, token *accessToken, clientID, projectID string) error {
	if !domain.IsResourceAudience(token.audience) {
		return validateIntrospectionAudience(token.audience, clientID, projectID)
	}
	entry := r.lookup(issuer, token.clientID, token.audience[0])
	if entry == nil || entry.IntrospectionClientID != clientID {
		return oidc.ErrInvalidTarget()
	}
	return r.check(issuer, token.clientID, token.audience[0], token.scope)
}
