package oidc

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/zitadel/oidc/v3/pkg/oidc"
)

func Test_validateRefreshTokenScopes(t *testing.T) {
	roleViewer := ScopeProjectRolePrefix + "viewer"
	roleAdmin := ScopeProjectRolePrefix + "admin"
	current := []string{oidc.ScopeOpenID, oidc.ScopeOfflineAccess, ScopeProjectRolesFlat, roleViewer}
	tests := []struct {
		name      string
		current   []string
		requested []string
		want      []string
		wantErr   bool
	}{
		{
			name:    "no scopes requested",
			current: current,
			want:    current,
		},
		{
			name:      "subset",
			current:   current,
			requested: []string{oidc.ScopeOpenID, oidc.ScopeOfflineAccess},
			want:      []string{oidc.ScopeOpenID, oidc.ScopeOfflineAccess},
		},
		{
			name:      "scope not in current",
			current:   current,
			requested: []string{oidc.ScopeOpenID, roleAdmin},
			wantErr:   true,
		},
		{
			name:      "flat roles scope keeps role scopes",
			current:   current,
			requested: []string{oidc.ScopeOpenID, oidc.ScopeOfflineAccess, ScopeProjectRolesFlat},
			want:      []string{oidc.ScopeOpenID, oidc.ScopeOfflineAccess, ScopeProjectRolesFlat, roleViewer},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := validateRefreshTokenScopes(tt.current, tt.requested)
			if tt.wantErr {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, tt.want, got)
		})
	}
}
