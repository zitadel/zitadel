package i18n

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"golang.org/x/text/language"
)

func TestTranslator_Localize_Language(t *testing.T) {
	MustLoadSupportedLanguagesFromDir()
	const messageID = "VerifyEmail.Subject"
	tests := []struct {
		name     string
		lang     string
		wantLang language.Tag
	}{
		{
			name:     "undefined language falls back to the default language",
			lang:     language.Und.String(),
			wantLang: language.Japanese,
		},
		{
			name:     "empty language falls back to the default language",
			lang:     "",
			wantLang: language.Japanese,
		},
		{
			name:     "defined language is used",
			lang:     language.German.String(),
			wantLang: language.German,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for range 20 {
				translator := NewNotificationTranslator(language.Japanese, nil)
				want := translator.Localize(messageID, nil, tt.wantLang.String())
				assert.Equal(t, want, translator.Localize(messageID, nil, tt.lang))
			}
		})
	}
}
