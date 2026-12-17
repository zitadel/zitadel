package middleware

import (
	"mime"
	"net/http"
	"strconv"
	"strings"

	"github.com/zitadel/logging"

	zhttp "github.com/zitadel/zitadel/internal/api/http"
	"github.com/zitadel/zitadel/internal/api/http/middleware"
	"github.com/zitadel/zitadel/internal/zerrors"
)

const (
	ContentTypeScim                = "application/scim+json"
	ContentTypeJson                = "application/json"
	ContentTypeApplicationWildcard = "application/*"
	ContentTypeWildcard            = "*/*"
)

func ContentTypeMiddleware(next middleware.HandlerFuncWithError) middleware.HandlerFuncWithError {
	return func(w http.ResponseWriter, r *http.Request) error {
		w.Header().Set(zhttp.ContentType, ContentTypeScim)

		if !validateContentType(r.Header.Get(zhttp.ContentType)) {
			return zerrors.ThrowInvalidArgumentf(nil, "SMCM-12x4", "Invalid content type header")
		}

		if !validateAccept(r.Header.Values(zhttp.Accept)) {
			return zerrors.ThrowInvalidArgumentf(nil, "SMCM-12x5", "Invalid accept header")
		}

		return next(w, r)
	}
}

func validateContentType(contentType string) bool {
	if contentType == "" {
		return true
	}

	mediaType, params, err := mime.ParseMediaType(contentType)
	if err != nil {
		logging.OnError(err).Warn("failed to parse content type header")
		return false
	}

	if mediaType != "" && !isSupportedMediaType(mediaType) {
		return false
	}

	charset, ok := params["charset"]
	return !ok || strings.EqualFold(charset, "utf-8")
}

// validateAccept reports whether the Accept header values allow a SCIM JSON response.
// The header may hold a comma-separated list of media ranges (RFC 9110, section 12.5.1),
// possibly spread over multiple header lines.
// It is valid if it is empty or if at least one media range matches a supported media type.
// Quality values are ignored, except that a range with q=0 is treated as not acceptable.
// Media ranges that cannot be parsed are skipped.
func validateAccept(values []string) bool {
	hasMediaRange := false
	for _, value := range values {
		for _, mediaRange := range strings.Split(value, ",") {
			mediaRange = strings.TrimSpace(mediaRange)
			if mediaRange == "" {
				continue
			}
			hasMediaRange = true

			mediaType, params, err := mime.ParseMediaType(mediaRange)
			if err != nil {
				logging.OnError(err).Warn("failed to parse accept header media range")
				continue
			}
			if isNotAcceptable(params) {
				continue
			}
			if isSupportedMediaType(mediaType) {
				return true
			}
		}
	}
	return !hasMediaRange
}

func isSupportedMediaType(mediaType string) bool {
	return strings.EqualFold(mediaType, ContentTypeWildcard) ||
		strings.EqualFold(mediaType, ContentTypeApplicationWildcard) ||
		strings.EqualFold(mediaType, ContentTypeJson) ||
		strings.EqualFold(mediaType, ContentTypeScim)
}

func isNotAcceptable(params map[string]string) bool {
	q, ok := params["q"]
	if !ok {
		return false
	}
	weight, err := strconv.ParseFloat(q, 64)
	return err == nil && weight == 0
}
