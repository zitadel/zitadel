package types

import (
	"context"
	"fmt"
	"strings"

	"github.com/zitadel/zitadel/internal/api/assets"
	http_util "github.com/zitadel/zitadel/internal/api/http"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/i18n"
	"github.com/zitadel/zitadel/internal/notification/templates"
	"github.com/zitadel/zitadel/internal/query"
)

func GetTemplateData(ctx context.Context, translator *i18n.Translator, translateArgs map[string]interface{}, href, msgType, lang string, policy *query.LabelPolicy) templates.TemplateData {
	assetsPrefix := http_util.DomainContext(ctx).Origin() + assets.HandlerPrefix
	templateData := templates.TemplateData{
		URL:             href,
		PrimaryColor:    templates.DefaultPrimaryColor,
		BackgroundColor: templates.DefaultBackgroundColor,
		FontColor:       templates.DefaultFontColor,
		FontFamily:      templates.DefaultFontFamily,
		IncludeFooter:   false,
	}
	templateData.Translate(translator, msgType, translateArgs, lang)
	theme := emailTheme(policy)
	if theme.PrimaryColor != "" {
		templateData.PrimaryColor = theme.PrimaryColor
	}
	if theme.BackgroundColor != "" {
		templateData.BackgroundColor = theme.BackgroundColor
	}
	if theme.FontColor != "" {
		templateData.FontColor = theme.FontColor
	}
	if theme.LogoURL != "" {
		templateData.LogoURL = fmt.Sprintf("%s/%s/%s", assetsPrefix, policy.ID, theme.LogoURL)
	}
	if policy.FontURL != "" {
		split := strings.Split(policy.FontURL, "/")
		templateData.FontFaceFamily = split[len(split)-1]
		templateData.FontURL = fmt.Sprintf("%s/%s/%s", assetsPrefix, policy.ID, policy.FontURL)
		templateData.FontFamily = templateData.FontFaceFamily + "," + templates.DefaultFontFamily
	}
	return templateData
}

// emailTheme returns the branding used for e-mails.
// E-mails can't follow the reader's color scheme, so the light theme is used,
// unless the policy is set to dark mode only.
// Values that aren't set for the dark theme fall back to the light theme.
func emailTheme(policy *query.LabelPolicy) query.Theme {
	theme := policy.Light
	if policy.ThemeMode != domain.LabelPolicyThemeDark {
		return theme
	}
	if policy.Dark.PrimaryColor != "" {
		theme.PrimaryColor = policy.Dark.PrimaryColor
	}
	if policy.Dark.BackgroundColor != "" {
		theme.BackgroundColor = policy.Dark.BackgroundColor
	}
	if policy.Dark.FontColor != "" {
		theme.FontColor = policy.Dark.FontColor
	}
	if policy.Dark.LogoURL != "" {
		theme.LogoURL = policy.Dark.LogoURL
	}
	return theme
}
