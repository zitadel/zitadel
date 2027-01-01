package login

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"golang.org/x/text/language"

	"github.com/zitadel/zitadel/internal/i18n"
)

func TestClassicLoginBackLinkAccessibleName(t *testing.T) {
	r := CreateRenderer("/ui/login", nil, "")
	translator := i18n.NewLoginTranslator(language.German, []language.Tag{language.German}, "")

	for _, name := range []string{tmplLogin, tmplPassword, tmplMFAVerify} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			rec := httptest.NewRecorder()
			r.RenderTemplate(rec, req, translator, r.Templates[name], userData{}, nil)

			assert.Regexp(t, `<a class="lgn-icon-button lgn-left-action"[^>]* aria-label="Zurück">\s*<i class="lgn-icon-arrow-left-solid" aria-hidden="true"></i>\s*</a>`, rec.Body.String())
		})
	}
}
