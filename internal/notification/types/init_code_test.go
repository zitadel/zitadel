package types

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/api/ui/login"
	"github.com/zitadel/zitadel/internal/query"
)

func TestInitUserLinkTemplate_PasswordSet(t *testing.T) {
	tmpl := login.InitUserLinkTemplate("https://example.com", "user1", "org1", "")
	for _, passwordSet := range []bool{true, false} {
		user := &query.NotifyUser{ID: "user1", ResourceOwner: "org1", PreferredLoginName: "user@example.com", PasswordSet: passwordSet}
		args := mapNotifyUserToArgs(user, map[string]interface{}{"Code": "123"})
		sanitizeArgsForHTML(args)
		url, err := urlFromTemplate(tmpl, args)
		require.NoError(t, err)
		assert.Contains(t, url, fmt.Sprintf("passwordset=%t&", passwordSet))
	}
}
