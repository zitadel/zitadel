package types

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"golang.org/x/text/language"

	http_util "github.com/zitadel/zitadel/internal/api/http"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/i18n"
	"github.com/zitadel/zitadel/internal/notification/templates"
	"github.com/zitadel/zitadel/internal/query"
)

func TestGetTemplateData_Branding(t *testing.T) {
	light := query.Theme{
		PrimaryColor:    "#111111",
		BackgroundColor: "#eeeeee",
		FontColor:       "#222222",
		LogoURL:         "logo-light.png",
	}
	dark := query.Theme{
		PrimaryColor:    "#2073c4",
		BackgroundColor: "#111827",
		FontColor:       "#ffffff",
		LogoURL:         "logo-dark.png",
	}
	const assets = "https://zitadel.example.com/assets/v1/policy-id/"

	type want struct {
		primaryColor    string
		backgroundColor string
		fontColor       string
		logoURL         string
	}
	tests := []struct {
		name   string
		policy *query.LabelPolicy
		want   want
	}{
		{
			name:   "auto theme uses light branding",
			policy: &query.LabelPolicy{ID: "policy-id", ThemeMode: domain.LabelPolicyThemeAuto, Light: light, Dark: dark},
			want:   want{light.PrimaryColor, light.BackgroundColor, light.FontColor, assets + light.LogoURL},
		},
		{
			name:   "light theme uses light branding",
			policy: &query.LabelPolicy{ID: "policy-id", ThemeMode: domain.LabelPolicyThemeLight, Light: light, Dark: dark},
			want:   want{light.PrimaryColor, light.BackgroundColor, light.FontColor, assets + light.LogoURL},
		},
		{
			name:   "dark theme uses dark branding",
			policy: &query.LabelPolicy{ID: "policy-id", ThemeMode: domain.LabelPolicyThemeDark, Light: light, Dark: dark},
			want:   want{dark.PrimaryColor, dark.BackgroundColor, dark.FontColor, assets + dark.LogoURL},
		},
		{
			name: "dark theme falls back to light branding for unset values",
			policy: &query.LabelPolicy{ID: "policy-id", ThemeMode: domain.LabelPolicyThemeDark, Light: light, Dark: query.Theme{
				BackgroundColor: dark.BackgroundColor,
			}},
			want: want{light.PrimaryColor, dark.BackgroundColor, light.FontColor, assets + light.LogoURL},
		},
		{
			name:   "no branding uses defaults",
			policy: &query.LabelPolicy{ID: "policy-id", ThemeMode: domain.LabelPolicyThemeDark},
			want:   want{templates.DefaultPrimaryColor, templates.DefaultBackgroundColor, templates.DefaultFontColor, ""},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := http_util.WithDomainContext(context.Background(), &http_util.DomainCtx{
				InstanceHost: "zitadel.example.com",
				Protocol:     "https",
			})
			translator := i18n.NewNotificationTranslator(language.English, []language.Tag{language.English})

			got := GetTemplateData(ctx, translator, nil, "https://example.com", domain.PasswordResetMessageType, "en", tt.policy)

			assert.Equal(t, tt.want.primaryColor, got.PrimaryColor, "primary color")
			assert.Equal(t, tt.want.backgroundColor, got.BackgroundColor, "background color")
			assert.Equal(t, tt.want.fontColor, got.FontColor, "font color")
			assert.Equal(t, tt.want.logoURL, got.LogoURL, "logo url")
		})
	}
}
