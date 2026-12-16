package oidc

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func Test_isScopeAllowed(t *testing.T) {
	assert.True(t, isScopeAllowed(ScopeProjectRolesFlat))
	assert.True(t, isScopeAllowed(ScopeProjectsRoles))
	assert.True(t, isScopeAllowed(ScopeUserGroups))
	assert.False(t, isScopeAllowed("urn:zitadel:iam:org:project:roles:unknown"))
	assert.True(t, isScopeAllowed("custom", "custom"))
}
