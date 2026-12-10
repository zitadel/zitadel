package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	zhttp "github.com/zitadel/zitadel/internal/api/http"
)

func TestContentTypeMiddleware(t *testing.T) {
	tests := []struct {
		name              string
		contentTypeHeader string
		acceptHeader      string
		wantErr           bool
	}{
		{
			name:              "valid",
			contentTypeHeader: "application/scim+json",
			acceptHeader:      "application/scim+json",
			wantErr:           false,
		},
		{
			name:              "invalid content type",
			contentTypeHeader: "application/octet-stream",
			acceptHeader:      "application/json",
			wantErr:           true,
		},
		{
			name:              "invalid accept",
			contentTypeHeader: "application/json",
			acceptHeader:      "application/octet-stream",
			wantErr:           true,
		},
		{
			name:              "accept list with supported media type",
			contentTypeHeader: "application/scim+json",
			acceptHeader:      "text/html, application/xhtml+xml, application/json;q=0.9, */*;q=0.8",
			wantErr:           false,
		},
		{
			name:              "accept list without supported media type",
			contentTypeHeader: "application/scim+json",
			acceptHeader:      "text/html, image/png",
			wantErr:           true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "/", nil)
			if tt.acceptHeader != "" {
				req.Header.Set(zhttp.Accept, tt.acceptHeader)
			}

			if tt.contentTypeHeader != "" {
				req.Header.Set(zhttp.ContentType, tt.contentTypeHeader)
			}

			err := ContentTypeMiddleware(func(w http.ResponseWriter, r *http.Request) error {
				return nil
			})(httptest.NewRecorder(), req)
			if (err != nil) != tt.wantErr {
				t.Errorf("ContentTypeMiddleware() error = %v, wantErr %v", err, tt.wantErr)
			}
		})
	}
}

func Test_validateAccept(t *testing.T) {
	tests := []struct {
		name   string
		values []string
		want   bool
	}{
		{
			name:   "no header",
			values: nil,
			want:   true,
		},
		{
			name:   "empty header",
			values: []string{""},
			want:   true,
		},
		{
			name:   "scim",
			values: []string{"application/scim+json"},
			want:   true,
		},
		{
			name:   "scim with charset",
			values: []string{"application/scim+json; charset=utf-8"},
			want:   true,
		},
		{
			name:   "list with json",
			values: []string{"text/html, application/json"},
			want:   true,
		},
		{
			name:   "list with weighted wildcard",
			values: []string{"text/html, */*;q=0.1"},
			want:   true,
		},
		{
			name:   "list with application wildcard",
			values: []string{"text/html,application/*;q=0.5"},
			want:   true,
		},
		{
			name:   "multiple header lines",
			values: []string{"text/html", "application/scim+json"},
			want:   true,
		},
		{
			name:   "unparsable media range is skipped",
			values: []string{"text/html;;, application/json"},
			want:   true,
		},
		{
			name:   "unsupported media type",
			values: []string{"text/html"},
			want:   false,
		},
		{
			name:   "list without supported media type",
			values: []string{"text/html, image/png;q=0.9"},
			want:   false,
		},
		{
			name:   "supported media type with q=0",
			values: []string{"text/html, application/json;q=0"},
			want:   false,
		},
		{
			name:   "wildcard with q=0.000",
			values: []string{"*/*;q=0.000"},
			want:   false,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := validateAccept(tt.values); got != tt.want {
				t.Errorf("validateAccept() = %v, want %v", got, tt.want)
			}
		})
	}
}

func Test_validateContentType(t *testing.T) {
	tests := []struct {
		name        string
		contentType string
		want        bool
	}{
		{
			name:        "empty",
			contentType: "",
			want:        true,
		},
		{
			name:        "json",
			contentType: "application/json",
			want:        true,
		},
		{
			name:        "scim",
			contentType: "application/scim+json",
			want:        true,
		},
		{
			name:        "json utf-8",
			contentType: "application/json; charset=utf-8",
			want:        true,
		},
		{
			name:        "scim utf-8",
			contentType: "application/scim+json; charset=utf-8",
			want:        true,
		},
		{
			name:        "unknown content type",
			contentType: "application/octet-stream",
			want:        false,
		},
		{
			name:        "unknown charset",
			contentType: "application/scim+json; charset=utf-16",
			want:        false,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := validateContentType(tt.contentType); got != tt.want {
				t.Errorf("validateContentType() = %v, want %v", got, tt.want)
			}
		})
	}
}
