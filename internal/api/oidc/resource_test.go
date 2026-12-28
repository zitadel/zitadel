package oidc

import (
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/zitadel/oidc/v3/pkg/oidc"
)

func TestResourceGrant(t *testing.T) {
	const issuer = "https://id.example.org"
	const target = "https://api.example.org/mcp"
	const other = target + "/other"
	registry := resourceRegistry{
		{Issuer: issuer, URI: target, ClientID: "client", IntrospectionClientID: "api", Scopes: []string{"docs.read"}},
		{Issuer: issuer, URI: other, ClientID: "client", IntrospectionClientID: "second", Scopes: []string{"docs.write"}},
	}
	require.NoError(t, registry.validate())
	require.Error(t, append(registry, registry[0]).validate())
	require.Equal(t, []string{"docs.read", "docs.write"}, registry.clientScopes(issuer, "client"))
	grant := []string{target}
	scopes := []string{"openid", "docs.read"}
	req := &oidc.AuthRequest{ClientID: "client", Resource: grant, ResponseType: oidc.ResponseTypeCode, Scopes: scopes}
	require.NoError(t, registry.authorize(issuer, req))
	require.Error(t, registry.authorize("https://other.example.org", req))
	require.Error(t, registry.authorize(issuer, &oidc.AuthRequest{ClientID: "client", Scopes: scopes}))
	require.NoError(t, registry.authorize(issuer, &oidc.AuthRequest{ClientID: "client", Scopes: []string{"openid"}}))
	for _, requested := range [][]string{{other}, {target, target}, {target, other}, {target + "/"}, {"unknown"}, {target + "#x"}} {
		t.Run(requested[0], func(t *testing.T) {
			bad := *req
			bad.Resource = requested
			require.Error(t, registry.authorize(issuer, &bad))
			err := registry.exchange(issuer, "client", grant, scopes, requested)
			var e *oidc.Error
			require.ErrorAs(t, err, &e)
			require.Equal(t, oidc.InvalidTarget, e.ErrorType)
		})
	}
	require.NoError(t, registry.exchange(issuer, "client", grant, scopes, nil))
	require.NoError(t, registry.exchange(issuer, "client", grant, scopes, grant))
	require.Error(t, registry.exchange(issuer, "client", []string{"client", "project"}, scopes, grant))
	require.Error(t, registry.exchange(issuer, "wrong", grant, scopes, nil))
	require.Error(t, resourceRegistry(nil).exchange(issuer, "client", grant, scopes, nil))
	require.Error(t, registry.exchange(issuer, "client", grant, []string{"docs.write"}, nil))
	token := &accessToken{clientID: "client", audience: grant, scope: scopes}
	require.NoError(t, registry.introspection(issuer, token, "api", "project"))
	require.Error(t, registry.introspection(issuer, token, "second", "project"))
	require.Error(t, registry.introspection(issuer, token, "client", "project"))
	require.Error(t, registry.introspection("https://other.example.org", token, "api", "project"))
}

func TestResourceRegistration(t *testing.T) {
	for _, uri := range []string{"", "api", "http://api.example.org", "https://", "https://user@api.example.org", "https://api.example.org/#fragment"} {
		t.Run(uri, func(t *testing.T) {
			r := resourceRegistry{{Issuer: "https://id.example.org", ClientID: "client", IntrospectionClientID: "api", URI: uri}}
			require.Error(t, r.validate())
		})
	}
}
