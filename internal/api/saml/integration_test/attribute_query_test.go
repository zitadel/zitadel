//go:build integration

package saml_test

import (
	"context"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/integration"
)

var (
	CTX      context.Context
	Instance *integration.Instance
)

func TestMain(m *testing.M) {
	os.Exit(func() int {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		defer cancel()
		Instance = integration.NewInstance(ctx)
		CTX = Instance.WithAuthorization(ctx, integration.UserTypeOrgOwner)
		return m.Run()
	}())
}

// ZITADEL does not serve the SAML attribute authority: the metadata must not
// advertise it and the former endpoint must not answer.
func TestServer_AttributeQueryNotServed(t *testing.T) {
	idpMetadata, err := Instance.GetSAMLIDPMetadata()
	require.NoError(t, err)
	assert.Empty(t, idpMetadata.AttributeAuthorityDescriptors)
	require.NotEmpty(t, idpMetadata.IDPSSODescriptors)
	require.NotEmpty(t, idpMetadata.IDPSSODescriptors[0].SingleSignOnServices)

	sso := idpMetadata.IDPSSODescriptors[0].SingleSignOnServices[0].Location
	attributeURL := strings.TrimSuffix(sso, "SSO") + "attribute"
	resp, err := http.Post(attributeURL, "text/xml", strings.NewReader(""))
	require.NoError(t, err)
	defer resp.Body.Close()
	assert.Equal(t, http.StatusNotFound, resp.StatusCode)
}
