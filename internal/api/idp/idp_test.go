package idp

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/command"
	"github.com/zitadel/zitadel/internal/form"
	"github.com/zitadel/zitadel/internal/zerrors"
)

// instanceCTX is the context of an IdP callback: example.com is a domain of the instance, login.example.org a trusted domain.
var instanceCTX = authz.NewMockContext("instance", "", "", authz.WithMockDomains([]string{"example.com"}, []string{"login.example.org"}))

// The URLs of an intent are checked again before the redirect:
// an intent started before the URLs were checked still holds the URLs it was given.
func Test_redirect_checkURL(t *testing.T) {
	tests := []struct {
		name                string
		redirectURL         string
		trustedRedirectURLs bool
		wantSuccess         string
		wantFailure         string
	}{
		{
			name:        "instance domain",
			redirectURL: "https://example.com/return",
			wantSuccess: "https://example.com/return?id=id&token=token",
			wantFailure: "https://example.com/return?error=err&error_description=desc&id=id",
		},
		{
			name:        "trusted domain",
			redirectURL: "https://login.example.org/return",
			wantSuccess: "https://login.example.org/return?id=id&token=token",
			wantFailure: "https://login.example.org/return?error=err&error_description=desc&id=id",
		},
		{
			name:        "relative, stays on the host of the callback",
			redirectURL: "/return",
			wantSuccess: "/return?id=id&token=token",
			wantFailure: "/return?error=err&error_description=desc&id=id",
		},
		{
			name:        "relative with backslash, stays on the host of the callback",
			redirectURL: `/\other.example/return`,
			wantSuccess: "/%5Cother.example/return?id=id&token=token",
			wantFailure: "/%5Cother.example/return?error=err&error_description=desc&id=id",
		},
		{
			name:        "relative with slashes, stays on the host of the callback",
			redirectURL: "////other.example/return",
			wantSuccess: "/other.example/return?id=id&token=token",
			wantFailure: "/other.example/return?error=err&error_description=desc&id=id",
		},
		{
			name:        "other domain, not redirected",
			redirectURL: "https://other.example/return",
		},
		{
			name:        "other domain without scheme, not redirected",
			redirectURL: "//other.example/return",
		},
		{
			name:        "custom scheme, not redirected",
			redirectURL: "myapp://return",
		},
		{
			name:        "scheme opening a web page, not redirected",
			redirectURL: "googlechromes://example.com/return",
		},
		{
			name:                "other domain, started with session.write",
			redirectURL:         "https://other.example/return",
			trustedRedirectURLs: true,
			wantSuccess:         "https://other.example/return?id=id&token=token",
			wantFailure:         "https://other.example/return?error=err&error_description=desc&id=id",
		},
		{
			name:                "custom scheme, started with session.write",
			redirectURL:         "myapp://return",
			trustedRedirectURLs: true,
			wantSuccess:         "myapp://return?id=id&token=token",
			wantFailure:         "myapp://return?error=err&error_description=desc&id=id",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			newIntent := func() *command.IDPIntentWriteModel {
				wm := command.NewIDPIntentWriteModel("id", "instance", 0)
				wm.SuccessURL, _ = url.Parse(tt.redirectURL)
				wm.FailureURL, _ = url.Parse(tt.redirectURL)
				wm.TrustedRedirectURLs = tt.trustedRedirectURLs
				return wm
			}
			wantStatus := func(location string) int {
				if location == "" {
					return http.StatusBadRequest
				}
				return http.StatusFound
			}
			req := httptest.NewRequest("GET", "https://example.com/idps/callback", nil).WithContext(instanceCTX)

			resp := httptest.NewRecorder()
			redirectToSuccessURL(resp, req, newIntent(), "token", "")
			assert.Equal(t, wantStatus(tt.wantSuccess), resp.Code)
			assert.Equal(t, tt.wantSuccess, resp.Header().Get("Location"))
			if tt.wantSuccess == "" {
				assert.NotContains(t, resp.Body.String(), "token")
			}

			resp = httptest.NewRecorder()
			redirectToFailureURL(resp, req, newIntent(), "err", "desc")
			assert.Equal(t, wantStatus(tt.wantFailure), resp.Code)
			assert.Equal(t, tt.wantFailure, resp.Header().Get("Location"))
		})
	}
}

func Test_redirectToSuccessURL(t *testing.T) {
	type args struct {
		id                   string
		userID               string
		token                string
		failureURL           string
		successURL           string
		maxIdPIntentLifetime time.Duration
	}
	type res struct {
		want string
	}
	tests := []struct {
		name string
		args args
		res  res
	}{
		{
			"redirect",
			args{
				id:         "id",
				token:      "token",
				failureURL: "https://example.com/failure",
				successURL: "https://example.com/success",
			},
			res{
				"https://example.com/success?id=id&token=token",
			},
		},
		{
			"redirect with userID",
			args{
				id:         "id",
				userID:     "user",
				token:      "token",
				failureURL: "https://example.com/failure",
				successURL: "https://example.com/success",
			},
			res{
				"https://example.com/success?id=id&token=token&user=user",
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "http://example.com", nil).WithContext(instanceCTX)
			resp := httptest.NewRecorder()

			wm := command.NewIDPIntentWriteModel(tt.args.id, tt.args.id, tt.args.maxIdPIntentLifetime)
			wm.FailureURL, _ = url.Parse(tt.args.failureURL)
			wm.SuccessURL, _ = url.Parse(tt.args.successURL)

			redirectToSuccessURL(resp, req, wm, tt.args.token, tt.args.userID)
			assert.Equal(t, tt.res.want, resp.Header().Get("Location"))
		})
	}
}

