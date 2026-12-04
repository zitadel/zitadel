package resources

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/api/authz"
	scim_config "github.com/zitadel/zitadel/internal/api/scim/config"
)

func TestMapToChangeHuman_DisplayNameFallback(t *testing.T) {
	ctx := authz.SetCtxData(context.Background(), authz.CtxData{OrgID: "org1", UserID: "user1"})
	h := &UsersHandler{
		config: &scim_config.Config{},
	}

	tests := []struct {
		name            string
		scimUser        *ScimUser
		wantDisplayName string
	}{
		{
			name: "derives display name from given and family names when omitted",
			scimUser: &ScimUser{
				ID:       "user1",
				UserName: "bjensen",
				Name: &ScimUserName{
					GivenName:  "Barbara",
					FamilyName: "Jensen",
				},
				Emails: []*ScimEmail{
					{Value: "bjensen@example.com", Primary: true},
				},
			},
			wantDisplayName: "Barbara Jensen",
		},
		{
			name: "uses formatted name when displayName is omitted",
			scimUser: &ScimUser{
				ID:       "user1",
				UserName: "bjensen",
				Name: &ScimUserName{
					GivenName:  "Barbara",
					FamilyName: "Jensen",
					Formatted:  "Babs Jensen",
				},
				Emails: []*ScimEmail{
					{Value: "bjensen@example.com", Primary: true},
				},
			},
			wantDisplayName: "Babs Jensen",
		},
		{
			name: "prefers displayName over formatted name",
			scimUser: &ScimUser{
				ID:          "user1",
				UserName:    "bjensen",
				DisplayName: "Barbara J.",
				Name: &ScimUserName{
					GivenName:  "Barbara",
					FamilyName: "Jensen",
					Formatted:  "Babs Jensen",
				},
				Emails: []*ScimEmail{
					{Value: "bjensen@example.com", Primary: true},
				},
			},
			wantDisplayName: "Barbara J.",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := h.mapToChangeHuman(ctx, tt.scimUser)
			require.NoError(t, err)
			require.NotNil(t, got.Profile)
			require.NotNil(t, got.Profile.DisplayName)
			assert.Equal(t, tt.wantDisplayName, *got.Profile.DisplayName)
			assert.Equal(t, tt.wantDisplayName, tt.scimUser.Name.Formatted)
			assert.NoError(t, got.Validate(nil))
		})
	}
}
