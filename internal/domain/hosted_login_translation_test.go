package domain

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestHostedLoginTranslationEtag(t *testing.T) {
	t.Parallel()

	etag := HostedLoginTranslationEtag(map[string]any{"title": "Welcome", "login": map[string]any{"button": "Next"}})

	assert.Len(t, etag, 32, "the settings API documents an etag of 32 characters")
	assert.Equal(t, etag, HostedLoginTranslationEtag(map[string]any{"login": map[string]any{"button": "Next"}, "title": "Welcome"}), "key order must not matter")
	assert.NotEqual(t, etag, HostedLoginTranslationEtag(map[string]any{"title": "Welcome", "login": map[string]any{"button": "Back"}}))
	assert.Len(t, HostedLoginTranslationEtag(nil), 32)
}