func Test_redirectToFailureURL(t *testing.T) {
	type args struct {
		id                   string
		failureURL           string
		successURL           string
		err                  string
		desc                 string
		maxIdPIntentLifetime time.Duration
	}
	type res struct {
		want string
	}
	tests := []struct {
		name string
		args args
		res  res
	}{
		{
			"redirect",
			args{
				id:         "id",
				failureURL: "https://example.com/failure",
				successURL: "https://example.com/success",
			},
			res{
				"https://example.com/failure?error=&error_description=&id=id",
			},
		},
		{
			"redirect with error",
			args{
				id:         "id",
				failureURL: "https://example.com/failure",
				successURL: "https://example.com/success",
				err:        "test",
				desc:       "testdesc",
			},
			res{
				"https://example.com/failure?error=test&error_description=testdesc&id=id",
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "http://example.com", nil).WithContext(instanceCTX)
			resp := httptest.NewRecorder()

			wm := command.NewIDPIntentWriteModel(tt.args.id, tt.args.id, tt.args.maxIdPIntentLifetime)
			wm.FailureURL, _ = url.Parse(tt.args.failureURL)
			wm.SuccessURL, _ = url.Parse(tt.args.successURL)

			redirectToFailureURL(resp, req, wm, tt.args.err, tt.args.desc)
			assert.Equal(t, tt.res.want, resp.Header().Get("Location"))
		})
	}
}

func Test_redirectToFailureURLErr(t *testing.T) {
	type args struct {
		id                   string
		failureURL           string
		successURL           string
		err                  error
		maxIdPIntentLifetime time.Duration
	}
	type res struct {
		want string
	}
	tests := []struct {
		name string
		args args
		res  res
	}{
		{
			"redirect with error",
			args{
				id:         "id",
				failureURL: "https://example.com/failure",
				successURL: "https://example.com/success",
				err:        zerrors.ThrowError(nil, "test", "testdesc"),
			},
			res{
				"https://example.com/failure?error=test&error_description=testdesc&id=id",
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "http://example.com", nil).WithContext(instanceCTX)
			resp := httptest.NewRecorder()

			wm := command.NewIDPIntentWriteModel(tt.args.id, tt.args.id, tt.args.maxIdPIntentLifetime)
			wm.FailureURL, _ = url.Parse(tt.args.failureURL)
			wm.SuccessURL, _ = url.Parse(tt.args.successURL)

			redirectToFailureURLErr(resp, req, wm, tt.args.err)
			assert.Equal(t, tt.res.want, resp.Header().Get("Location"))
		})
	}
}

func Test_checkSAMLIntentIDP(t *testing.T) {
	type args struct {
		requestIDPID string
		intentIDPID  string
	}
	type res struct {
		err bool
	}
	tests := []struct {
		name string
		args args
		res  res
	}{
		{
			"match",
			args{
				requestIDPID: "idp-a",
				intentIDPID:  "idp-a",
			},
			res{
				err: false,
			},
		},
		{
			"mismatch",
			args{
				requestIDPID: "idp-a",
				intentIDPID:  "idp-b",
			},
			res{
				err: true,
			},
		},
		{
			"both empty match",
			args{
				requestIDPID: "",
				intentIDPID:  "",
			},
			res{
				err: false,
			},
		},
		{
			"one empty mismatch",
			args{
				requestIDPID: "idp-a",
				intentIDPID:  "",
			},
			res{
				err: true,
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := checkSAMLIntentIDP(tt.args.requestIDPID, tt.args.intentIDPID)
			if tt.res.err {
				assert.Error(t, err)
			} else {
				assert.NoError(t, err)
			}
		})
	}
}

func Test_parseCallbackRequest(t *testing.T) {
	type args struct {
		url string
	}
	type res struct {
		want *externalIDPCallbackData
		err  bool
	}
	tests := []struct {
		name string
		args args
		res  res
	}{
		{
			"no state",
			args{
				url: "https://example.com?state=&code=code&error=error&error_description=desc",
			},
			res{
				err: true,
			},
		},
		{
			"parse",
			args{
				url: "https://example.com?state=state&code=code&error=error&error_description=desc",
			},
			res{
				want: &externalIDPCallbackData{
					State:            "state",
					Code:             "code",
					Error:            "error",
					ErrorDescription: "desc",
				},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", tt.args.url, nil)
			handler := Handler{parser: form.NewParser()}

			data, err := handler.parseCallbackRequest(req)
			if tt.res.err {
				assert.Error(t, err)
			}
			assert.Equal(t, tt.res.want, data)
		})
	}
}
