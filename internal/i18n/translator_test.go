package i18n

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"golang.org/x/text/language"
)

func TestTranslator_Localize(t *testing.T) {
	MustLoadSupportedLanguagesFromDir()

	tests := []struct {
		name string
		lang string
		want string
	}{
		{
			name: "undefined language falls back to the default language",
			lang: language.Und.String(),
			want: "メールアドレスの認証",
		},
		{
			name: "empty language falls back to the default language",
			lang: "",
			want: "メールアドレスの認証",
		},
		{
			name: "defined language is used",
			lang: language.German.String(),
			want: "E-Mail-Adresse verifizieren",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for range 20 {
				translator := NewNotificationTranslator(language.Japanese, nil)
				assert.Equal(t, tt.want, translator.Localize("VerifyEmail.Subject", nil, tt.lang))
			}
		})
	}
}
