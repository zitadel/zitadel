package oidc

import (
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/feature"
)

func Test_deviceVerificationURIs(t *testing.T) {
	const (
		issuer          = "https://zitadel.example.com"
		defaultLoginURL = "/ui/v2/login/login?authRequest="
	)
	parse := func(s string) *url.URL {
		u, err := url.Parse(s)
		require.NoError(t, err)
		return u
	}
	required := feature.LoginV2{Required: true}
	tests := []struct {
		name            string
		loginV2         feature.LoginV2
		defaultLoginURL string
		userCode        string
		wantURI         string
		wantComplete    string
	}{
		{
			name:            "login v1, unchanged",
			loginV2:         feature.LoginV2{},
			defaultLoginURL: defaultLoginURL,
			userCode:        "BCDF-GHJK",
		},
		{
			name:            "next to the default login page",
			loginV2:         required,
			defaultLoginURL: defaultLoginURL,
			userCode:        "BCDF-GHJK",
			wantURI:         issuer + "/ui/v2/login/device",
			wantComplete:    issuer + "/ui/v2/login/device?user_code=BCDF-GHJK",
		},
		{
			name:            "login page at the root",
			loginV2:         required,
			defaultLoginURL: "/login?authRequest=",
			userCode:        "BCDF-GHJK",
			wantURI:         issuer + "/device",
			wantComplete:    issuer + "/device?user_code=BCDF-GHJK",
		},
		{
			name:            "absolute login page",
			loginV2:         required,
			defaultLoginURL: "https://login.example.com/x/login?authRequest=",
			userCode:        "BCDF-GHJK",
			wantURI:         "https://login.example.com/x/device",
			wantComplete:    "https://login.example.com/x/device?user_code=BCDF-GHJK",
		},
		{
			name:            "login url without a login page, unchanged",
			loginV2:         required,
			defaultLoginURL: "https://app.example.com/auth/start?authRequest=",
			userCode:        "BCDF-GHJK",
		},
		{
			name:            "empty login url, unchanged",
			loginV2:         required,
			defaultLoginURL: "",
			userCode:        "BCDF-GHJK",
		},
		{
			name:            "absolute base uri",
			loginV2:         feature.LoginV2{Required: true, BaseURI: parse("https://login.example.com/ui/v2/login")},
			defaultLoginURL: defaultLoginURL,
			userCode:        "BCDF-GHJK",
			wantURI:         "https://login.example.com/ui/v2/login/device",
			wantComplete:    "https://login.example.com/ui/v2/login/device?user_code=BCDF-GHJK",
		},
		{
			name:            "relative base uri",
			loginV2:         feature.LoginV2{Required: true, BaseURI: parse("/ui/v2/login/")},
			defaultLoginURL: defaultLoginURL,
			userCode:        "BCDF-GHJK",
			wantURI:         issuer + "/ui/v2/login/device",
			wantComplete:    issuer + "/ui/v2/login/device?user_code=BCDF-GHJK",
		},
		{
			name:            "base uri with query, code with plus",
			loginV2:         feature.LoginV2{Required: true, BaseURI: parse("https://login.example.com/ui/v2/login?organization=1")},
			defaultLoginURL: defaultLoginURL,
			userCode:        "AB+C",
			wantURI:         "https://login.example.com/ui/v2/login/device?organization=1",
			wantComplete:    "https://login.example.com/ui/v2/login/device?organization=1&user_code=AB%2BC",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			uri, complete := deviceVerificationURIs(issuer, tt.loginV2, tt.defaultLoginURL, tt.userCode)
			assert.Equal(t, tt.wantURI, uri)
			assert.Equal(t, tt.wantComplete, complete)
		})
	}
}
