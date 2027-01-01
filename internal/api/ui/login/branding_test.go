package login

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"golang.org/x/text/language"

	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/i18n"
	"github.com/zitadel/zitadel/internal/query"
)

func TestDeviceUserCodeBrandingStylesheetVersion(t *testing.T) {
	renderer := CreateRenderer("/ui/login", nil, "")
	translator := i18n.NewLoginTranslator(language.English, []language.Tag{language.English}, "")
	filename := "filename=" + domain.CssPath + "/" + domain.CssVariablesFileName
	stylesheet := regexp.MustCompile(regexp.QuoteMeta(filename) + `[^"]*`)
	for _, second := range []int{0, 1} {
		t.Run(fmt.Sprintf("revision_%d", second), func(t *testing.T) {
			changed := time.Date(2026, time.January, 1, 0, 0, second, 0, time.UTC)
			policy := (&query.LabelPolicy{ChangeDate: changed, IsDefault: true}).ToDomain()
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			rec := httptest.NewRecorder()

			renderer.RenderTemplate(rec, req, translator, renderer.Templates[tmplDeviceAuthUserCode], baseData{LabelPolicy: policy}, nil)

			assert.Equal(t, filename+"?v="+changed.Format(time.RFC3339), stylesheet.FindString(rec.Body.String()))
		})
	}
}
