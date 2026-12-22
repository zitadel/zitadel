package login

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func Test_passwordResetDoneURL(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		pathPrefix string
		authReqID  string
		want       string
	}{
		{
			name:       "with path prefix",
			pathPrefix: "/ui/login",
			authReqID:  "123",
			want:       "/ui/login/password/reset/done?authRequestID=123",
		},
		{
			name:       "without path prefix",
			pathPrefix: "",
			authReqID:  "123",
			want:       "/password/reset/done?authRequestID=123",
		},
		{
			name:       "auth request id is escaped",
			pathPrefix: "/ui/login",
			authReqID:  "a&b=c",
			want:       "/ui/login/password/reset/done?authRequestID=a%26b%3Dc",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, tt.want, passwordResetDoneURL(tt.pathPrefix, tt.authReqID))
		})
	}
}

// Test_redirectToPasswordResetDone ensures the code-sending URL is replaced in the browser by the done page
// with a 303, so reloading, restoring the tab or navigating back does not send another code.
func Test_redirectToPasswordResetDone(t *testing.T) {
	t.Parallel()

	l := &Login{renderer: &Renderer{pathPrefix: "/ui/login"}}
	req := httptest.NewRequest(http.MethodGet, "/ui/login/password/reset?authRequestID=123", nil)
	rec := httptest.NewRecorder()

	l.redirectToPasswordResetDone(rec, req, "123")

	assert.Equal(t, http.StatusSeeOther, rec.Code)
	location, err := url.Parse(rec.Header().Get("Location"))
	require.NoError(t, err)
	assert.Equal(t, "/ui/login"+EndpointPasswordResetDone, location.Path)
	assert.Equal(t, "123", location.Query().Get(QueryAuthRequestID))
}
